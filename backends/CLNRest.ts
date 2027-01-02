import { settingsStore, nodeInfoStore } from '../stores/Stores';
import Invoice from '../models/Invoice';
import TransactionRequest from '../models/TransactionRequest';
import OpenChannelRequest from '../models/OpenChannelRequest';
import VersionUtils from '../utils/VersionUtils';
import Base64Utils from '../utils/Base64Utils';
import {
    sha256Bytes,
    sha256Hex,
    sha256StringToHex
} from '../utils/HashingUtils';
import BigNumber from 'bignumber.js';
import {
    getBalance,
    getChainTransactions,
    getOffchainBalance,
    getSpliceHistory as getChainSpliceHistory,
    getUTXOs as getChainUTXOs,
    knownWalletTxids,
    listPeers,
    listClosedChannels,
    listPeerChannels
} from './CoreLightningRequestHandler';
import { feeLimitSatsToMaxRoutingFeeMsat } from '../utils/AmountUtils';
import { localeString } from '../utils/LocaleUtils';
import {
    invoiceNotFoundError,
    markHttpStatus,
    markJsonRpcCode
} from '../utils/PaymentLookupUtils';
import Bolt11Utils from '../utils/Bolt11Utils';
import { executeRestRequest } from '../utils/RestClientUtils';

const calls = new Map<string, Promise<any>>();

// a splice needs a round of messages with the peer before it is broadcast
const SPLICE_TIMEOUT_MS = 120000;

// The splice plugin passes on the failed step's error as `step: {json}`
const unwrapSpliceError = (message: string): string => {
    const wrapped = message.match(/^(\w+): (\{.*\})$/s);
    if (!wrapped) return message;
    try {
        const inner = JSON.parse(wrapped[2]);
        return typeof inner?.message === 'string'
            ? `${wrapped[1]}: ${inner.message}`
            : message;
    } catch (e) {
        return message;
    }
};

// A failed broadcast quotes the whole transaction in hex after the reason
const dropUnsentTx = (message: string): string =>
    message.split(' Unsent tx discarded ')[0];

// CLN's feerate takes an integer before the perkb suffix. Float math turns
// 2.01 sat/vB into 2009.9999999999998perkb, so multiply with BigNumber and
// round to a whole sat/kB. Number() first keeps the old output for a
// missing or empty rate, which BigNumber would throw on.
export const satPerVbyteToPerkb = (
    satPerVbyte: string | number | null | undefined
): string =>
    `${new BigNumber(Number(satPerVbyte))
        .times(1000)
        .integerValue(BigNumber.ROUND_HALF_UP)
        .toFixed()}perkb`;

// The sql plugin returns a text column JSON-escaped (CLN 25.12): He said "hi"
// comes back as He said \"hi\", a line break as \n. Read it as the content of
// a JSON string, and keep it as it is when it is not one.
export const sqlText = (value: any) => {
    if (typeof value !== 'string') return value;
    try {
        return JSON.parse(`"${value}"`);
    } catch (_e) {
        return value;
    }
};

export default class CLNRest {
    private defaultTimeout: number = 30000;
    getHeaders = (rune: string): any => {
        return {
            Rune: rune
        };
    };

    supports = (
        minVersion: string,
        eosVersion?: string,
        minApiVersion?: string
    ) => {
        const { nodeInfo } = nodeInfoStore;
        const { version, api_version } = nodeInfo;
        const { isSupportedVersion } = VersionUtils;
        if (minApiVersion) {
            return (
                isSupportedVersion(version, minVersion, eosVersion) &&
                isSupportedVersion(api_version, minApiVersion)
            );
        }
        return isSupportedVersion(version, minVersion, eosVersion);
    };

    clearCachedCalls = () => calls.clear();

    restReq = async (
        headers: Headers | any,
        url: string,
        method: any,
        data?: any,
        certVerification: boolean = false,
        useTor?: boolean,
        timeout?: number
    ) =>
        executeRestRequest({
            calls,
            headers,
            url,
            method,
            data,
            certVerification,
            useTor,
            timeout,
            defaultTimeout: this.defaultTimeout,
            parseErrorResponse: (response: any) => {
                // a response from clnrest, or a proxy in front of
                // it; the status tells which kind of failure it is
                const status = response.info().status;
                let errorInfo: any;
                try {
                    errorInfo = response.json();
                } catch (e) {
                    // not JSON: fall back to the raw body below
                }
                const errorMessage = [
                    errorInfo?.error?.message,
                    errorInfo?.message,
                    errorInfo?.error
                ].find(
                    (message: any) => typeof message === 'string' && message
                );
                if (errorMessage) {
                    return markJsonRpcCode(
                        markHttpStatus(new Error(errorMessage), status),
                        errorInfo
                    );
                }
                if (response.data && typeof response.data === 'string') {
                    return markJsonRpcCode(
                        markHttpStatus(new Error(response.data), status),
                        errorInfo
                    );
                }
                return markHttpStatus(
                    new Error(
                        localeString('backends.LND.restReq.connectionError')
                    ),
                    status
                );
            }
        });

    request = (
        route: string,
        method: string,
        data?: any,
        params?: any,
        timeout?: number
    ) => {
        const { host, port, rune, certVerification, enableTor } = settingsStore;

        if (params) {
            route = `${route}?${Object.keys(params)
                .map((key: string) => key + '=' + params[key])
                .join('&')}`;
        }

        const headers: any = this.getHeaders(rune);
        headers['Content-Type'] = 'application/json';

        const url = this.getURL(host, port, route);

        return this.restReq(
            headers,
            url,
            method,
            data,
            certVerification,
            enableTor,
            timeout
        );
    };

    getURL = (
        host: string,
        port: string | number,
        route: string,
        ws?: boolean
    ) => {
        const hostPath = host.includes('://') ? host : `https://${host}`;
        let baseUrl = `${hostPath}${port ? ':' + port : ''}`;

        if (ws) {
            // see LND.getURL: anchored so a host containing "http" is not
            // mangled. Unreachable today (no caller passes ws), kept in
            // sync so reviving it cannot revive the bug.
            baseUrl = baseUrl.replace(/^https/, 'wss').replace(/^http/, 'ws');
        }

        if (baseUrl[baseUrl.length - 1] === '/') {
            baseUrl = baseUrl.slice(0, -1);
        }

        return `${baseUrl}${route}`;
    };

    postRequest = (route: string, data?: any, timeout?: number) =>
        this.request(route, 'post', data, null, timeout);

    getClosedChannels = async () => {
        const channels = await this.postRequest('/v1/listclosedchannels');
        return listClosedChannels(channels);
    };

    getNode = (data: any) =>
        this.postRequest('/v1/listnodes', { id: data.id }).then((res) => {
            return res;
        });
    getTransactions = async () => await getChainTransactions();
    getChannels = async () => {
        const channels = await this.postRequest('/v1/listpeerchannels');
        return await listPeerChannels(channels);
    };
    listPeers = async () => {
        const data = await this.postRequest('/v1/listpeers');
        return (await listPeers(data)).peersWithAliases;
    };
    disconnectPeer = async (pubkey: string) => {
        try {
            await this.postRequest('/v1/disconnect', {
                id: pubkey,
                force: true
            });
            return true;
        } catch (error) {
            console.error(`Error disconnecting peer ${pubkey}:`, error);
            return null;
        }
    };
    getChannelInfo = (shortChanId: string) => {
        const data = this.postRequest('/v1/listchannels', {
            short_channel_id: shortChanId
        });
        return data;
    };
    getBlockchainBalance = () =>
        // listtransactions has to be read after listfunds returns, not
        // alongside it: a deposit listfunds saw must then already be in
        // listtransactions, so a genuine new coin is never mistaken for a
        // resurrected one (see CoreLightningRequestHandler)
        this.postRequest('/v1/listfunds').then((listfunds: any) =>
            this.postRequest('/v1/listtransactions')
                // Drop coins a buggy CLN migration resurrected, but only when
                // listtransactions came back to check against; otherwise keep
                // the old behavior rather than risk hiding real funds
                .then((listTxs: any) =>
                    getBalance(listfunds, knownWalletTxids(listTxs))
                )
                .catch(() => getBalance(listfunds))
        );
    getLightningBalance = () =>
        this.postRequest('/v1/listfunds').then((res) => {
            return getOffchainBalance(res);
        });
    sendCoins = (data: TransactionRequest) => {
        let request: any;
        if (data.utxos) {
            request = {
                destination: data.addr,
                feerate: satPerVbyteToPerkb(data.sat_per_vbyte),
                satoshi: data.amount,
                utxos: data.utxos
            };
        } else {
            request = {
                destination: data.addr,
                feerate: satPerVbyteToPerkb(data.sat_per_vbyte),
                satoshi: data.amount
            };
        }
        return this.postRequest('/v1/withdraw', request);
    };
    getMyNodeInfo = () => this.postRequest('/v1/getinfo');
    // listinvoices filters natively by payment hash, and unlike the SQL query
    // used by getInvoices it is not restricted to paid invoices
    lookupInvoice = (data: any) =>
        this.postRequest('/v1/listinvoices', {
            payment_hash: data.r_hash
        }).then((response: any) => {
            const invoice = response?.invoices?.[0];
            if (!invoice) {
                throw invoiceNotFoundError(
                    localeString(
                        'stores.NostrWalletConnectStore.error.invoiceNotFound'
                    )
                );
            }
            // listinvoices has no description hash either; see getInvoices
            let description_hash: string | undefined;
            try {
                description_hash = Bolt11Utils.decode(
                    invoice.bolt11
                ).description_hash;
            } catch (_e) {
                // no bolt11 (a BOLT 12 invoice) or one that does not decode
            }
            return { ...invoice, description_hash };
        });
    // Poll lookupInvoice for the watched payment hash instead of scanning
    // the invoice list: getInvoices includes unpaid invoices, so on busy
    // nodes the watched invoice can be pushed out of the window before
    // it is paid. rHash arrives hex encoded from the Receive view. A paid
    // invoice is the signal, with no amount check: CLN does not mark a
    // fixed-amount invoice paid for less
    watchInvoicePaid = (
        { rHash }: { rHash: string },
        onPaid: (payload: {
            amountSat: number;
            tx?: string;
            preimage?: string;
        }) => void
    ): (() => void) => {
        const interval = setInterval(() => {
            this.lookupInvoice({ r_hash: rHash })
                .then((result: any) => {
                    const invoice = new Invoice(result);
                    const amountPaid = invoice.getAmount;
                    if (invoice.isPaid && Number(amountPaid) !== 0) {
                        clearInterval(interval);
                        onPaid({
                            amountSat: Number(amountPaid),
                            tx: invoice.getPaymentRequest,
                            preimage: invoice.getRPreimage || undefined
                        });
                    }
                })
                .catch(() => {
                    // invoice not found or node unreachable;
                    // retry on the next tick
                });
        }, 5000);
        return () => clearInterval(interval);
    };
    // CLN's invoices table has no created_at column (only paid_at and
    // expires_at), and ActivityStore only passes creationDateEnd for invoices
    // because paid invoices are filtered by settlement time.
    getInvoices = (data?: any) => {
        const limit =
            typeof data?.limit === 'number' &&
            Number.isInteger(data.limit) &&
            data.limit > 0
                ? data.limit
                : 150;
        const offset =
            typeof data?.offset === 'number' &&
            Number.isInteger(data.offset) &&
            data.offset > 0
                ? data.offset
                : 0;
        const creationDateEnd =
            typeof data?.creationDateEnd === 'number' &&
            Number.isInteger(data.creationDateEnd) &&
            data.creationDateEnd >= 0
                ? data.creationDateEnd
                : undefined;
        const whereClause =
            creationDateEnd !== undefined
                ? ` WHERE (paid_at IS NULL OR paid_at <= ${creationDateEnd})`
                : '';
        const offsetClause = offset > 0 ? ` OFFSET ${offset}` : '';

        return this.postRequest('/v1/sql', {
            query: `SELECT label, bolt11, bolt12, payment_hash, amount_msat, status, amount_received_msat, paid_at, payment_preimage, description, expires_at FROM invoices${whereClause} ORDER BY created_index DESC LIMIT ${limit}${offsetClause};`
        }).then((data: any) => {
            const invoiceList: any[] = [];
            data.rows.forEach((invoice: any) => {
                const bolt11 = invoice[1];
                let creation_date: string | undefined;
                // The invoices table has no description hash column: an
                // invoice made with deschashonly carries it in the bolt11 only
                let description_hash: string | undefined;
                if (bolt11) {
                    try {
                        const decoded = Bolt11Utils.decode(bolt11);
                        creation_date = String(decoded.timestamp);
                        description_hash = decoded.description_hash;
                    } catch (_e) {
                        // ignore decode errors; paid_at still sorts paid invoices
                    }
                }
                invoiceList.push({
                    label: invoice[0],
                    bolt11,
                    payment_hash: invoice[3],
                    amount_msat: invoice[4],
                    status: invoice[5],
                    amount_received_msat: invoice[6],
                    paid_at: invoice[7],
                    payment_preimage: invoice[8],
                    description: sqlText(invoice[9]),
                    description_hash,
                    expires_at: invoice[10],
                    bolt12: invoice[2],
                    creation_date
                });
            });

            return {
                invoices: invoiceList
            };
        });
    };
    createInvoice = async (data: any) => {
        const descriptionHash: string | undefined = data.description_hash;
        // With a hash, a missing memo is the empty description, whose hash
        // CLN can carry like any other
        const description: string | undefined = descriptionHash
            ? data.memo ?? ''
            : data.memo;
        // CLN hashes the description it is given (deschashonly); it cannot
        // take a hash alone. So only the text the hash was made from can
        // carry it: with any other description the invoice would hold a
        // hash the caller did not ask for
        if (
            descriptionHash &&
            sha256StringToHex(description!) !== descriptionHash.toLowerCase()
        ) {
            throw new Error(
                localeString('backends.CLNRest.descriptionHashMismatch')
            );
        }

        return await this.postRequest('/v1/invoice', {
            description,
            label: 'zeus.' + Math.random() * 1000000,
            amount_msat: data.value != 0 ? Number(data.value) * 1000 : 'any',
            expiry: Number(data.expiry_seconds),
            exposeprivatechannels: true,
            deschashonly: descriptionHash ? true : undefined
        });
    };

    // A payment group can mix part statuses: an MPP retry leaves the failed
    // parts beside the pending ones. Rank complete over pending over failed
    // so a group still in flight is not reported as failed. amount_msat
    // and amount_sent_msat both count every part that has not failed, so
    // an in-flight payment shows its amount and the fee stays consistent
    // while some parts are complete and others pending.
    getPayments = (params?: any) => {
        const maxPayments =
            typeof params?.maxPayments === 'number' &&
            Number.isInteger(params.maxPayments) &&
            params.maxPayments > 0
                ? params.maxPayments
                : 150;
        const offset =
            typeof params?.offset === 'number' &&
            Number.isInteger(params.offset) &&
            params.offset > 0
                ? params.offset
                : 0;
        const havingConditions: string[] = [];
        if (
            typeof params?.creationDateStart === 'number' &&
            Number.isInteger(params.creationDateStart) &&
            params.creationDateStart >= 0
        ) {
            havingConditions.push(
                `min(sp.created_at) >= ${params.creationDateStart}`
            );
        }
        if (
            typeof params?.creationDateEnd === 'number' &&
            Number.isInteger(params.creationDateEnd) &&
            params.creationDateEnd >= 0
        ) {
            havingConditions.push(
                `min(sp.created_at) <= ${params.creationDateEnd}`
            );
        }
        const havingClause = havingConditions.length
            ? ` having ${havingConditions.join(' and ')}`
            : '';
        const offsetClause = offset > 0 ? ` offset ${offset}` : '';

        return this.postRequest('/v1/sql', {
            query: `select sp.payment_hash, sp.groupid, case when sum(sp.status = 'complete') > 0 then 'complete' when sum(sp.status = 'pending') > 0 then 'pending' else 'failed' end as status, min(sp.destination) as destination, min(sp.created_at) as created_at, min(sp.description) as description, min(sp.bolt11) as bolt11, min(sp.bolt12) as bolt12, sum(case when sp.status != 'failed' then sp.amount_sent_msat else null end) as amount_sent_msat, sum(case when sp.status != 'failed' then sp.amount_msat else 0 end) as amount_msat, max(sp.payment_preimage) as preimage from sendpays sp group by sp.payment_hash, sp.groupid${havingClause} order by created_index desc limit ${maxPayments}${offsetClause}`
        }).then((data: any) => {
            const paymentList: any[] = [];
            data.rows.forEach((pay: any) => {
                paymentList.push({
                    payment_hash: pay[0],
                    groupid: pay[1],
                    status: pay[2],
                    destination: pay[3],
                    created_at: pay[4],
                    description: pay[5],
                    bolt11: pay[6],
                    bolt12: pay[7],
                    amount_sent_msat: pay[8],
                    amount_msat: pay[9],
                    preimage: pay[10]
                });
            });

            return {
                payments: paymentList
            };
        });
    };

    // targeted lookup via listpays' payment_hash filter. listpays returns
    // one entry per retry group, so prefer a settled attempt, then a
    // pending one, over stale failed groups from earlier retries. The
    // status is mapped to LND's enum strings so trackPaymentToTerminal
    // and the NWC reconcile helpers read it uniformly.
    lookupPayment = (data: { payment_hash: string }) =>
        this.postRequest('/v1/listpays', {
            payment_hash: data.payment_hash
        }).then((response: any) => {
            const pays = response?.pays || [];
            if (pays.length === 0) return null;
            const pay =
                pays.find((p: any) => p.status === 'complete') ||
                pays.find((p: any) => p.status === 'pending') ||
                pays[pays.length - 1];
            return {
                payment_hash: pay.payment_hash,
                status:
                    pay.status === 'complete'
                        ? 'SUCCEEDED'
                        : pay.status === 'failed'
                        ? 'FAILED'
                        : 'IN_FLIGHT',
                destination: pay.destination,
                // creation_date is what the send tracker's stale-attempt
                // check and models/Payment read first
                creation_date: pay.created_at?.toString(),
                created_at: pay.created_at?.toString(),
                bolt11: pay.bolt11,
                bolt12: pay.bolt12,
                amount_msat: pay.amount_msat,
                amount_sent_msat: pay.amount_sent_msat,
                preimage: pay.preimage
            };
        });

    getNewAddress = (data: any) => {
        let addresstype: string | undefined;

        switch (data.type) {
            case '0':
                addresstype = 'bech32';
                break;
            case '4':
                addresstype = 'p2tr';
                break;
            default:
                addresstype = undefined;
        }

        const params = addresstype ? { addresstype } : {};
        const res = this.postRequest('/v1/newaddr', params);
        return res;
    };

    openChannelSync = (data: OpenChannelRequest) => {
        let request: any;
        const feeRate = satPerVbyteToPerkb(data.sat_per_vbyte || 0);

        request = {
            id: data.id,
            amount: data.fundMax ? 'all' : data.satoshis,
            feerate: feeRate,
            announce: !data.privateChannel ? true : false,
            minconf: data.min_confs
        };

        if (data.utxos && data.utxos.length > 0) request.utxos = data.utxos;

        return this.postRequest('/v1/fundchannel', request);
    };
    connectPeer = (data: any) => {
        const [host, port] = data.addr.host.split(':');
        const body: any = { id: data.addr.pubkey };
        if (host) {
            body.host = host;
            body.port = parseInt(port);
        }
        return this.postRequest('/v1/connect', body);
    };
    decodePaymentRequest = (urlParams?: Array<string>) =>
        this.postRequest('/v1/decode', {
            string: urlParams && urlParams[0]
        });

    // xpay and xkeysend only accept an absolute fee cap (maxfee), not
    // maxfeepercent. fee_limit_sat is the source of truth: FeeLimit
    // already emits the percent-derived sat amount as fee_limit_sat in
    // percent mode, so the cap always matches what the fee UI displays.
    // A limit of 0 is a real cap of zero. Returning undefined leaves the
    // cap to xpay's default of max(5000msat, 1%).
    private getMaxFeeMsat = (data: any) =>
        feeLimitSatsToMaxRoutingFeeMsat(data.fee_limit_sat);

    // xpay and xkeysend results omit status and payment_hash: synthesize
    // both so handlePayment success detection and payment note keys
    // (note-<payment_hash>) keep working. hash = SHA256(preimage), and
    // xpay only resolves on success (failures reject via the HTTP error
    // path), so status is always complete here.
    private formatXpayResult = (result: any) => {
        const formatted: any = { ...result, status: 'complete' };
        if (result?.payment_preimage) {
            formatted.payment_hash = sha256Hex(
                Base64Utils.hexToBytes(result.payment_preimage)
            );
        }
        return formatted;
    };

    // pay and keysend answer status 'pending' when retry_for ends while
    // parts are still out. Map it to LND's IN_FLIGHT, as lookupPayment
    // does, so TransactionsStore holds the send guard and tracks the
    // payment instead of showing it as failed: a retry of a keysend sends
    // a second payment.
    private formatLegacyPayResult = (result: any) =>
        result?.status === 'pending'
            ? { ...result, status: 'IN_FLIGHT' }
            : result;

    // cln blocks on /v1/pay, /v1/xpay, /v1/keysend, and /v1/xkeysend for
    // up to retry_for seconds, so the request timeout needs headroom past
    // that deadline or the definitive response is discarded as a generic
    // transport timeout. Mirror LND's payLightningInvoice: race the call
    // against the payment-timed-out shape so a slow payment surfaces as
    // "may be in transit, check Activity" instead of a retryable-looking
    // error (dangerous on keysend, where a retry double-sends).
    // formatResult runs on the real response only, inside the race, so
    // the timed-out shape is never marked status complete.
    private payWithTimeout = (
        route: string,
        request: any,
        data: any,
        formatResult?: (result: any) => any
    ) => {
        const timeoutSeconds = Number(data.timeout_seconds) || 60;

        const forcedTimeout = async (time_ms: number, response: any) => {
            await new Promise((res) => setTimeout(res, time_ms));
            return response;
        };

        let call = this.postRequest(
            route,
            request,
            (timeoutSeconds + 5) * 1000
        );
        if (formatResult) call = call.then(formatResult);

        return Promise.race([
            forcedTimeout((timeoutSeconds + 1) * 1000, {
                payment_error: localeString(
                    'views.SendingLightning.paymentTimedOut'
                ),
                // outcome unknown on the node: lets the caller track the
                // payment to a terminal state instead of reporting failure
                payment_timed_out: true
            }),
            call
        ]);
    };

    payLightningInvoice = async (data: any) => {
        const maxfee = this.getMaxFeeMsat(data);

        // pay is deprecated in CLN v26.06 and removed in v27.03; use xpay
        // (available since v24.11) when the node has it
        if (!this.supports('v24.11')) {
            const legacyRequest: any = {
                bolt11: data.payment_request,
                retry_for: data.timeout_seconds
            };
            if (data.amt) legacyRequest.amount_msat = Number(data.amt) * 1000;
            // pay takes either a percent cap or an absolute maxfee, not
            // both. maxfee predates clnrest itself, so no version gate.
            // Prefer fee_limit_sat so the cap matches the fee UI, same
            // as the xpay path.
            if (maxfee !== undefined) {
                legacyRequest.maxfee = maxfee;
            } else if (data.max_fee_percent) {
                legacyRequest.maxfeepercent = data.max_fee_percent;
            }
            return this.payWithTimeout(
                '/v1/pay',
                legacyRequest,
                data,
                this.formatLegacyPayResult
            );
        }

        const request: any = {
            invstring: data.payment_request,
            retry_for: data.timeout_seconds
        };
        if (data.amt) request.amount_msat = Number(data.amt) * 1000;
        if (maxfee !== undefined) request.maxfee = maxfee;

        return this.payWithTimeout(
            '/v1/xpay',
            request,
            data,
            this.formatXpayResult
        );
    };
    sendKeysend = async (data: any) => {
        const maxfee = this.getMaxFeeMsat(data);

        // keysend is deprecated in CLN v26.06 and removed in v27.03; use
        // xkeysend (introduced alongside the deprecation in v26.06) when
        // the node has it
        if (!this.supports('v26.06')) {
            const legacyRequest: any = {
                destination: data.pubkey,
                retry_for: data.timeout_seconds
            };
            if (data.amt) legacyRequest.amount_msat = Number(data.amt) * 1000;
            // keysend takes either a percent cap or an absolute maxfee,
            // not both, and only gained maxfee in v24.11: on older nodes
            // express the fixed cap as the equivalent percent of the
            // keysend amount (capped at CLN's 100% param limit). CLN
            // reads the percent to whole ppm and floors the budget, so
            // round up to 4 decimals to keep the cap at or above the
            // fixed limit. Prefer fee_limit_sat so the cap matches the fee
            // UI, same as pay, xpay and xkeysend: in percent mode it holds
            // the rounded-up sat amount the UI shows, and the raw percent
            // would cap below it.
            if (maxfee !== undefined && this.supports('v24.11')) {
                legacyRequest.maxfee = maxfee;
            } else if (maxfee !== undefined && data.amt) {
                legacyRequest.maxfeepercent = BigNumber.min(
                    new BigNumber(data.fee_limit_sat)
                        .times(100)
                        .dividedBy(data.amt)
                        .decimalPlaces(4, BigNumber.ROUND_CEIL),
                    100
                ).toNumber();
            } else if (data.max_fee_percent) {
                legacyRequest.maxfeepercent = data.max_fee_percent;
            }
            // With maxfeepercent, keysend raises any budget below
            // exemptfee (default 5000 msat) to exemptfee. Send 0 so the
            // percent is the whole cap. Not allowed alongside maxfee,
            // which already sets the exemption to 0.
            if (legacyRequest.maxfeepercent !== undefined) {
                legacyRequest.exemptfee = 0;
            }
            return this.payWithTimeout(
                '/v1/keysend',
                legacyRequest,
                data,
                this.formatLegacyPayResult
            );
        }

        const request: any = {
            destination: data.pubkey,
            retry_for: data.timeout_seconds
        };
        if (data.amt) request.amount_msat = Number(data.amt) * 1000;
        if (maxfee !== undefined) request.maxfee = maxfee;

        return this.payWithTimeout(
            '/v1/xkeysend',
            request,
            data,
            this.formatXpayResult
        );
    };
    // Core Lightning names channels by channel_id; ZEUS knows them by
    // funding txid
    private findSpliceChannelId = async (
        fundingTxid: string
    ): Promise<string> => {
        const { channels } = await this.postRequest('/v1/listpeerchannels');
        const channel = (channels || []).find(
            (c: any) => c.funding_txid === fundingTxid
        );
        if (!channel?.channel_id) {
            throw new Error(
                localeString('error.channelNotFound', { fundingTxid })
            );
        }
        return channel.channel_id;
    };

    // splicein and spliceout answer once the splice transaction is signed
    // with the peer and broadcast. When our wait runs out first the splice
    // may still go through, so that is the Splicing screen's "requested"
    // state rather than a failure the user would retry
    private spliceAndWait = async (route: string, request: any) => {
        const call = this.postRequest(route, request, SPLICE_TIMEOUT_MS + 5000)
            .then((result: any) => ({
                success: true,
                funding_txid_str: result?.txid
            }))
            .catch((error: any) => {
                throw new Error(
                    dropUnsentTx(
                        unwrapSpliceError(error?.message || String(error))
                    )
                );
            });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waited = new Promise<any>((resolve) => {
            timer = setTimeout(
                () => resolve({ success: true }),
                SPLICE_TIMEOUT_MS
            );
        });
        try {
            return await Promise.race([call, waited]);
        } finally {
            clearTimeout(timer);
        }
    };

    // Both take the fee on top of the amount: splicein from the wallet,
    // spliceout from the channel
    spliceIn = async ({
        fundingTxid,
        amountSats
    }: {
        fundingTxid: string;
        amountSats: number;
    }) => {
        const channel = await this.findSpliceChannelId(fundingTxid);
        return this.spliceAndWait('/v1/splicein', {
            channel,
            amount: `${Number(amountSats)}sat`
        });
    };

    // without a destination the funds go to the node's own wallet
    spliceOut = async ({
        fundingTxid,
        amountSats,
        address
    }: {
        fundingTxid: string;
        amountSats: number;
        address?: string;
    }) => {
        const channel = await this.findSpliceChannelId(fundingTxid);
        const request: any = { channel, amount: `${Number(amountSats)}sat` };
        if (address) request.destination = address;
        return this.spliceAndWait('/v1/spliceout', request);
    };

    closeChannel = (urlParams?: Array<string>) => {
        const request = {
            id: urlParams && urlParams[0],
            unilateraltimeout: urlParams && urlParams[1] ? 2 : 0
        };
        return this.postRequest('/v1/close', request);
    };
    getFees = () =>
        this.postRequest('/v1/getinfo').then((res: any) => ({
            total_fee_sum: res.fees_collected_msat / 1000
        }));
    setFees = (data: any) =>
        this.postRequest('/v1/setchannel', {
            id: data.global ? 'all' : data.channelId,
            feebase: data.base_fee_msat,
            feeppm: data.fee_rate
        });
    getUTXOs = async () => await getChainUTXOs();
    getSpliceHistory = async () => await getChainSpliceHistory();
    signMessage = (message: string) =>
        this.postRequest('/v1/signmessage', {
            message
        });
    verifyMessage = (data: any) =>
        this.postRequest('/v1/checkmessage', {
            message: data.msg,
            zbase: data.signature
        });
    lnurlAuth = async (r_hash: string) => {
        const signed = await this.signMessage(r_hash);
        return {
            signature: sha256Bytes(
                Base64Utils.stringToUint8Array(signed.signature)
            )
        };
    };

    getForwardingHistory = (
        _hours?: number,
        _chanIdIn?: string,
        _chanIdOut?: string
    ) => {
        const data = this.postRequest('/v1/listforwards', {
            status: 'settled',
            limit: 10000000,
            index: 'created'
        });
        return data;
    };

    // BOLT 12 / Offers
    listOffers = () =>
        this.postRequest('/v1/listoffers', { active_only: true });
    createWithdrawalRequest = ({
        amount,
        description
    }: {
        amount: string;
        description: string;
    }) => {
        return this.postRequest('/v1/invoicerequest', {
            // invoicerequest reads a bare number as msat
            amount: Number(amount) * 1000,
            description
        });
    };
    // sendinvoice waits until the payer pays or its timeout runs out (90 s,
    // CLN's default, sent so both sides use the same value). The request
    // gets 5 s past that, as in payWithTimeout, or the backend default of
    // 30 s ends it while the payment can still arrive.
    redeemWithdrawalRequest = ({
        invreq,
        label
    }: {
        invreq: string;
        label: string;
    }) => {
        const timeoutSeconds = 90;
        return this.postRequest(
            '/v1/sendinvoice',
            {
                invreq,
                label,
                timeout: timeoutSeconds
            },
            (timeoutSeconds + 5) * 1000
        );
    };
    createOffer = ({
        description,
        label,
        singleUse
    }: {
        description?: string;
        label?: string;
        singleUse?: boolean;
    }) =>
        this.postRequest('/v1/offer', {
            amount: 'any',
            description,
            label,
            single_use: singleUse || false
        });
    disableOffer = ({ offer_id }: { offer_id: string }) =>
        this.postRequest('/v1/disableoffer', { offer_id });
    fetchInvoiceFromOffer = async (
        bolt12: string,
        amountSatoshis: string,
        timeoutSeconds?: number | string,
        // Accepted for signature parity with the ldk-node backend, which pays
        // inside this call and so must apply the fee limit itself. CLN only
        // fetches the invoice here; the payment goes through PaymentRequest,
        // which applies the user's fee limit downstream.
        _feeLimitSat?: number | string
    ) => {
        return await this.postRequest('/v1/fetchinvoice', {
            offer: bolt12,
            amount_msat: Number(amountSatoshis) * 1000,
            timeout: timeoutSeconds ? Number(timeoutSeconds) : 60
        });
    };
    getRoutes = ({
        source,
        destination,
        amount_msat,
        layers,
        maxfee_msat,
        final_cltv
    }: {
        source: string;
        destination: string;
        amount_msat: number;
        layers?: string[];
        maxfee_msat?: number;
        final_cltv?: number;
    }) => {
        return this.postRequest(
            '/v1/getroutes',
            {
                source,
                destination,
                amount_msat,
                layers,
                maxfee_msat,
                final_cltv
            },
            30000
        );
    };
    askReneCreateLayer = ({ layer }: { layer: string }) => {
        return this.postRequest('/v1/askrene-create-layer', { layer }, 30000);
    };
    askReneUpdateChannel = ({
        short_channel_id_dir,
        layer,
        enabled = false
    }: {
        short_channel_id_dir: string;
        layer: string;
        enabled?: boolean;
    }) => {
        return this.postRequest(
            '/v1/askrene-update-channel',
            {
                short_channel_id_dir,
                layer,
                enabled
            },
            30000
        );
    };
    askReneRemoveLayer = ({ layer }: { layer: string }) => {
        return this.postRequest('/v1/askrene-remove-layer', { layer }, 30000);
    };
    sendPay = ({
        route,
        payment_hash,
        payment_secret,
        bolt11
    }: {
        route: any[];
        payment_hash: string;
        payment_secret?: string;
        bolt11?: string;
    }) => {
        const params: any = {
            route,
            payment_hash
        };

        if (payment_secret) {
            params.payment_secret = payment_secret;
        }

        if (bolt11) {
            params.bolt11 = bolt11;
        }

        return this.postRequest('/v1/sendpay', params, 30000);
    };
    waitSendPay = ({
        payment_hash,
        timeout
    }: {
        payment_hash: string;
        timeout?: number;
    }) => {
        const params: any = {
            payment_hash
        };

        if (timeout) {
            params.timeout = timeout;
        }

        return this.postRequest('/v1/waitsendpay', params, 120000);
    };

    supportsPeers = () => true;
    supportsMessageSigning = () => true;
    supportsMessageVerification = () => true;
    requiresVerifyPubkey = () => false;
    supportsAddressMessageSigning = () => false;
    supportsLnurlAuth = () => true;
    supportsOnchainBalance = () => true;
    supportsOnchainSends = () => true;
    supportsOnchainReceiving = () => true;
    // listfunds cannot attribute unconfirmed outputs to self-transfers
    supportsUnconfirmedTransactionOrigin = () => false;
    supportsLightningSends = () => true;
    supportsKeysend = () => true;
    supportsPaymentLookup = () => true;
    supportsChannelManagement = () => true;
    supportsCircularRebalancing = () => true;
    supportsForceClose = () => false;
    supportsPendingChannels = () => false;
    supportsClosedChannels = () => true;
    supportsMPP = () => false;
    supportsAMP = () => false;
    supportsCoinControl = () => true;
    supportsChannelCoinControl = () => true;
    supportsHopPicking = () => false;
    supportsWithdrawalRequests = () => true;
    supportsAccounts = () => false;
    supportsRouting = () => true;
    supportsNodeInfo = () => true;
    singleFeesEarnedTotal = () => false;
    supportsAddressTypeSelection = () => true;
    supportsNestedSegWit = () => false;
    supportsTaproot = () => true;
    supportsBumpFee = () => false;
    supportsOnchainSendFeeRate = () => true;
    supportsChannelOpenFeeRate = () => true;
    supportsChannelOpenMinConfs = () => true;
    supportsFlowLSP = () => false;
    supportsNetworkInfo = () => false;
    supportsSimpleTaprootChannels = () => false;
    supportsCustomPreimages = () => false;
    supportsDescriptionHashInvoices = () => true;
    // CLN hashes the description it is given (deschashonly), so it needs
    // the text the hash was made from
    supportsDescriptionHashOnlyInvoices = () => false;
    supportsSweep = () => true;
    // splicein and spliceout, with splicing on by default, came in v26.04,
    // but before v26.06.8 a splice-in aborts over its own fee (#9105) and
    // a force close after a splice can broadcast a revoked commitment (#9578)
    supportsSplicing = () => this.supports('v26.06.8');
    // its splice plugin refuses to pay a Bitcoin address (still so in
    // v26.04), so splice-outs go to the node's own wallet
    supportsSpliceOutToAddress = () => false;
    // splicein and spliceout take no fee rate (v26.06.8)
    supportsSpliceFeeRate = () => false;
    supportsOnchainSendMax = () => true;
    supportsChannelMemo = () => false;
    supportsOnchainBatching = () => false;
    supportsChannelBatching = () => false;
    supportsChannelFundMax = () => true;
    supportsLSPScustomMessage = () => false;
    supportsLSPS1rest = () => true;
    supportsBolt11BlindedRoutes = () => false;
    supportsAddressesWithDerivationPaths = () => false;
    supportsOffers = () => true;
    // fetchinvoice hands back the invoice for the PaymentRequest screen to
    // review and pay; the offer itself is never paid directly
    supportsOffersDirectPay = () => false;
    supportsListingOffers = () => true;
    supportsBolt12Address = () => true;
    supportsCustomFeeLimit = () => true;
    isLNDBased = () => false;
    supportsForwardingHistory = () => true;
    supportInboundFees = () => false;
    supportsDevTools = () => true;
    supportsCashuWallet = () => false;
    supportsSettingInvoiceExpiration = () => true;
    supportsNostrWalletConnectService = () => true;
    supportsActivityPaging = () => true;
    supportsActivityDateFilter = () => true;
}
