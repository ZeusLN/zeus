import BigNumber from 'bignumber.js';
import * as bitcoin from 'bitcoinjs-lib';
import ecc from '../zeus_modules/noble_ecc';

bitcoin.initEccLib(ecc);

import { nodeInfoStore } from '../stores/Stores';

import Base64Utils from '../utils/Base64Utils';
import NostrUtils from '../utils/NostrUtils';
import { MAX_SATS, SATS_PER_BTC } from '../utils/BitcoinConstants';

import { walletrpc } from '../proto/lightning';

const btcNonBech = /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/;
const btcBech = /^(bc1|BC1|[13])[a-zA-HJ-NP-Z0-9]{25,87}$/;

/*
 BOLT 11
 https://github.com/lightning/bolts/blob/master/11-payment-encoding.md#human-readable-part
 lnbc - mainnet
 lntb - testnet
 lntbs - signet
 lnbcrt - regtest
*/
const lnInvoice =
    /^(lnbc|lntb|lntbs|lnbcrt|LNBC|LNTB|LNTBS|LNBCRT)[0-9][a-zA-Z0-9]+$/;
const lnPubKey = /^[a-f0-9]{66}$/;

/* BIP-21 */
const bip21Uri =
    /^(bitcoin|BITCOIN):([13a-zA-Z0-9]{25,90})?(\?((amount|AMOUNT)=([0-9]+(\.[0-9]+)?)|(label|LABEL|message|MESSAGE|lightning|LIGHTNING|lno|LNO|noffer|NOFFER)=([^&]*))((&((amount|AMOUNT)=([0-9]+(\.[0-9]+)?)|(label|LABEL|message|MESSAGE|lightning|LIGHTNING|lno|LNO|noffer|NOFFER)=([^&]*)))*))?/;

/* BOLT 12 */
const lnOffer = /^(lno|LNO)[0-9][a-zA-Z0-9]+$/;

/* CLINK noffer — Nostr Offer (https://github.com/shocknet/clink) */
const noffer = /^(?:noffer1[02-9ac-hj-np-z]{6,}|NOFFER1[02-9AC-HJ-NP-Z]{6,})$/;

/* testnet */
const btcNonBechTestnet = /^[mn2][a-km-zA-HJ-NP-Z1-9]{25,34}$/;
const btcBechTestnet = /^(bcrt1|BCRT1|[2])[a-zA-HJ-NP-Z0-9]{25,89}$/;
const btcBechPubkeyScriptHashTestnet =
    /^(tb1|TB1|[2])[a-zA-HJ-NP-Z0-9]{25,89}$/;

/* lndhub */
const lndHubAddress =
    /^(lndhub:\/\/)[\w-]+(:)\w+(@https?:\/\/[\w\-_.]+(:\d{1,5})?(\/[\w/-]*)?)?$/;

/* lnurl */
// Domains are case-insensitive and uppercase QR payloads are common
// (alphanumeric mode). handleAnything lowercases the domain before fetching,
// per LUD-16. A-Z is listed explicitly because the /i flag in unicode mode
// would also match U+212A (Kelvin sign), which lowercases to 'k'.
// No quoted local part and no bracketed address literal: both can contain
// '@', and callers split the address on '@'. Every accepted string has
// exactly one '@'.
const lightningAddress =
    /^[\p{L}\p{N}\p{S}\p{M}!#$%&'*+/=?^_`{|}~-]+(?:\.[\p{L}\p{N}\p{S}\p{M}!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/u;

const blueWalletAddress = /^bluewallet:setlndhuburl\?url=(\S+)/;

/* ZEUS ecash gift URL */
const ZEUS_ECASH_GIFT_URL = 'https://zeusln.com/e/';

/* xpub,ypub,zpub,vpub */
const xpubFormat = /^(xpub|ypub|zpub|vpub|tpub)(.*)/;

/* psbt */
const psbt = /^((cHN)|(psbt))[,:]?.*$/;

/* string wallet export */
const stringWalletExport =
    /^\[[0-9a-fA-F]+\/\d+[',h]\/\d+[',h]\/\d+[',h]\](xpub|ypub|zpub|vpub|tpub)[a-zA-Z0-9]+/;

/* descriptors */
const wpkhDescriptor =
    /^wpkh\(\[[a-zA-Z0-9]+\/[0-9]+h\/[0-9]+h\/[0-9]+h\](xpub|ypub|zpub|vpub|tpub)[a-zA-Z0-9]+\/<([0-9]+);([0-9]+)>\/[*]\)#([a-zA-Z0-9]+)$/;

const nestedWpkhDescriptor =
    /^sh\(wpkh\(\[[a-zA-Z0-9]+\/[0-9]+h\/[0-9]+h\/[0-9]+h\](xpub|ypub|zpub|vpub|tpub)[a-zA-Z0-9]+\/<([0-9]+);([0-9]+)>\/[*]\)\)#([a-zA-Z0-9]+)$/;

const snakeCase = /^[a-zA-Z]+(?:_[a-zA-Z]+)*$/;

const withdrawalRequest = /^lnr1qqg[a-z0-9]+$/;

export const CUSTODIAL_LNDHUBS = [
    'https://legend.lnbits.com/wallet',
    'https://infinity.lnbits.com/wallet',
    'https://ln.getalby.com'
];

// BIP21 amounts are plain decimals. BigNumber also reads 0x10, 1e3, +1
// and padded values, so the shape is checked first.
const bip21Amount = /^(\d+\.?\d*|\.\d+)$/;

const bitcoinQrParser = (input: string, prefix: string) => {
    let satAmount, lightning, offer, clinkNoffer, creq;
    // The query is everything after the first '?'. Splitting on the prefix
    // or on every '?' would drop params that follow a second one.
    // A # starts the fragment, which is not part of the query (RFC 3986)
    const btcAddressAndParams = input.slice(prefix.length).split('#')[0];
    const queryStart = btcAddressAndParams.indexOf('?');
    const btcAddress =
        queryStart === -1
            ? btcAddressAndParams
            : btcAddressAndParams.slice(0, queryStart);
    const params =
        queryStart === -1 ? '' : btcAddressAndParams.slice(queryStart + 1);

    // Parse keys the way a URL parser does (percent-decoded, any case) and
    // keep the first value for each key, so a key that is repeated or written
    // in another case or encoding (lightning=, LIGHTNING=, %6Cightning=)
    // picks the same value as a URL parser and stays compliant with BIP 321,
    // which allows repeated payment instruction params.
    const result: Record<string, string> = Object.create(null);
    const counts: Record<string, number> = Object.create(null);
    params &&
        params.split('&').forEach(function (part) {
            const separator = part.indexOf('=');
            const rawKey = separator === -1 ? part : part.slice(0, separator);
            let key = rawKey;
            try {
                key = decodeURIComponent(rawKey);
            } catch (e) {}
            key = key.toLowerCase();
            counts[key] = (counts[key] || 0) + 1;
            if (!(key in result)) {
                result[key] =
                    separator === -1
                        ? ''
                        : decodeURIComponent(part.slice(separator + 1));
            }
        });

    const value = btcAddress;
    // a repeated amount is ignored, so the user enters one
    if (counts.amount === 1 && result.amount) {
        let amount = result.amount;
        // BIP21 amounts must be plain decimals, but some wallets (including
        // old ZEUS versions) emit comma group separators (e.g. 1,234.56789).
        // Only de-group unambiguous thousands formatting; anything else
        // (e.g. a comma decimal separator like 1,5) is ignored rather than
        // risk misreading the amount. A comma decimal with three decimals
        // looks like grouping (0,001 would read as 1 BTC, 1,500 as 1,500
        // BTC), so the first group must not start with 0 and a '.'
        // fraction is required. Old ZEUS wrote a whole 1,500 BTC as 1,500,
        // which is ignored too since it can't be told apart from 1.5 BTC.
        if (/^[1-9]\d{0,2}(,\d{3})+\.\d+$/.test(amount)) {
            amount = amount.replace(/,/g, '');
        }
        const parsedAmount = new BigNumber(amount).multipliedBy(SATS_PER_BTC);
        // Ignore amounts that are not a plain decimal, not a whole number
        // of sats (more than 8 decimals) or above the 21,000,000 BTC supply
        if (
            bip21Amount.test(amount) &&
            parsedAmount.isInteger() &&
            parsedAmount.lte(MAX_SATS)
        ) {
            satAmount = parsedAmount.toFixed();
        }
    }

    if (result.lightning) {
        lightning = result.lightning;
    }

    if (result.lno) {
        offer = result.lno;
    }

    if (result.noffer) {
        clinkNoffer = result.noffer;
    }

    if (result.creq) {
        creq = result.creq;
    }

    const amountUnreadable =
        (counts.amount || 0) >= 1 && satAmount === undefined ? true : undefined;

    return [
        value,
        satAmount,
        lightning,
        offer,
        clinkNoffer,
        creq,
        amountUnreadable
    ] as const;
};

class AddressUtils {
    processBIP21Uri = (input: string) => {
        let value, satAmount, lightning, offer, clinkNoffer, creq;
        let amountUnreadable: boolean | undefined;

        // handle addresses prefixed with 'bitcoin:' and
        // payment requests prefixed with 'lightning:'

        // handle BTCPay invoices with amounts embedded
        // the scheme must start the input and is case-insensitive (RFC 3986).
        // ASCII tab/LF/CR are stripped anywhere in the input, matching WHATWG
        // URL parsers so a raw newline inside a key (e.g. light\nning=) does
        // not split differently. Leading whitespace is skipped, since some QR
        // scanners pass the raw scan without trimming it. A zeusln: deep link
        // can wrap a whole URI (zeusln:bitcoin:... or zeusln://bitcoin:...),
        // so that prefix, in any case, is skipped as well.
        const trimmed = input
            .replace(/[\t\n\r]/g, '')
            .trimStart()
            .replace(/^zeusln:(\/\/)?/i, '');
        const scheme = trimmed.slice(0, 'bitcoin:'.length);
        if (scheme.toLowerCase() === 'bitcoin:') {
            const [
                parsedValue,
                parsedSatAmount,
                parsedLightning,
                parsedOffer,
                parsedClinkNoffer,
                parsedCreq,
                parsedAmountUnreadable
            ] = bitcoinQrParser(trimmed, scheme);
            value = parsedValue;

            if (parsedSatAmount) {
                satAmount = parsedSatAmount;
            }

            if (parsedLightning) {
                lightning = parsedLightning;
            }

            if (parsedOffer) {
                offer = parsedOffer;
            }

            if (parsedClinkNoffer) {
                clinkNoffer = parsedClinkNoffer;
            }
            if (parsedCreq) {
                creq = parsedCreq;
            }

            if (parsedAmountUnreadable) {
                amountUnreadable = true;
            }
        } else if (/^lightning:/i.test(trimmed)) {
            // anchored like bitcoin:, so a second lightning: inside a
            // parameter (LIGHTNING:<invoice>?x=lightning:<invoice>) is not
            // taken as the destination
            value = trimmed.slice('lightning:'.length);
        } else if (input.includes('zeusln:')) {
            value = input.split('zeusln:')[1];
        } else {
            value = input;
        }

        return {
            value,
            satAmount,
            lightning,
            offer,
            clinkNoffer,
            creq,
            amountUnreadable
        };
    };

    // Returns the BOLT 12 offer from a bare lno1... or a Bitcoin URI
    // carrying an lno parameter, or undefined if there isn't a valid one
    extractBolt12Offer = (input: string): string | undefined => {
        if (!input) return undefined;
        const { offer } = this.processBIP21Uri(input);
        const candidate = offer || input;
        return this.isValidLightningOffer(candidate) ? candidate : undefined;
    };

    processLNDHubAddress = (input: string) => {
        if (!this.isValidLNDHubAddress(input)) {
            throw new Error('Could not process invalid LNDHub account address');
        }

        if (input.includes('lndhub://')) {
            input = input.replace('lndhub://', '');
            let value;
            let host;

            // An account without @host was created on BlueWallet's hosted
            // lndhub.io, which shut down in 2023. Return no host so the user
            // enters one, rather than sending the credentials to that domain.
            if (input.indexOf('@') !== -1) {
                const [namepass, serverURL] = input.split('@');
                value = namepass;
                host = serverURL;
            } else {
                value = input;
            }

            const [username, password] = value.split(':');
            return { username, password, host };
        } else {
            input = input.replace('bluewallet:setlndhuburl?url=', '');
            input = decodeURIComponent(input);
            return { host: input };
        }
    };

    isValidBitcoinAddress = (input: string, testnet: boolean) => {
        if (testnet) {
            return (
                btcNonBechTestnet.test(input) ||
                btcBechTestnet.test(input) ||
                btcBechPubkeyScriptHashTestnet.test(input)
            );
        }

        return btcNonBech.test(input) || btcBech.test(input);
    };

    // True when the connected node is on testnet, regtest or signet
    // (including Mutinynet). nodeInfo is a plain {} until the first
    // getNodeInfo resolves, so check the flags, not NodeInfo.isMainNet.
    isNodeOnTestNetwork = (nodeInfo: any = nodeInfoStore?.nodeInfo) =>
        !!(
            nodeInfo?.isTestNet ||
            nodeInfo?.isRegTest ||
            nodeInfo?.isSigNet ||
            nodeInfo?.isMutinynet ||
            nodeInfo?.isShrincsnet
        );

    // The bitcoinjs params for the connected node's network. Signet
    // (including Mutinynet) shares testnet's address prefixes and bech32
    // HRP, so bitcoinjs has no separate signet params; regtest has its own
    bitcoinNetworkForNode = (
        nodeInfo: any = nodeInfoStore?.nodeInfo
    ): bitcoin.Network =>
        nodeInfo?.isRegTest
            ? bitcoin.networks.regtest
            : this.isNodeOnTestNetwork(nodeInfo)
            ? bitcoin.networks.testnet
            : bitcoin.networks.bitcoin;

    // For destinations the connected node will pay to
    isValidBitcoinAddressForNode = (input: string) =>
        this.isValidBitcoinAddress(input, this.isNodeOnTestNetwork());

    // Stricter than isValidBitcoinAddressForNode: decodes the address
    // against the node's own network, so a tb1 address fails on regtest and
    // a bcrt1 address fails on signet, and checks the checksum
    isAddressForNodeNetwork = (
        input: string,
        nodeInfo: any = nodeInfoStore?.nodeInfo
    ) => {
        const expectedNetwork = this.bitcoinNetworkForNode(nodeInfo);
        // Check BIP 360 witness v2 (P2MR: bc1z / tb1z / bcrt1z) directly via
        // fromBech32 to validate HRP, 32-byte program, and bech32m checksum
        // without triggering bitcoinjs-lib's future-segwit console warning.
        try {
            const decoded = bitcoin.address.fromBech32(input);
            if (decoded.version === 2) {
                return (
                    decoded.prefix === expectedNetwork.bech32 &&
                    decoded.data.length === 32
                );
            }
        } catch {
            // Not bech32/bech32m; fall through to standard decoding.
        }
        try {
            bitcoin.address.toOutputScript(input, expectedNetwork);
            return true;
        } catch {
            return false;
        }
    };

    // For inputs not tied to the connected node's network, such as contacts
    isValidBitcoinAddressOnAnyNetwork = (input: string) =>
        this.isValidBitcoinAddress(input, false) ||
        this.isValidBitcoinAddress(input, true);

    isValidBIP21Uri = (input: string) => bip21Uri.test(input);

    isValidLightningPaymentRequest = (input: string) => lnInvoice.test(input);
    isValidLightningOffer = (input: string) => lnOffer.test(input);
    isValidNoffer = (input: string) => noffer.test(input);

    isValidLightningPubKey = (input: string) => lnPubKey.test(input);

    isValidLNDHubAddress = (input: string) =>
        lndHubAddress.test(input) || blueWalletAddress.test(input);

    isValidLightningAddress = (input: string) => lightningAddress.test(input);

    isValidWithdrawalRequest = (input: string) => withdrawalRequest.test(input);

    isValidNpub = (input: string) => NostrUtils.isValidNpub(input);

    isValidXpub = (input: string) => xpubFormat.test(input);

    isPsbt = (input: string) => psbt.test(input);

    isValidTxHex = (txHex: string) => {
        try {
            bitcoin.Transaction.fromHex(txHex);
            return true; // Parsing succeeded, so it's a valid transaction hex
        } catch (error) {
            return false; // Parsing failed, so it's not a valid transaction hex
        }
    };

    isKeystoreWalletExport = (walletExport: string) => {
        try {
            const parsed = JSON.parse(walletExport);
            if (parsed.keystore?.xpub && parsed.keystore?.ckcc_xfp) return true;
            return false;
        } catch (error) {
            return false;
        }
    };

    processKeystoreWalletExport = (input: string) => {
        try {
            const parsed = JSON.parse(input);
            const { keystore } = parsed;
            const { xpub, label, ckcc_xfp } = keystore;

            return {
                MasterFingerprint: Base64Utils.mfpIntToBytes(ckcc_xfp),
                ExtPubKey: xpub,
                Label: label
            };
        } catch (e: any) {
            // console.error('Error processing wallet export');
            return {
                MasterFingerprint: '',
                ExtPubKey: '',
                Label: ''
            };
        }
    };

    isJsonWalletExport = (walletExport: string) => {
        try {
            const parsed = JSON.parse(walletExport);
            if (parsed.MasterFingerprint && parsed.ExtPubKey) return true;
            return false;
        } catch (error) {
            return false;
        }
    };

    isStringWalletExport = (input: string) => stringWalletExport.test(input);

    processStringWalletExport = (input: string) => {
        try {
            const MasterFingerprint = input.split('[')[1].split('/')[0];
            const ExtPubKey = input.split(']')[1];

            return {
                MasterFingerprint,
                ExtPubKey
            };
        } catch (e: any) {
            // console.error('Error processing wallet export');
            return {
                MasterFingerprint: '',
                ExtPubKey: ''
            };
        }
    };

    isWpkhDescriptor = (input: string) => wpkhDescriptor.test(input);
    isNestedWpkhDescriptor = (input: string) =>
        nestedWpkhDescriptor.test(input);

    processWpkhDescriptor = (input: string) => {
        try {
            const MasterFingerprint = input.split('wpkh([')[1].split('/')[0];
            const ExtPubKey = input.split(']')[1].split('/')[0];
            const AddressType = walletrpc.AddressType.WITNESS_PUBKEY_HASH;

            return {
                MasterFingerprint,
                ExtPubKey,
                AddressType
            };
        } catch (e: any) {
            return {
                MasterFingerprint: '',
                ExtPubKey: ''
            };
        }
    };

    processNestedWpkhDescriptor = (input: string) => {
        try {
            const MasterFingerprint = input.split('sh(wpkh([')[1].split('/')[0];
            const ExtPubKey = input.split(']')[1].split('/')[0];
            const AddressType =
                walletrpc.AddressType.NESTED_WITNESS_PUBKEY_HASH;

            return {
                MasterFingerprint,
                ExtPubKey,
                AddressType
            };
        } catch (e: any) {
            return {
                MasterFingerprint: '',
                ExtPubKey: ''
            };
        }
    };

    snakeToHumanReadable = (input: string) => {
        let output = input;
        if (snakeCase.test(input)) {
            // remove capital demarcation with spaces, move all to lowercase
            output = output.split('_').join(' ').toLowerCase();
            // capitalize first letter
            output = output.charAt(0).toUpperCase() + output.slice(1);
        }
        return output;
    };

    scriptPubKeyToAddress = (scriptPubKeyHex: string) => {
        const network = this.bitcoinNetworkForNode();

        const scriptBuffer = Buffer.from(scriptPubKeyHex, 'hex');

        const decodedScript = bitcoin.script.decompile(scriptBuffer);

        // Handle P2WSH (Pay-to-Witness-Script-Hash)
        if (
            decodedScript && // Ensure the script is decoded
            decodedScript.length === 2 && // P2WSH scripts have exactly 2 elements
            decodedScript[0] === bitcoin.opcodes.OP_0 && // First element is OP_0
            Buffer.isBuffer(decodedScript[1]) && // Second element is push data (a Buffer)
            decodedScript[1].length === 32 // Push data length is exactly 32 bytes
        ) {
            try {
                const witnessProgram = decodedScript[1];
                const { address } = bitcoin.payments.p2wsh({
                    hash: witnessProgram,
                    network
                });
                return address;
            } catch (e) {
                console.log(
                    `error decoding P2WSH pkscript: ${scriptPubKeyHex}:`,
                    e
                );
                throw new Error('Invalid scriptPubKey format');
            }
        }

        // Handle P2PKH (Pay-to-PubKey-Hash)
        // TODO add address validation + tests
        if (
            decodedScript &&
            decodedScript[0] === bitcoin.opcodes.OP_DUP &&
            decodedScript[1] === bitcoin.opcodes.OP_HASH160 &&
            Buffer.isBuffer(decodedScript[2]) && // Ensure it's a valid public key hash (20 bytes)
            decodedScript[2].length === 20
        ) {
            console.log('attempting to decode P2PKH pkscript');
            try {
                const pubKeyHash = decodedScript[2];
                const { address } = bitcoin.payments.p2pkh({
                    hash: pubKeyHash,
                    network
                });
                console.log('P2PKH address', address);
                return address;
            } catch (e) {
                console.log(
                    `error decoding P2PKH pkscript: ${scriptPubKeyHex}:`,
                    e
                );
                throw new Error('Invalid scriptPubKey format');
            }
        }

        // Handle P2PK (Pay-to-PubKey)
        // TODO add address validation + tests
        if (decodedScript && decodedScript[1] === bitcoin.opcodes.OP_CHECKSIG) {
            console.log('attempting to decode P2PK pkscript');
            try {
                const pubkey: any = decodedScript[0];
                const { address } = bitcoin.payments.p2pk({
                    pubkey,
                    network
                });
                console.log('P2PK address', address);
                return address;
            } catch (e) {
                console.log(
                    `error decoding P2PK pkscript: ${scriptPubKeyHex}`,
                    e
                );
                throw new Error('Invalid scriptPubKey format');
            }
        }

        // Handle P2SH (Pay-to-Script-Hash)
        if (decodedScript && decodedScript[0] === bitcoin.opcodes.OP_HASH160) {
            try {
                const scriptHash: any = decodedScript[1];
                const { address } = bitcoin.payments.p2sh({
                    hash: scriptHash,
                    network
                });
                return address;
            } catch (e) {
                console.log(
                    `error decoding P2SH pkscript: ${scriptPubKeyHex}`,
                    e
                );
                throw new Error('Invalid scriptPubKey format');
            }
        }

        // Handle P2WPKH (Pay-to-Witness-PubKey-Hash) - SegWit
        if (
            decodedScript &&
            decodedScript[0] === bitcoin.opcodes.OP_0 && // First element is OP_0
            Buffer.isBuffer(decodedScript[1]) && // Second element is a buffer (push data)
            decodedScript[1].length === 20 // Push data is exactly 20 bytes
        ) {
            try {
                const pubKeyHash = decodedScript[1]; // Use the hash part, not the entire script
                const { address } = bitcoin.payments.p2wpkh({
                    hash: pubKeyHash,
                    network
                });
                return address;
            } catch (e) {
                console.log(
                    `error decoding P2WPKH pkscript: ${scriptPubKeyHex}`,
                    e
                );
                throw new Error('Invalid scriptPubKey format');
            }
        }

        // Handle P2TR (Pay-to-Taproot) - Taproot address
        if (decodedScript && decodedScript[0] === 0x51) {
            try {
                const taprootPubKey: any = decodedScript[1];
                const { address } = bitcoin.payments.p2tr({
                    pubkey: taprootPubKey,
                    network
                });
                return address;
            } catch (e) {
                console.log(
                    `error decoding P2TR pkscript: ${scriptPubKeyHex}`,
                    e
                );
                throw new Error('Invalid scriptPubKey format');
            }
        }

        // Handle P2MR (Pay-to-Merkle-Root, BIP 360) - witness v2 address
        if (decodedScript && decodedScript[0] === 0x52) {
            try {
                const merkleRoot = decodedScript[1];
                if (Buffer.isBuffer(merkleRoot) && merkleRoot.length === 32) {
                    return bitcoin.address.toBech32(
                        merkleRoot,
                        2,
                        network.bech32
                    );
                }
            } catch (e) {
                console.log(
                    `error decoding P2MR pkscript: ${scriptPubKeyHex}`,
                    e
                );
                throw new Error('Invalid scriptPubKey format');
            }
        }

        console.log('unknown address type for script pubkey', scriptPubKeyHex);
        throw new Error('Unknown scriptPubKey format');
    };

    isP2mrAddress = (address?: string | null): boolean => {
        if (!address || typeof address !== 'string') return false;
        const normalized = address.trim().toLowerCase();
        return (
            normalized.startsWith('bc1z') ||
            normalized.startsWith('tb1z') ||
            normalized.startsWith('bcrt1z')
        );
    };

    getAddressType = (address: string): string => {
        // Address type detection based on LND's and LDK Node's supported types
        if (address.startsWith('bc1q')) return 'P2WPKH (Segwit)';
        if (address.startsWith('bc1p')) return 'P2TR (Taproot)';
        if (address.startsWith('bc1z')) return 'P2MR (Post-Quantum)';
        if (address.startsWith('3')) return 'NP2WKH (Nested Segwit)';
        if (address.startsWith('1')) return 'P2PKH (Legacy)';
        if (address.startsWith('tb1q')) return 'P2WPKH (Testnet Segwit)';
        if (address.startsWith('tb1p')) return 'P2TR (Testnet Taproot)';
        if (address.startsWith('tb1z')) return 'P2MR (Testnet Post-Quantum)';
        if (address.startsWith('2')) return 'NP2WKH (Testnet Nested Segwit)';
        if (address.startsWith('m') || address.startsWith('n'))
            return 'P2PKH (Testnet Legacy)';
        if (address.startsWith('bcrt1q')) return 'P2WPKH (Regtest Segwit)';
        if (address.startsWith('bcrt1p')) return 'P2TR (Regtest Taproot)';
        if (address.startsWith('bcrt1z')) return 'P2MR (Regtest Post-Quantum)';
        return 'Unknown';
    };
}

const addressUtils = new AddressUtils();
export default addressUtils;
export { ZEUS_ECASH_GIFT_URL };
