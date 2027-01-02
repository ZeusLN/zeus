import { Platform } from 'react-native';
import { action, observable, runInAction } from 'mobx';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { Notifications } from 'react-native-notifications';

import { io } from 'socket.io-client';

import CashuStore from './CashuStore';
import NodeInfoStore from './NodeInfoStore';
import SettingsStore from './SettingsStore';

import BackendUtils from '../utils/BackendUtils';
import {
    authChallengeRequestBody,
    isValidAuthChallenge,
    INVALID_AUTH_CHALLENGE_ERROR,
    ZEUS_PAY_AUTH_TAG
} from '../utils/AuthChallengeUtils';
import { localeString } from '../utils/LocaleUtils';
import { cashuErrorForDisplay } from '../utils/ErrorUtils';
import { CDKErrorType } from '../cashu-cdk/types';

import Storage from '../storage';

const LNURL_HOST = 'https://zeuspay.com';
const LNURL_SOCKET_PATH = '/stream';

// ZEUS Pay sends open Cashu payments in the status `paid` list and in the
// socket `paid` event. Both are server-supplied: only an object with a
// non-empty string quote id can be redeemed or deleted.
const isOpenCashuPayment = (item: any) =>
    item !== null &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    typeof item.quote_id === 'string' &&
    item.quote_id !== '';

export const REDEEM_ALL_TOTAL_HOLD_MS = 2000;

export const LEGACY_ADDRESS_ACTIVATED_STRING = 'olympus-lightning-address';
export const LEGACY_HASHES_STORAGE_STRING = 'olympus-lightning-address-hashes';

export const ADDRESS_ACTIVATED_STRING = 'zeuspay-lightning-address';
// Preimages left on the device by retired Zaplocker addresses. Nothing reads
// them anymore; the key is kept so address deletion and data wipes clear it.
export const HASHES_STORAGE_STRING = 'zeuspay-lightning-address-hashes';

export const ZEUS_PAY_DOMAIN_KEYS = [
    {
        key: 'zeuspay.com',
        value: 'zeuspay.com'
    },
    {
        key: 'zeusnuts.com',
        value: 'zeusnuts.com'
    }
];

interface Auth {
    verification: string;
    signature: string;
}

interface Perk {
    title: string;
    note?: string;
    value?: string;
    links?: PerkLink[];
    comingSoon?: boolean;
}

interface PerkLink {
    title: string;
    url: string;
}

interface CashuRedeemResult {
    rejected: boolean;
    credited: boolean;
    creditedSats: number;
    errorMsg?: string;
}

const positiveIntegerSats = (amount: unknown): number =>
    typeof amount === 'number' && Number.isInteger(amount) && amount > 0
        ? amount
        : 0;

export default class LightningAddressStore {
    @observable public lightningAddress: string;
    @observable public lightningAddressHandle: string;
    @observable public lightningAddressDomain: string;
    @observable public lightningAddressType: string;
    @observable public noffer: string | null = null;
    @observable public zeusPlusExpiresAt: any;
    @observable public zeusPlusAnnualFeeSats: any;
    @observable public legacyAccount: boolean = false;
    @observable public perks: Perk[] = [];
    @observable public image: string | null = null;
    @observable public bio: string | null = null;
    @observable public loading: boolean = false;
    // Preference updates still being saved. Kept here rather than in the
    // settings screen so it survives leaving and reopening the screen.
    @observable public preferenceSaves: number = 0;
    // Preference values ZEUS Pay accepted that this device could not save.
    // Also kept here so a screen reopened before the save failed shows them.
    @observable public unsavedPreferences: { [key: string]: any } = {};
    @observable public redeeming: boolean = false;
    @observable public redeemingAll: boolean = false;
    // Progress of the current (or last) Redeem All batch
    @observable public redeemAllTotal: number = 0;
    @observable public redeemAllRedeemed: number = 0;
    @observable public redeemAllAmountMsat: number = 0;
    // Keeps the batch total on screen briefly after the batch finishes
    @observable public showRedeemAllTotal: boolean = false;
    private redeemAllTotalTimer?: ReturnType<typeof setTimeout>;
    @observable public error: boolean = false;
    @observable public error_msg: string | undefined;
    @observable public paid: any = [];
    @observable public minimumSats: number;
    @observable public socket: any;
    // Set from prepareToAutomaticallyAcceptCashu until the socket is
    // assigned, so a second call during the auth request opens no other
    private socketPending: boolean = false;
    // Bumped by reset(): an auth request, socket, quote redeem or Redeem All
    // started before it belongs to the previous wallet. The auth request must
    // not fill the cache, and the socket, quote redeem or Redeem All stops at
    // its next step
    private generation: number = 0;
    // Redeems in flight by quote id (socket event, Redeem All, a tap on
    // a payment)
    private redeemingQuotes = new Map<string, Promise<CashuRedeemResult>>();
    // Per-call outcomes keyed by the promise `redeemCashu` returns, so
    // `redeemAllOpenPaymentsCashu` can keep calling `this.redeemCashu(...)`
    // (preserving its Promise<boolean> contract and existing tests that spy
    // on `redeemCashu`) and read each quote's own credited outcome without
    // touching shared `this.error`.
    private redeemCashuResults = new WeakMap<
        Promise<boolean>,
        CashuRedeemResult
    >();
    // Active Redeem All batch, if any. A second caller joins it instead of
    // running a competing loop over the same open payments.
    private redeemAllInFlight?: Promise<boolean>;
    // Push
    @observable public currentDeviceToken: string;
    @observable public serviceDeviceToken: string;
    private pendingPushUpdate: boolean = false;
    // Auth
    auth?: Auth;
    authDate?: Date;

    cashuStore: CashuStore;
    nodeInfoStore: NodeInfoStore;
    settingsStore: SettingsStore;

    constructor(
        cashuStore: CashuStore,
        nodeInfoStore: NodeInfoStore,
        settingsStore: SettingsStore
    ) {
        this.cashuStore = cashuStore;
        this.nodeInfoStore = nodeInfoStore;
        this.settingsStore = settingsStore;
    }

    private getAuthData = async () => {
        const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);

        if (this.auth && this.authDate && this.authDate > tenMinutesAgo) {
            return this.auth;
        } else {
            const generation = this.generation;
            const authResponse = await ReactNativeBlobUtil.fetch(
                'POST',
                `${LNURL_HOST}/api/lnurl/auth/v2`,
                { 'Content-Type': 'application/json' },
                authChallengeRequestBody(
                    this.nodeInfoStore.nodeInfo.identity_pubkey
                )
            );

            const authData = authResponse.json();
            if (authResponse.info().status !== 200) throw authData.error;

            const { verification } = authData;
            if (!isValidAuthChallenge(verification, ZEUS_PAY_AUTH_TAG)) {
                throw new Error(INVALID_AUTH_CHALLENGE_ERROR);
            }
            const signData = await BackendUtils.signMessage(verification);
            const signature = signData.zbase || signData.signature;
            const auth = { verification, signature };

            // a reset during this request means the signature is for the
            // previous wallet; caching it would make the next wallet's
            // calls fail with 'invalid signature' for up to 10 minutes
            if (generation === this.generation) {
                this.auth = auth;
                this.authDate = new Date(Date.now());
            }

            return auth;
        }
    };

    private setLightningAddress = async (handle: string, domain: string) => {
        await Storage.setItem(ADDRESS_ACTIVATED_STRING, true);
        runInAction(() => {
            this.lightningAddressHandle = handle;
            this.lightningAddressDomain = domain;
            this.lightningAddress = `${handle}@${domain}`;
        });
    };

    @action
    public createCashu = async (mint_url: string) => {
        this.error = false;
        this.error_msg = '';
        this.loading = true;

        try {
            const { verification, signature } = await this.getAuthData();

            if (!this.cashuStore.cashuWallets[mint_url]) {
                await this.cashuStore.initializeWallet(mint_url);
            }

            const createResponse = await ReactNativeBlobUtil.fetch(
                'POST',
                `${LNURL_HOST}/api/lnurl/create`,
                { 'Content-Type': 'application/json' },
                JSON.stringify({
                    pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                    cashu_pubkey: this.cashuStore.cashuWallets[mint_url].pubkey,
                    message: verification,
                    signature,
                    mint_url,
                    address_type: 'cashu'
                })
            );

            const createData = createResponse.json();
            if (createResponse.info().status !== 200 || !createData.success) {
                throw createData.error;
            }

            const { handle: responseHandle, domain, success } = createData;

            if (responseHandle) {
                this.setLightningAddress(responseHandle, domain);
            }

            await this.settingsStore.updateSettings({
                lightningAddress: {
                    enabled: true,
                    automaticallyAccept: true,
                    allowComments: true,
                    mintUrl: mint_url
                }
            });

            runInAction(() => {
                // ensure push credentials are in place
                // right after creation
                this.updatePushCredentials().catch((e) =>
                    console.log('Failed to update push credentials', e)
                );
                this.loading = false;
            });

            return { success };
        } catch (error) {
            const error_msg = error?.toString();
            runInAction(() => {
                this.error_msg = error_msg;
                this.error = true;
                this.loading = false;
            });
            throw error;
        }
    };

    @action
    public createNWC = async (nwc_string: string) => {
        this.error = false;
        this.error_msg = '';
        this.loading = true;

        try {
            const { verification, signature } = await this.getAuthData();

            const createResponse = await ReactNativeBlobUtil.fetch(
                'POST',
                `${LNURL_HOST}/api/lnurl/create`,
                { 'Content-Type': 'application/json' },
                JSON.stringify({
                    pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                    message: verification,
                    signature,
                    nwc_string,
                    address_type: 'nwc'
                })
            );

            const createData = createResponse.json();
            if (createResponse.info().status !== 200 || !createData.success) {
                throw createData.error;
            }

            const { handle: responseHandle, domain, success } = createData;

            if (responseHandle) {
                this.setLightningAddress(responseHandle, domain);
            }

            await this.settingsStore.updateSettings({
                lightningAddress: {
                    enabled: true,
                    automaticallyAccept: true,
                    allowComments: true
                }
            });

            runInAction(() => {
                // ensure push credentials are in place
                // right after creation
                this.updatePushCredentials().catch((e) =>
                    console.log('Failed to update push credentials', e)
                );
                this.loading = false;
            });

            return { success };
        } catch (error) {
            const error_msg = error?.toString();
            runInAction(() => {
                this.error_msg = error_msg;
                this.error = true;
                this.loading = false;
            });
            throw error;
        }
    };

    @action
    public testNWCConnectionString = async (nwc_string: string) => {
        this.error = false;
        this.error_msg = '';
        this.loading = true;

        try {
            const createResponse = await ReactNativeBlobUtil.fetch(
                'POST',
                `${LNURL_HOST}/api/lnurl/nwc/test`,
                { 'Content-Type': 'application/json' },
                JSON.stringify({
                    nwc_string
                })
            );

            const createData = createResponse.json();
            if (createResponse.info().status !== 200 || !createData.success) {
                throw createData.error;
            }

            const { success, error } = createData;

            runInAction(() => {
                if (error) {
                    this.error = true;
                    this.error_msg = error;
                }
                this.loading = false;
            });

            return { success };
        } catch (error) {
            const error_msg = error?.toString();
            runInAction(() => {
                this.error_msg = error_msg;
                this.error = true;
                this.loading = false;
            });
            throw error;
        }
    };

    @action
    public update = async (updates: any) => {
        this.error = false;
        this.error_msg = '';
        this.loading = true;

        try {
            const { verification, signature } = await this.getAuthData();

            const updateResponse = await ReactNativeBlobUtil.fetch(
                'POST',
                `${LNURL_HOST}/api/lnurl/update`,
                { 'Content-Type': 'application/json' },
                JSON.stringify({
                    pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                    message: verification,
                    signature,
                    updates
                })
            );

            const updateData = updateResponse.json();
            if (updateResponse.info().status !== 200 || !updateData.success) {
                throw updateData.error;
            }

            const { handle, domain, success } = updateData;

            // Preimages from a former Zaplocker address have no use
            // after switching to another address type
            if (updates?.address_type) {
                await Storage.setItem(HASHES_STORAGE_STRING, '').catch(
                    (e: any) => console.log('Error clearing local hashes', e)
                );
            }

            if (handle) {
                this.setLightningAddress(handle, domain || 'zeuspay.com');
            }

            this.loading = false;
            return { success };
        } catch (error) {
            const error_msg = error?.toString();
            runInAction(() => {
                this.loading = false;
                this.error = true;
                this.error_msg = error_msg;
            });
            throw error;
        }
    };

    @action
    public status = async (isRedeem?: boolean) => {
        this.loading = true;
        const pubkey = this.nodeInfoStore.nodeInfo?.identity_pubkey;

        try {
            const { verification, signature } = await this.getAuthData();

            const statusResponse = await ReactNativeBlobUtil.fetch(
                'POST',
                `${LNURL_HOST}/api/lnurl/status`,
                { 'Content-Type': 'application/json' },
                JSON.stringify({
                    pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                    message: verification,
                    signature
                })
            );

            const statusData = statusResponse.json();
            if (statusResponse.info().status !== 200 || !statusData.success) {
                throw statusData.error;
            }

            const {
                paid,
                minimumSats,
                handle,
                domain,
                addressType,
                plusExpiresAt,
                plusAnnualFeeSats,
                legacyAccount,
                perks,
                deviceToken,
                image,
                bio,
                noffer
            } = statusData;

            // Keep the list only when it is an array, and only its open
            // payments, so one bad entry cannot break the Lightning address
            // screen or Redeem All.
            const openPayments = Array.isArray(paid)
                ? paid.filter(isOpenCashuPayment)
                : [];

            runInAction(() => {
                if (!isRedeem) {
                    this.error = false;
                    this.error_msg = '';
                }
                this.loading = false;
                // only Cashu payments can be redeemed in the app; held
                // payments to a retired Zaplocker address are dropped
                this.paid = addressType === 'cashu' ? openPayments : [];
                this.minimumSats = minimumSats;
                this.lightningAddressHandle = handle;
                this.lightningAddressDomain = domain;
                this.lightningAddressType = addressType;
                this.zeusPlusExpiresAt = plusExpiresAt;
                this.zeusPlusAnnualFeeSats = plusAnnualFeeSats;
                this.legacyAccount = legacyAccount;
                this.perks = perks;
                this.image = image || null;
                this.bio = bio || null;
                this.noffer = noffer || null;
                this.serviceDeviceToken = deviceToken;
                if (handle && domain) {
                    this.lightningAddress = `${handle}@${domain}`;
                }
            });

            // ZEUS Pay keys the address to the node pubkey, so it can exist
            // without this install having created it (restore, reinstall,
            // reset settings). `enabled` gates the startup redeem, the
            // socket and Receive, so bring it in line with the server. A
            // retired Zaplocker address stays off, and a reply for a node
            // the user has since switched away from is ignored.
            if (
                handle &&
                (addressType === 'cashu' || addressType === 'nwc') &&
                this.nodeInfoStore.nodeInfo?.identity_pubkey === pubkey &&
                !this.settingsStore.settings?.lightningAddress?.enabled
            ) {
                await this.settingsStore.updateSettingsGroup(
                    'lightningAddress',
                    { enabled: true }
                );
                if (
                    addressType === 'cashu' &&
                    this.settingsStore.settings?.lightningAddress
                        ?.automaticallyAccept
                ) {
                    this.prepareToAutomaticallyAcceptCashu();
                }
            }
        } catch (error) {
            const error_msg = error?.toString();
            runInAction(() => {
                this.loading = false;
                this.error = true;
                this.error_msg = error_msg;
            });
            throw error;
        }
    };

    private callRedeemEndpoint = async (quote_id: string) => {
        const { verification, signature } = await this.getAuthData();

        const redeemResponse = await ReactNativeBlobUtil.fetch(
            'POST',
            `${LNURL_HOST}/api/lnurl/nuts/redeem`,
            { 'Content-Type': 'application/json' },
            JSON.stringify({
                pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                message: verification,
                signature,
                quoteId: quote_id
            })
        );

        const redeemData = redeemResponse.json();

        if (redeemResponse.info().status !== 200 || !redeemData.success) {
            throw redeemData.error;
        }

        return redeemData;
    };

    @action
    public deletePayment = async (quote_id: string) => {
        this.error = false;
        this.error_msg = '';
        this.redeeming = true;

        try {
            await this.callRedeemEndpoint(quote_id);
            runInAction(() => {
                this.redeeming = false;
            });
            this.status(true).catch((e) =>
                console.log('Error fetching Lightning address status', e)
            );
        } catch (error) {
            const error_msg = error?.toString();
            runInAction(() => {
                this.redeeming = false;
                this.error = true;
                this.error_msg = error_msg;
            });
        }
    };

    // Normalize a mint URL for equality comparison: strip surrounding
    // whitespace and any trailing slash, and lower-case the scheme and
    // host, which are the only case-insensitive parts of a URL (RFC 3986).
    // The path is kept byte-exact: two mints on one host may differ only
    // by path case. Matched with a regex rather than the URL polyfill,
    // which does not case-fold hosts. Kept local so the security check
    // below does not depend on another store's private helper. The URL
    // comes from the server, so anything that is not a string normalizes
    // to '' and takes the normal "not approved" path instead of throwing.
    private normalizeMintUrl = (url?: unknown): string => {
        if (typeof url !== 'string' || !url) return '';
        return url
            .trim()
            .replace(/\/+$/, '')
            .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, (schemeAndHost) =>
                schemeAndHost.toLowerCase()
            );
    };

    // Automatic paths (socket events, redeem-all on startup) drop an
    // untrusted-mint payment silently, but a user tapping Redeem needs to
    // see why nothing happened.
    private rejectUntrustedMint = (localNotification?: boolean) => {
        if (localNotification) return;
        runInAction(() => {
            this.error = true;
            this.error_msg = localeString(
                'stores.LightningAddressStore.Cashu.mintMismatch'
            );
        });
    };

    public redeemCashu = (
        quote_id: string,
        mint_url: string,
        // not used: the notification shows what the mint issued
        _amount_msat: number,
        skipStatus?: boolean,
        localNotification?: boolean,
        skipMintCheck?: boolean
    ): Promise<boolean> => {
        const resultPromise = this.redeemCashuResult(
            quote_id,
            mint_url,
            skipStatus,
            localNotification,
            skipMintCheck
        );
        const promise: Promise<boolean> = resultPromise.then((result) => {
            this.redeemCashuResults.set(promise, result);
            return !result.rejected;
        });
        return promise;
    };

    private redeemCashuResult = (
        quote_id: string,
        mint_url: string,
        skipStatus?: boolean,
        localNotification?: boolean,
        skipMintCheck?: boolean
    ): Promise<CashuRedeemResult> => {
        // The socket event and Redeem All can name the same quote; the
        // second caller waits for the redeem in flight and gets its result
        const inFlight = this.redeemingQuotes.get(quote_id);
        if (inFlight) {
            const generation = this.generation;
            return inFlight.then((result) => {
                // the redeem in flight may be a socket event's, which shows
                // no alert, so show its mint rejection to this caller
                if (result.rejected && generation === this.generation) {
                    this.rejectUntrustedMint(localNotification);
                }
                return result;
            });
        }
        const redeem = this.redeemQuote(
            quote_id,
            mint_url,
            skipStatus,
            localNotification,
            skipMintCheck
        ).finally(() => {
            // after a reset the quote may belong to a newer redeem
            if (this.redeemingQuotes.get(quote_id) === redeem) {
                this.redeemingQuotes.delete(quote_id);
            }
        });
        this.redeemingQuotes.set(quote_id, redeem);
        return redeem;
    };

    @action
    private redeemQuote = async (
        quote_id: string,
        mint_url: string,
        skipStatus?: boolean,
        localNotification?: boolean,
        skipMintCheck?: boolean
    ): Promise<CashuRedeemResult> => {
        const generation = this.generation;
        this.error = false;
        this.error_msg = '';

        // Security: the ZEUS Pay socket is a hint channel, not a command
        // channel. A `paid` event (and the server-supplied open-payments
        // list) names the mint URL to redeem from, but the wallet must only
        // ever mint from a mint the user has approved: the mint this
        // lightning address was created with (settings.lightningAddress.
        // mintUrl, set in createCashu) or a mint the user approved in the
        // wallet (cashuStore.mintUrls: Add Mint, onboarding, Nostr restore;
        // mints CDK added on demand are kept out of it). These keep quotes
        // redeemable when the configured mint changes or is overwritten by
        // an unrelated lightningAddress settings write. Binding here, at
        // the single chokepoint every caller passes through, stops a
        // malicious or compromised backend from steering the wallet to an
        // arbitrary mint (fake-deposit injection, unapproved mint trust,
        // raw-HTTP fetch of an attacker URL). On a match, the locally
        // stored URL is forwarded downstream instead of the server-supplied
        // spelling, so the server cannot influence how the mint is keyed in
        // CDK either.
        const configuredMintUrl =
            this.settingsStore?.settings?.lightningAddress?.mintUrl;
        const trustedMintUrls: string[] = configuredMintUrl
            ? [configuredMintUrl, ...(this.cashuStore?.mintUrls || [])]
            : this.cashuStore?.mintUrls || [];
        const normalizedEventMintUrl = this.normalizeMintUrl(mint_url);
        const trustedMintUrl = normalizedEventMintUrl
            ? trustedMintUrls.find(
                  (url) => this.normalizeMintUrl(url) === normalizedEventMintUrl
              )
            : undefined;
        if (!trustedMintUrl) {
            console.warn(
                'LightningAddressStore.redeemCashu: refusing to redeem against a mint that is neither the configured lightning address mint nor a locally added mint'
            );
            // This call has not set `redeeming`, so leave it alone: a
            // forged event must not clear the flag of a redeem in progress.
            this.rejectUntrustedMint(localNotification);
            return { rejected: true, credited: false, creditedSats: 0 };
        }

        this.redeeming = true;

        const fireLocalNotification = (amtSat: number) => {
            const value = amtSat.toString();
            const value_commas = value.replace(
                /\B(?<!\.\d*)(?=(\d{3})+(?!\d))/g,
                ','
            );

            const title = localeString('zeuspay.paymentReceived.title');
            const body = localeString('zeuspay.paymentReceived.body', {
                value: value_commas,
                unit:
                    value_commas === '1' ? 'sat' : localeString('general.sats')
            });
            if (Platform.OS === 'android') {
                // @ts-ignore:next-line
                Notifications.postLocalNotification({
                    title,
                    body
                });
            }

            if (Platform.OS === 'ios') {
                // @ts-ignore:next-line
                Notifications.postLocalNotification({
                    title,
                    body,
                    sound: 'chime.aiff'
                });
            }
        };

        // Which step failed decides the message. Before the ZEUS Pay /redeem
        // call the payment is still claimable at the mint, so a connectivity
        // failure there is retryable rather than terminal.
        let step: 'claim' | 'redeem' | 'receive' = 'claim';
        // the amount the mint issued for this quote, set only when this
        // redeem minted it
        let notifyAmtSat: number | undefined;
        // actual sats newly credited to the wallet by this redeem (minted
        // proofs and/or a received server token)
        let creditedSats = 0;

        try {
            const response = await this.cashuStore.checkInvoicePaid(
                quote_id,
                trustedMintUrl,
                true, // lockedQuote
                skipMintCheck
            );
            if (generation !== this.generation) {
                return { rejected: false, credited: false, creditedSats: 0 };
            }

            if (
                response?.isPaid ||
                response?.updatedInvoice?.state === 'ISSUED'
            ) {
                // Record confirmed newly minted proofs immediately, before
                // calling the server or receiving a token: checkInvoicePaid
                // has already credited the wallet, so a later failure must
                // not drop those sats from the batch total.
                const mintedAmtSat =
                    response.isPaid && response.minted
                        ? positiveIntegerSats(response.amtSat)
                        : 0;
                creditedSats = mintedAmtSat;

                step = 'redeem';
                const redeemData = await this.callRedeemEndpoint(quote_id);
                if (generation !== this.generation) {
                    return {
                        rejected: false,
                        credited: creditedSats > 0,
                        creditedSats
                    };
                }

                // If server returns a token, receive it
                if (redeemData.token) {
                    step = 'receive';
                    console.log(
                        'Receiving token from server for quote:',
                        quote_id
                    );
                    // Security: CDK's receive adds whatever mint the
                    // token names, so bind the server's token to the
                    // approved mint too. Without this a compromised
                    // backend could reference an already issued quote
                    // at the approved mint and return a token from any
                    // mint. A token that fails to decode throws and is
                    // not received.
                    const decoded = await this.cashuStore.decodeTokenCDK(
                        redeemData.token
                    );
                    if (generation !== this.generation) {
                        return {
                            rejected: false,
                            credited: creditedSats > 0,
                            creditedSats
                        };
                    }
                    if (
                        this.normalizeMintUrl(decoded?.mint_url) !==
                        this.normalizeMintUrl(trustedMintUrl)
                    ) {
                        console.warn(
                            'LightningAddressStore.redeemCashu: refusing a redeem token from a mint other than the approved mint'
                        );
                        runInAction(() => {
                            this.redeeming = false;
                        });
                        this.rejectUntrustedMint(localNotification);
                        return {
                            rejected: true,
                            credited: creditedSats > 0,
                            creditedSats
                        };
                    }
                    creditedSats += positiveIntegerSats(
                        await this.cashuStore.receiveTokenCDK(redeemData.token)
                    );
                }

                // Announce only what this redeem minted, in the amount the
                // mint issued. The event's amount_msat comes from the
                // server, and a replayed event for a quote that was issued
                // earlier is paid but mints nothing.
                if (localNotification && mintedAmtSat > 0) {
                    notifyAmtSat = mintedAmtSat;
                }
            } else {
                const errorMsg = localeString(
                    'stores.LightningAddressStore.Cashu.quoteNotPaid'
                );
                runInAction(() => {
                    this.redeeming = false;
                    this.error = true;
                    this.error_msg = errorMsg;
                });
                return {
                    rejected: false,
                    credited: false,
                    creditedSats: 0,
                    errorMsg
                };
            }
        } catch (e: any) {
            let prefix: string;
            if (step === 'redeem') {
                prefix = localeString(
                    'stores.LightningAddressStore.Cashu.redeemErr'
                );
            } else if (step === 'claim' && e?.type === CDKErrorType.Network) {
                prefix = localeString(
                    'stores.LightningAddressStore.Cashu.mintUnreachable'
                );
            } else {
                prefix = localeString(
                    'stores.LightningAddressStore.Cashu.quotePaymentErr'
                );
            }
            const reason = cashuErrorForDisplay(e);
            const errorMsg = reason ? `${prefix}: ${reason}` : prefix;
            if (generation === this.generation) {
                runInAction(() => {
                    this.redeeming = false;
                    this.error = true;
                    this.error_msg = errorMsg;
                });
            }
            return {
                rejected: false,
                credited: creditedSats > 0,
                creditedSats,
                errorMsg
            };
        }

        if (generation !== this.generation) {
            return {
                rejected: false,
                credited: creditedSats > 0,
                creditedSats
            };
        }

        // The payment is redeemed at this point; nothing below may report it
        // as a redeem failure
        runInAction(() => {
            this.redeeming = false;
        });

        if (notifyAmtSat !== undefined) {
            try {
                fireLocalNotification(notifyAmtSat);
            } catch (e) {
                console.log('Error posting payment notification', e);
            }
        }

        if (!skipStatus) {
            this.status(true).catch((e) =>
                console.log('Error fetching Lightning address status', e)
            );
        }

        return {
            rejected: false,
            credited: creditedSats > 0,
            creditedSats
        };
    };

    @action
    public setDeviceToken = (token: string) => {
        this.currentDeviceToken = token;
        if (this.pendingPushUpdate) {
            this.pendingPushUpdate = false;
            this.updatePushCredentials().catch((e) =>
                console.log('Failed to update push credentials', e)
            );
        }
    };

    public updatePushCredentials = async () => {
        if (!this.currentDeviceToken) {
            // Device token hasn't arrived yet — defer until
            // setDeviceToken is called by the push notification callback
            this.pendingPushUpdate = true;
            return;
        }
        // only push update if the device token has changed
        if (
            !this.serviceDeviceToken ||
            this.currentDeviceToken !== this.serviceDeviceToken
        ) {
            await this.update({
                device_token: this.currentDeviceToken,
                device_platform: Platform.OS
            });
        }
    };

    public redeemAllOpenPaymentsCashu = (
        localNotification?: boolean
    ): Promise<void> => {
        if (this.redeemAllInFlight) {
            const generation = this.generation;
            return this.redeemAllInFlight.then((rejected) => {
                // an automatic startup batch stays silent on mint
                // rejections, so surface one to a manual caller that
                // joined it
                if (rejected && generation === this.generation) {
                    this.rejectUntrustedMint(localNotification);
                }
            });
        }
        // Clear `redeemAllInFlight` synchronously inside `finally` rather than
        // in an outer `.finally()` microtask so a `catchUp` resuming right as
        // the loop finishes cannot join an already-finished batch and miss
        // quotes it just refreshed into `this.paid`.
        let finished = false;
        let batch: Promise<boolean> | undefined;
        batch = this.runRedeemAllOpenPaymentsCashu(localNotification, () => {
            finished = true;
            // after a reset this slot may belong to a newer batch
            if (this.redeemAllInFlight === batch) {
                this.redeemAllInFlight = undefined;
            }
        });
        if (!finished) {
            this.redeemAllInFlight = batch;
        }
        return batch.then(() => undefined);
    };

    @action
    private runRedeemAllOpenPaymentsCashu = async (
        localNotification: boolean | undefined,
        onFinish: () => void
    ): Promise<boolean> => {
        const generation = this.generation;
        this.redeemingAll = true;
        this.clearRedeemAllTotalTimer();
        this.showRedeemAllTotal = false;
        this.redeemAllTotal = 0;
        this.redeemAllRedeemed = 0;
        this.redeemAllAmountMsat = 0;
        // Each redeemQuote call clears the error first, so a mint rejection or
        // an earlier quote error would be wiped by the next payment; surface
        // them once the loop is done.
        let rejected = false;
        let lastError: string | undefined;

        try {
            // Track attempted quotes and re-read `this.paid` after each item so
            // payments added mid-batch (e.g. by a reconnect `catchUp`) are
            // redeemed in this run instead of skipped when `catchUp` joins it.
            const attempted = new Set<any>();
            const remaining = () => {
                const seen = new Set<any>();
                const items: any[] = [];
                for (let i = (this.paid?.length || 0) - 1; i >= 0; i--) {
                    const item = this.paid[i];
                    const key = isOpenCashuPayment(item) ? item.quote_id : item;
                    if (attempted.has(key) || seen.has(key)) continue;
                    seen.add(key);
                    items.push(item);
                }
                return items;
            };

            let queue = remaining();
            while (queue.length > 0) {
                if (generation !== this.generation) break;
                const item = queue[0];
                const isLast = queue.length === 1;
                const key = isOpenCashuPayment(item) ? item.quote_id : item;
                attempted.add(key);
                const total = Math.max(
                    this.redeemAllTotal,
                    attempted.size + queue.length - 1
                );
                if (total !== this.redeemAllTotal) {
                    runInAction(() => {
                        this.redeemAllTotal = total;
                    });
                }

                // The list is server-supplied: one bad item must not stop the
                // remaining payments from being redeemed.
                try {
                    const redeemPromise = this.redeemCashu(
                        item.quote_id,
                        item.mint_url,
                        item.amount_msat,
                        true, // skipStatus
                        localNotification,
                        !isLast // skipMintCheck
                    );
                    const redeemed = await redeemPromise;
                    const result = this.redeemCashuResults.get(redeemPromise);
                    if (redeemed === false || result?.rejected) rejected = true;
                    if (result?.errorMsg) lastError = result.errorMsg;
                    // Count only payments that newly credited funds to the
                    // wallet, using the per-quote result so an unrelated
                    // concurrent operation cannot clobber it via `this.error`.
                    // A reset during the await moved on to another wallet.
                    if (result?.credited && generation === this.generation) {
                        runInAction(() => {
                            this.redeemAllRedeemed += 1;
                            this.redeemAllAmountMsat +=
                                result.creditedSats * 1000;
                        });
                    }
                } catch (e) {
                    console.log('Error redeeming open payment', e);
                }

                if (generation !== this.generation) break;
                queue = remaining();
            }
        } finally {
            // after a reset, the next wallet's state is not this run's to
            // report on or clear
            if (generation === this.generation) {
                if (lastError) {
                    runInAction(() => {
                        this.error = true;
                        this.error_msg = lastError;
                    });
                }
                if (rejected) this.rejectUntrustedMint(localNotification);
                runInAction(() => {
                    this.status(true).catch((e) =>
                        console.log(
                            'Error fetching Lightning address status',
                            e
                        )
                    );
                    this.redeemingAll = false;
                    if (this.redeemAllTotal > 1 && this.redeemAllRedeemed > 0) {
                        this.showRedeemAllTotal = true;
                        this.redeemAllTotalTimer = setTimeout(() => {
                            runInAction(() => {
                                this.showRedeemAllTotal = false;
                            });
                            this.redeemAllTotalTimer = undefined;
                        }, REDEEM_ALL_TOTAL_HOLD_MS);
                    }
                });
            }
            onFinish();
        }
        return rejected;
    };

    private clearRedeemAllTotalTimer = () => {
        if (this.redeemAllTotalTimer) clearTimeout(this.redeemAllTotalTimer);
        this.redeemAllTotalTimer = undefined;
    };

    private cashuSocketConnectHandler?: () => Promise<void>;

    private subscribeUpdatesCashu = async () => {
        const generation = this.generation;
        try {
            await this.getAuthData();
        } finally {
            if (generation === this.generation) this.socketPending = false;
        }
        if (generation !== this.generation) return;

        // If an earlier socket is still around (the server ended the
        // session), tear down its listeners before replacing it.
        // prepareToAutomaticallyAcceptCashu guards on socket.active and
        // socketPending; this is defensive for direct re-entry.
        if (this.socket) {
            if (this.cashuSocketConnectHandler) {
                this.socket.off('connect', this.cashuSocketConnectHandler);
            }
            this.socket.disconnect();
        }
        this.cashuSocketConnectHandler = undefined;

        const socket = io(LNURL_HOST, {
            path: LNURL_SOCKET_PATH,
            autoConnect: false
        });
        this.socket = socket;

        socket.on('paid', (data: any) => {
            if (generation !== this.generation) return;
            if (!isOpenCashuPayment(data)) return;
            const { quote_id, mint_url, amount_msat } = data;
            this.redeemCashu(
                quote_id,
                mint_url,
                amount_msat,
                false,
                true
            ).catch((e) =>
                console.log('Error redeeming Lightning address payment', e)
            );
        });

        let latestConnect = 0;
        const retryDelays = [2000, 5000, 10000];
        let retryTimer: ReturnType<typeof setTimeout> | undefined;

        const clearRetry = () => {
            if (retryTimer) {
                clearTimeout(retryTimer);
                retryTimer = undefined;
            }
        };

        const catchUp = async (connect: number) => {
            await this.status(true);
            if (generation !== this.generation) return;
            if (connect !== latestConnect) return;
            if (this.paid.length > 0) {
                await this.redeemAllOpenPaymentsCashu(true);
            }
        };

        const authenticate = async (
            connect: number,
            attempt: number
        ): Promise<void> => {
            if (generation !== this.generation) return;
            if (connect !== latestConnect) return;
            if (!socket.connected) return;

            try {
                const { verification, signature } = await this.getAuthData();

                if (generation !== this.generation) return;
                if (connect !== latestConnect) return;
                // The socket may have dropped during the fetch; do not buffer
                // a stale auth emit for the next connect.
                if (!socket.connected) return;

                socket.emit('auth', {
                    pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                    message: verification,
                    signature
                });
            } catch (e) {
                console.warn('ZEUS Pay: Cashu socket auth failed', e);
                if (generation !== this.generation) return;
                if (connect !== latestConnect) return;
                if (!socket.connected) return;

                const delay = retryDelays[attempt];
                if (delay === undefined) return;

                clearRetry();
                retryTimer = setTimeout(() => {
                    retryTimer = undefined;
                    void authenticate(connect, attempt + 1);
                }, delay);
                return;
            }

            // On a reconnect, catch up on payments that arrived while the
            // socket was down. Outside the auth try/catch so a transient
            // /status failure does not trigger the auth retry backoff.
            // Skip the first connect: at startup Wallet.tsx runs status()
            // right before prepareToAutomaticallyAcceptCashu(), which
            // already refreshes this.paid and runs redeemAllOpenPaymentsCashu(true).
            if (connect > 1) {
                catchUp(connect).catch((e) =>
                    console.log('Error redeeming payments', e)
                );
            }
        };

        const handler = async () => {
            if (generation !== this.generation) return;
            clearRetry();
            const connect = ++latestConnect;
            await authenticate(connect, 0);
        };

        socket.on('disconnect', clearRetry);
        this.cashuSocketConnectHandler = handler;
        socket.on('connect', handler);

        socket.connect();
    };

    public prepareToAutomaticallyAcceptCashu = () => {
        // socket.io's `active` stays true while the socket connects or
        // reconnects, so a socket that is still connecting counts as open.
        // It turns false when the server ends the session, which socket.io
        // does not recover from, and a new socket is opened then.
        if (this.socket?.active || this.socketPending) return;
        this.socketPending = true;
        this.redeemAllOpenPaymentsCashu(true).catch((e) =>
            console.log('Error redeeming payments', e)
        );
        this.subscribeUpdatesCashu().catch((e) =>
            console.log('Error subscribing to Lightning address updates', e)
        );
    };

    @action
    public reset = () => {
        this.loading = false;
        this.error = false;
        this.error_msg = '';
        this.paid = [];
        // the cached auth signature is tied to the previous node's
        // pubkey; reusing it after a node switch makes the server
        // reject calls with 'invalid signature'
        this.auth = undefined;
        this.authDate = undefined;
        this.generation += 1;
        this.socketPending = false;
        // a redeem still running belongs to the previous connection, so
        // the next one does not wait for it
        this.redeemingQuotes.clear();
        this.redeemAllInFlight = undefined;
        this.redeeming = false;
        this.redeemingAll = false;
        if (this.socket && this.cashuSocketConnectHandler) {
            this.socket.off('connect', this.cashuSocketConnectHandler);
        }
        this.cashuSocketConnectHandler = undefined;
        if (this.socket) this.socket.disconnect();
        this.socket = undefined;
        this.lightningAddress = '';
        this.lightningAddressHandle = '';
        this.lightningAddressDomain = '';
        this.lightningAddressType = '';
        this.zeusPlusExpiresAt = undefined;
        this.zeusPlusAnnualFeeSats = undefined;
        this.legacyAccount = false;
        this.perks = [];
        this.preferenceSaves = 0;
        this.unsavedPreferences = {};
        this.clearRedeemAllTotalTimer();
        this.showRedeemAllTotal = false;
        this.redeemAllTotal = 0;
        this.redeemAllRedeemed = 0;
        this.redeemAllAmountMsat = 0;
    };

    @action
    public deleteAddress = async () => {
        this.error = false;
        this.error_msg = '';
        this.loading = true;

        try {
            const { verification, signature } = await this.getAuthData();

            const deleteResponse = await ReactNativeBlobUtil.fetch(
                'POST',
                `${LNURL_HOST}/api/lnurl/delete`,
                { 'Content-Type': 'application/json' },
                JSON.stringify({
                    pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                    message: verification,
                    signature
                })
            );

            const deleteData = deleteResponse.json();
            if (deleteResponse.info().status !== 200) throw deleteData.error;

            // Clear local storage and reset store state
            await Storage.setItem(ADDRESS_ACTIVATED_STRING, false);
            await Storage.setItem(HASHES_STORAGE_STRING, '');
            this.reset();

            runInAction(() => {
                this.loading = false;
            });

            return true;
        } catch (error) {
            const error_msg = error?.toString();
            runInAction(() => {
                this.error = true;
                this.error_msg = error_msg || 'Failed to delete account';
                this.loading = false;
            });
            throw error;
        }
    };

    @action
    public createZeusPayPlusOrder = async () => {
        this.error = false;
        this.error_msg = '';
        this.loading = true;

        try {
            const { verification, signature } = await this.getAuthData();

            const orderResponse = await ReactNativeBlobUtil.fetch(
                'POST',
                `${LNURL_HOST}/api/plus/order`,
                { 'Content-Type': 'application/json' },
                JSON.stringify({
                    pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                    message: verification,
                    signature
                })
            );

            const orderData = orderResponse.json();
            if (orderResponse.info().status !== 200) throw orderData.error;

            runInAction(() => {
                this.loading = false;
            });

            return orderData;
        } catch (error) {
            const error_msg = error?.toString();
            runInAction(() => {
                this.error = true;
                this.error_msg = error_msg || 'Failed to create order';
                this.loading = false;
            });
            throw error;
        }
    };

    // The generation read at the start identifies the wallet a save belongs
    // to: after reset() its result is not applied to the next wallet.
    @action
    public beginPreferenceSave = (): number => {
        this.preferenceSaves++;
        return this.generation;
    };

    @action
    public endPreferenceSave = (generation: number) => {
        if (generation !== this.generation) return;
        this.preferenceSaves = Math.max(0, this.preferenceSaves - 1);
    };

    @action
    public setPreferenceUnsaved = (
        generation: number,
        key: string,
        unsaved: boolean,
        value?: any
    ) => {
        if (generation !== this.generation) return;
        const { [key]: _removed, ...rest } = this.unsavedPreferences;
        this.unsavedPreferences = unsaved ? { ...rest, [key]: value } : rest;
    };
}
