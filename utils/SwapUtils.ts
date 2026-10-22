import BigNumber from 'bignumber.js';
import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { saveDocuments } from '@react-native-documents/picker';
import { HARDENED_OFFSET } from '@scure/bip32';
import { validateMnemonic } from '@scure/bip39';
import ecc from '@bitcoinerlab/secp256k1';
import {
    address as bitcoinAddress,
    crypto,
    initEccLib,
    opcodes,
    payments,
    script as bitcoinScript
} from 'bitcoinjs-lib';

import { duringSystemDialog } from './BackgroundLockUtils';
import { BIP39_WORD_LIST } from './Bip39Utils';

import Bolt11Utils from './Bolt11Utils';

export const bigCeil = (big: BigNumber): BigNumber => {
    return big.integerValue(BigNumber.ROUND_CEIL);
};

/**
 * Verifies a reverse-swap invoice returned by the swap host before it is
 * paid. In a reverse swap ZEUS chooses the preimage and sends only its
 * hash to the host; the host must return a hold invoice whose payment
 * hash equals that hash, for the requested amount. A malicious or
 * compromised host (custom hosts are supported) could otherwise return an
 * invoice paying itself with an unrelated payment hash: the user pays it,
 * the on-chain lockup that ZEUS can claim is never bound to that payment,
 * and the lightning funds are lost. Returns { valid: false, reason } on
 * any mismatch so the caller can abort before paying.
 */
export const verifyReverseSwapInvoice = (
    invoice: string,
    expectedPaymentHash: string,
    expectedAmountSats: number
): { valid: boolean; reason?: string } => {
    let decoded;
    try {
        decoded = Bolt11Utils.decode(invoice);
    } catch (e) {
        return { valid: false, reason: 'undecodable' };
    }

    const paymentHash = (decoded.payment_hash || '').toLowerCase();
    if (!paymentHash) {
        return { valid: false, reason: 'missing-payment-hash' };
    }
    if (paymentHash !== expectedPaymentHash.toLowerCase()) {
        return { valid: false, reason: 'payment-hash-mismatch' };
    }

    const invoiceSats = new BigNumber(decoded.num_satoshis || 0);
    if (!invoiceSats.isEqualTo(expectedAmountSats)) {
        return { valid: false, reason: 'amount-mismatch' };
    }

    return { valid: true };
};

const SECP256K1_ORDER = new BigNumber(
    'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
    16
);
const TAPSCRIPT_LEAF_VERSION = 0xc0;

// Always returns a Buffer. In the app, the buffer polyfill's subarray
// returns a plain Uint8Array, which bitcoinjs script.compile does not
// treat as data: it compiles the key as OP_0 and every leaf check fails.
const toXOnly = (pubkey: Uint8Array): Buffer =>
    Buffer.from(pubkey.length === 32 ? pubkey : pubkey.subarray(1, 33));

/**
 * BIP 327 KeyAgg over 33-byte compressed public keys, in the order given
 * (no sorting). Returns the x-only aggregate key. Boltz aggregates
 * [serverKey, ourKey] in that order for the taproot internal key.
 */
export const aggregateMusigKeys = (pubkeys: Buffer[]): Buffer => {
    const keyList = crypto.taggedHash('KeyAgg list', Buffer.concat(pubkeys));
    const secondKey = pubkeys.find((pubkey) => !pubkey.equals(pubkeys[0]));

    let aggregate: Uint8Array | null = null;
    for (const pubkey of pubkeys) {
        const coefficient =
            secondKey && pubkey.equals(secondKey)
                ? new BigNumber(1)
                : new BigNumber(
                      crypto
                          .taggedHash(
                              'KeyAgg coefficient',
                              Buffer.concat([keyList, pubkey])
                          )
                          .toString('hex'),
                      16
                  ).mod(SECP256K1_ORDER);
        const tweak = Buffer.from(
            coefficient.toString(16).padStart(64, '0'),
            'hex'
        );
        const term = ecc.pointMultiply(pubkey, tweak, true);
        if (!term) throw new Error('KeyAgg: invalid public key');
        aggregate = aggregate ? ecc.pointAdd(aggregate, term, true) : term;
        if (!aggregate) throw new Error('KeyAgg: point at infinity');
    }
    return toXOnly(Buffer.from(aggregate!));
};

/**
 * The refund leaf of a Boltz swap in either direction: the refund key can
 * spend once the chain reaches timeoutBlockHeight.
 */
const buildRefundLeaf = (
    refundPubKey: Buffer,
    timeoutBlockHeight: number
): Buffer =>
    bitcoinScript.compile([
        toXOnly(refundPubKey),
        opcodes.OP_CHECKSIGVERIFY,
        bitcoinScript.number.encode(timeoutBlockHeight),
        opcodes.OP_CHECKLOCKTIMEVERIFY
    ]);

/**
 * The two tapscript leaves of a Boltz reverse swap, as boltz-client's
 * SwapTree.Check expects them. The claim leaf pays our key against the
 * preimage, the refund leaf pays the server's key after the timeout.
 */
export const buildReverseSwapLeaves = ({
    claimPubKey,
    refundPubKey,
    preimageHash,
    timeoutBlockHeight
}: {
    claimPubKey: Buffer;
    refundPubKey: Buffer;
    preimageHash: Buffer;
    timeoutBlockHeight: number;
}): { claimLeaf: Buffer; refundLeaf: Buffer } => ({
    claimLeaf: bitcoinScript.compile([
        opcodes.OP_SIZE,
        bitcoinScript.number.encode(32),
        opcodes.OP_EQUALVERIFY,
        opcodes.OP_HASH160,
        crypto.ripemd160(preimageHash),
        opcodes.OP_EQUALVERIFY,
        toXOnly(claimPubKey),
        opcodes.OP_CHECKSIG
    ]),
    refundLeaf: buildRefundLeaf(refundPubKey, timeoutBlockHeight)
});

/**
 * The two tapscript leaves of a Boltz submarine swap, as boltz-core's
 * swapTree builds them. The claim leaf pays the server's key against the
 * preimage of our invoice, the refund leaf pays our key after the timeout.
 */
export const buildSubmarineSwapLeaves = ({
    claimPubKey,
    refundPubKey,
    preimageHash,
    timeoutBlockHeight
}: {
    claimPubKey: Buffer;
    refundPubKey: Buffer;
    preimageHash: Buffer;
    timeoutBlockHeight: number;
}): { claimLeaf: Buffer; refundLeaf: Buffer } => ({
    claimLeaf: bitcoinScript.compile([
        opcodes.OP_HASH160,
        crypto.ripemd160(preimageHash),
        opcodes.OP_EQUALVERIFY,
        toXOnly(claimPubKey),
        opcodes.OP_CHECKSIG
    ]),
    refundLeaf: buildRefundLeaf(refundPubKey, timeoutBlockHeight)
});

/**
 * The taproot output key of a reverse swap lockup: the MuSig2 aggregate of
 * [serverKey, ourKey] tweaked with the two-leaf script tree.
 */
export const deriveReverseSwapOutputKey = ({
    ourPubKey,
    serverPubKey,
    claimLeaf,
    refundLeaf
}: {
    ourPubKey: Buffer;
    serverPubKey: Buffer;
    claimLeaf: Buffer;
    refundLeaf: Buffer;
}): Buffer => {
    initEccLib(ecc);
    const { pubkey } = payments.p2tr({
        internalPubkey: aggregateMusigKeys([serverPubKey, ourPubKey]),
        scriptTree: [
            { output: claimLeaf, version: TAPSCRIPT_LEAF_VERSION },
            { output: refundLeaf, version: TAPSCRIPT_LEAF_VERSION }
        ]
    });
    return Buffer.from(pubkey!);
};

// CLTV values below this threshold are block heights, not timestamps.
const LOCKTIME_THRESHOLD = 500000000;
// Leave time for a unilateral claim if the provider refuses to co-sign.
export const MIN_REVERSE_SWAP_CLAIM_BLOCKS = 6;
// Until its timeout, a submarine swap's coins only come back if the provider
// co-signs the refund. boltz-backend's sample config sets 1008 blocks (about
// a week); refuse to lock coins up for more than about 30 days.
export const MAX_SUBMARINE_SWAP_TIMEOUT_BLOCKS = 4320;

// A rescued reverse swap is claimed without asking only if the lockup is at
// least this share of the wallet's own payment for it. Real swap fees are
// well under this; a larger shortfall goes to the user to confirm.
export const RESCUED_SWAP_MIN_LOCKUP_PERCENT = 90;

// boltz-backend computes the submarine service fee as
// Math.ceil(percentage / 100 * amount) in floating point, which can land
// just above a whole number and charge one sat more than the exact fee
// calculateSendAmount gives (0.07% of 30,000 sats gives 22, not 21). The
// expected amount check allows for that one sat.
export const SUBMARINE_EXPECTED_AMOUNT_ROUNDING_SLACK = 1;

/**
 * The smallest lockup to claim without asking for a rescued reverse swap,
 * given the amount in sats this wallet paid for it. A rescued swap's
 * on-chain amount only comes from the host, so the floor comes from the
 * user's own payment instead. Proportional, so a small payment can't be
 * all but wiped out by a fixed allowance.
 */
export const rescuedLockupFloor = (paidSats: number): number =>
    bigCeil(
        new BigNumber(paidSats).times(RESCUED_SWAP_MIN_LOCKUP_PERCENT).div(100)
    ).toNumber();

const refundHeightFor = (
    refundLeaf: Buffer,
    serverPubKey: Buffer,
    timeoutBlockHeight?: number
): number | undefined => {
    // Rescued swaps omit the timeout field. Read the actual CLTV operand
    // from the committed script, rather than trusting optional metadata.
    const chunks = bitcoinScript.decompile(refundLeaf);
    if (
        !chunks ||
        chunks.length !== 4 ||
        !Buffer.isBuffer(chunks[0]) ||
        !chunks[0].equals(toXOnly(serverPubKey)) ||
        chunks[1] !== opcodes.OP_CHECKSIGVERIFY ||
        chunks[3] !== opcodes.OP_CHECKLOCKTIMEVERIFY
    )
        return undefined;

    let height: number;
    try {
        const operand = chunks[2];
        height = Buffer.isBuffer(operand)
            ? bitcoinScript.number.decode(operand, 5, true)
            : operand >= opcodes.OP_1 && operand <= opcodes.OP_16
            ? operand - opcodes.OP_1 + 1
            : 0;
    } catch {
        return undefined;
    }
    if (
        !Number.isSafeInteger(height) ||
        height <= 0 ||
        height >= LOCKTIME_THRESHOLD ||
        (timeoutBlockHeight != null && timeoutBlockHeight !== height)
    )
        return undefined;

    const expected = buildReverseSwapLeaves({
        claimPubKey: serverPubKey,
        refundPubKey: serverPubKey,
        preimageHash: Buffer.alloc(32),
        timeoutBlockHeight: height
    }).refundLeaf;
    return refundLeaf.equals(expected) ? height : undefined;
};

export type ReverseSwapResponseCheck =
    | { valid: true; outputScript: Buffer; timeoutBlockHeight: number }
    | {
          valid: false;
          reason:
              | 'missing-fields'
              | 'server-key-encoding'
              | 'leaf-version'
              | 'claim-leaf-mismatch'
              | 'refund-leaf-mismatch'
              | 'lockup-address-mismatch'
              | 'onchain-amount-invalid'
              | 'onchain-amount-low';
      };

/**
 * Verifies the provider's reverse swap details against what ZEUS chose:
 * the claim leaf must pay our key against our preimage hash, the refund
 * leaf must pay the server key, and the lockup address must be the
 * taproot output of exactly that tree. A given onchainAmount must be a
 * whole, positive number of sats. When minOnchainAmount is given, the
 * provider must also lock up at least that much (the amount the Swaps
 * screen showed the user they would receive, plus the claim fee that is
 * paid out of the lockup).
 *
 * Without this a provider can hand out a lockup address it controls, or
 * a tree we can't claim from, and still get the preimage when we claim.
 * Returns the lockup output script so the caller can match it on chain.
 */
export const verifyReverseSwapResponse = ({
    swapTree,
    lockupAddress,
    serverPubKey,
    timeoutBlockHeight,
    onchainAmount,
    ourPubKey,
    preimageHash,
    minOnchainAmount
}: {
    swapTree?: {
        claimLeaf?: { output?: string; version?: number };
        refundLeaf?: { output?: string; version?: number };
    };
    lockupAddress?: string;
    serverPubKey?: string;
    timeoutBlockHeight?: number;
    onchainAmount?: number;
    ourPubKey: Buffer;
    preimageHash: Buffer;
    minOnchainAmount?: number;
}): ReverseSwapResponseCheck => {
    const claimLeafHex = swapTree?.claimLeaf?.output;
    const refundLeafHex = swapTree?.refundLeaf?.output;
    if (!claimLeafHex || !refundLeafHex || !lockupAddress || !serverPubKey) {
        return { valid: false, reason: 'missing-fields' };
    }

    // the native claim assumes tapscript leaves when no version is given
    for (const leaf of [swapTree!.claimLeaf!, swapTree!.refundLeaf!]) {
        if (leaf.version != null && leaf.version !== TAPSCRIPT_LEAF_VERSION) {
            return { valid: false, reason: 'leaf-version' };
        }
    }

    let serverKey: Buffer;
    try {
        serverKey = Buffer.from(serverPubKey, 'hex');
        if (!ecc.isPoint(serverKey)) throw new Error('invalid server key');
    } catch (e) {
        return { valid: false, reason: 'missing-fields' };
    }
    // KeyAgg hashes the key bytes as given, while the native claim hashes
    // the compressed encoding. An uncompressed key would pass here against
    // a different output key than the one the claim signs for.
    if (
        serverKey.length !== 33 ||
        (serverKey[0] !== 0x02 && serverKey[0] !== 0x03)
    ) {
        return { valid: false, reason: 'server-key-encoding' };
    }

    const claimLeaf = Buffer.from(claimLeafHex, 'hex');
    const refundLeaf = Buffer.from(refundLeafHex, 'hex');
    const { claimLeaf: expectedClaimLeaf } = buildReverseSwapLeaves({
        claimPubKey: ourPubKey,
        refundPubKey: serverKey,
        preimageHash,
        timeoutBlockHeight: 0
    });
    if (!claimLeaf.equals(expectedClaimLeaf)) {
        return { valid: false, reason: 'claim-leaf-mismatch' };
    }
    const refundHeight = refundHeightFor(
        refundLeaf,
        serverKey,
        timeoutBlockHeight
    );
    if (refundHeight === undefined) {
        return { valid: false, reason: 'refund-leaf-mismatch' };
    }

    const outputKey = deriveReverseSwapOutputKey({
        ourPubKey,
        serverPubKey: serverKey,
        claimLeaf,
        refundLeaf
    });
    // compare the witness program, so this holds on every network
    let addressKey: Buffer | undefined;
    try {
        const decoded = bitcoinAddress.fromBech32(lockupAddress);
        if (decoded.version === 1) addressKey = Buffer.from(decoded.data);
    } catch (e) {
        addressKey = undefined;
    }
    if (!addressKey || !addressKey.equals(outputKey)) {
        return { valid: false, reason: 'lockup-address-mismatch' };
    }

    // The stored amount is the lockup floor at claim time, so it has to
    // survive the JSON round trip: 1e999 parses to Infinity and is saved
    // as null, and a numeric string or array would pass Number() here but
    // compare differently later. Rescued swaps store no amount.
    if (
        onchainAmount != null &&
        (!Number.isSafeInteger(onchainAmount) || onchainAmount <= 0)
    ) {
        return { valid: false, reason: 'onchain-amount-invalid' };
    }
    if (
        minOnchainAmount != null &&
        !(onchainAmount != null && onchainAmount >= minOnchainAmount)
    ) {
        return { valid: false, reason: 'onchain-amount-low' };
    }

    return {
        valid: true,
        outputScript: Buffer.concat([Buffer.from([0x51, 0x20]), outputKey]),
        timeoutBlockHeight: refundHeight
    };
};

export type SubmarineSwapResponseCheck =
    | { valid: true }
    | {
          valid: false;
          reason:
              | 'missing-fields'
              | 'server-key-encoding'
              | 'leaf-version'
              | 'timeout'
              | 'claim-leaf-mismatch'
              | 'refund-leaf-mismatch'
              | 'lockup-address-mismatch'
              | 'expected-amount-high';
      };

/**
 * Verifies the provider's submarine swap details against what ZEUS asked
 * for: the claim leaf must pay the server key against our invoice's payment
 * hash, the refund leaf must pay our key after the stated timeout, and the
 * address must be the taproot output of exactly that tree, spelled as the
 * standard address for bech32Prefix. The provider must not ask for more than
 * maxExpectedAmount (the amount the Swaps screen showed the user they would
 * send), plus SUBMARINE_EXPECTED_AMOUNT_ROUNDING_SLACK. The user funds this
 * address, so it has to be one the refund key can recover from.
 */
export const verifySubmarineSwapResponse = ({
    swapTree,
    address,
    serverPubKey,
    timeoutBlockHeight,
    expectedAmount,
    ourPubKey,
    preimageHash,
    maxExpectedAmount,
    bech32Prefix
}: {
    swapTree?: {
        claimLeaf?: { output?: string; version?: number };
        refundLeaf?: { output?: string; version?: number };
    };
    address?: string;
    serverPubKey?: string;
    timeoutBlockHeight?: number;
    expectedAmount?: number;
    ourPubKey: Buffer;
    preimageHash: Buffer;
    maxExpectedAmount: number;
    bech32Prefix: string;
}): SubmarineSwapResponseCheck => {
    const claimLeafHex = swapTree?.claimLeaf?.output;
    const refundLeafHex = swapTree?.refundLeaf?.output;
    if (
        typeof claimLeafHex !== 'string' ||
        typeof refundLeafHex !== 'string' ||
        typeof address !== 'string' ||
        typeof serverPubKey !== 'string' ||
        preimageHash.length !== 32
    ) {
        return { valid: false, reason: 'missing-fields' };
    }

    // the native refund assumes tapscript leaves when no version is given
    for (const leaf of [swapTree!.claimLeaf!, swapTree!.refundLeaf!]) {
        if (leaf.version != null && leaf.version !== TAPSCRIPT_LEAF_VERSION) {
            return { valid: false, reason: 'leaf-version' };
        }
    }

    // Compressed only, as for a reverse swap. The native refund decodes the
    // key and the leaves from these strings itself, so they are matched as
    // strings: Buffer.from stops at the first non-hex character, so a
    // malformed string could pass a byte comparison.
    if (
        !/^0[23][0-9a-f]{64}$/i.test(serverPubKey) ||
        !ecc.isPoint(Buffer.from(serverPubKey, 'hex'))
    ) {
        return { valid: false, reason: 'server-key-encoding' };
    }
    const serverKey = Buffer.from(serverPubKey, 'hex');

    if (
        !Number.isSafeInteger(timeoutBlockHeight) ||
        timeoutBlockHeight! <= 0 ||
        timeoutBlockHeight! >= LOCKTIME_THRESHOLD
    ) {
        return { valid: false, reason: 'timeout' };
    }

    const { claimLeaf, refundLeaf } = buildSubmarineSwapLeaves({
        claimPubKey: serverKey,
        refundPubKey: ourPubKey,
        preimageHash,
        timeoutBlockHeight: timeoutBlockHeight!
    });
    if (claimLeafHex.toLowerCase() !== claimLeaf.toString('hex')) {
        return { valid: false, reason: 'claim-leaf-mismatch' };
    }
    if (refundLeafHex.toLowerCase() !== refundLeaf.toString('hex')) {
        return { valid: false, reason: 'refund-leaf-mismatch' };
    }

    // Compare the whole string, not only the decoded witness program: bech32
    // allows almost any prefix, and the pay button passes this string to
    // handleAnything, which only treats the standard spelling as an on-chain
    // address.
    const outputKey = deriveReverseSwapOutputKey({
        ourPubKey,
        serverPubKey: serverKey,
        claimLeaf,
        refundLeaf
    });
    if (address !== bitcoinAddress.toBech32(outputKey, 1, bech32Prefix)) {
        return { valid: false, reason: 'lockup-address-mismatch' };
    }

    if (
        !Number.isSafeInteger(expectedAmount) ||
        expectedAmount! <= 0 ||
        !(
            expectedAmount! <=
            maxExpectedAmount + SUBMARINE_EXPECTED_AMOUNT_ROUNDING_SLACK
        )
    ) {
        return { valid: false, reason: 'expected-amount-high' };
    }

    return { valid: true };
};

export type LockupOutputStatus =
    | 'ok'
    | 'unconfirmed'
    | 'missing-output'
    | 'underfunded';

/**
 * Checks an Esplora /tx/:txid response for the swap's lockup output.
 * Checks the output the native claim will spend: boltz-client's FindVout
 * takes the first output whose script after the 2-byte version/length
 * prefix equals the witness program, whatever the witness version. That
 * output must be our exact taproot script and hold at least minAmount.
 * minAmount is skipped when the swap has no recorded amount (rescued
 * swaps).
 */
export const checkLockupOutput = (
    tx: {
        vout?: Array<{ scriptpubkey?: string; value?: number }>;
        status?: { confirmed?: boolean };
    },
    outputScript: Buffer,
    minAmount?: number
): LockupOutputStatus => {
    const scriptHex = outputScript.toString('hex');
    const programHex = scriptHex.slice(4);
    const claimed = (tx?.vout || []).find(
        (output) =>
            (output?.scriptpubkey || '').toLowerCase().slice(4) === programHex
    );
    if (!claimed || claimed.scriptpubkey!.toLowerCase() !== scriptHex) {
        return 'missing-output';
    }
    if (minAmount != null && (Number(claimed.value) || 0) < minAmount) {
        return 'underfunded';
    }
    if (!tx?.status?.confirmed) return 'unconfirmed';
    return 'ok';
};

/**
 * Derives a reverse swap's preimage from the rescue key's child private
 * key at that swap's key index.
 *
 * The preimage is never sent to or stored by the swap host (only
 * sha256(preimage), as the hold invoice's payment hash), so it exists
 * nowhere but this derivation. Deriving it deterministically from the
 * rescue key is what makes a reverse swap claimable after restoring that
 * key on another device.
 *
 * The creation path and the rescue path MUST derive it identically or the
 * rescued claim is unspendable and the host reclaims the lockup at
 * timeout, so both share this function rather than repeating the
 * expression.
 */
export const deriveSwapPreimage = (privateKey: Uint8Array): Buffer =>
    crypto.sha256(Buffer.from(privateKey));

export const bigFloor = (big: BigNumber): BigNumber => {
    return big.integerValue(BigNumber.ROUND_FLOOR);
};

/**
 * Builds the swap-update WebSocket URL for a swap host. The scheme
 * rewrites are anchored to `^`: a bare string replace rewrites the first
 * match anywhere in the string, so a host whose own name contains `http`
 * had it rewritten instead of the scheme, sending swap updates to a
 * different — and attacker-registrable — host. Custom swap hosts are
 * user-supplied (settings.swaps.customHost), so that input is reachable.
 * See LND.getURL for the same fix on the backend side.
 */
export const swapWebSocketUrl = (endpoint: string): string =>
    endpoint.replace(/^https/, 'wss').replace(/^http/, 'ws') + '/ws';

/**
 * Strips the trailing `/v2` from a swap host before it is handed to the
 * native swap functions, which use boltz-client: it adds `/v2` to every
 * request itself, so passing the stored host as is requested `/v2/v2/...`.
 * Anchored to the end so a `/v2` elsewhere in a custom host is kept.
 */
export const nativeSwapEndpoint = (endpoint: string): string =>
    endpoint.replace(/\/+$/, '').replace(/\/v2$/, '').replace(/\/+$/, '');

export type RefundFailureAction =
    | { type: 'retry-uncooperative' }
    | { type: 'wait-for-timeout'; blocksRemaining?: number }
    | { type: 'show-error' };

/**
 * Decides what to do after a submarine swap refund fails.
 *
 * boltz-client does not fall back to the script path when a cooperative
 * refund fails: if the host won't co-sign, ConstructTransaction returns
 * "all outputs invalid" (pkg/boltz/transaction.go, v2.9.0). The script
 * path only works once the chain tip reaches the swap's timeout block, so:
 * - cooperative, not co-signed, timeout reached: retry uncooperatively
 * - cooperative, not co-signed, timeout not reached or tip unknown: tell
 *   the user when an uncooperative refund becomes possible
 * - uncooperative, rejected as "non-final" (bitcoind's error for a
 *   transaction whose locktime is above the tip): same
 * Anything else (fee, address, broadcast errors) is shown as-is.
 */
export const refundFailureAction = ({
    cooperative,
    errorMessage,
    currentBlockHeight,
    timeoutBlockHeight
}: {
    cooperative: boolean;
    errorMessage?: string;
    currentBlockHeight: number;
    timeoutBlockHeight: number;
}): RefundFailureAction => {
    if (!(timeoutBlockHeight > 0)) return { type: 'show-error' };

    const tipKnown = currentBlockHeight > 0;
    const blocksRemaining = timeoutBlockHeight - currentBlockHeight;

    if (cooperative) {
        if (!/all outputs invalid/i.test(errorMessage || '')) {
            return { type: 'show-error' };
        }
        if (!tipKnown) return { type: 'wait-for-timeout' };
        return blocksRemaining > 0
            ? { type: 'wait-for-timeout', blocksRemaining }
            : { type: 'retry-uncooperative' };
    }

    if (!/non-final/i.test(errorMessage || '')) return { type: 'show-error' };
    return tipKnown && blocksRemaining > 0
        ? { type: 'wait-for-timeout', blocksRemaining }
        : { type: 'wait-for-timeout' };
};

/**
 * Returns the current chain tip from getBlockHeight, or 0 (unknown) if it
 * fails. There is deliberately no fallback to stored node info: it can be
 * hours old, and a stale tip would count down blocks already mined and
 * rule out a refund that is possible now.
 */
export const fetchBlockHeight = async (
    getBlockHeight: () => Promise<number | Number | undefined>
): Promise<number> => {
    try {
        return Number(await getBlockHeight()) || 0;
    } catch (e) {
        console.log('Could not refresh the block height:', e);
        return 0;
    }
};

/**
 * The network name the native swap builders take. Signet (mutinynet
 * included) and testnet4 share testnet3's address encoding; regtest has
 * its own.
 */
export const swapNetworkName = (nodeInfo?: {
    isRegTest?: boolean;
    isTestNet?: boolean;
    isSigNet?: boolean;
    isMutinynet?: boolean;
}): 'mainnet' | 'testnet' | 'regtest' => {
    if (nodeInfo?.isRegTest) return 'regtest';
    if (nodeInfo?.isTestNet || nodeInfo?.isSigNet || nodeInfo?.isMutinynet)
        return 'testnet';
    return 'mainnet';
};

// What bitcoind and esplora say when the transaction is already in the
// mempool or a block, so broadcasting it again is not a failure. Bitcoin
// Core 28 changed "already in block chain" to "outputs already in utxo set".
const ALREADY_BROADCAST =
    /txn-already-known|txn-already-in-mempool|already in block ?chain|already in utxo set|transaction already exists/i;

export const isAlreadyBroadcastError = (message?: string): boolean =>
    ALREADY_BROADCAST.test(message || '');

/**
 * The first rescue key index after every index the given swaps used.
 * Takes stored swaps (keyIndex on the swap) and /swap/restore entries
 * (keyIndex in claimDetails or refundDetails); an index sent as a string
 * of digits counts, as getRescuableSwaps accepts it, and entries without a
 * valid index are ignored. Returns 0 when none has one.
 *
 * Rescue keys are derived as non-hardened children, so the last index is
 * HARDENED_OFFSET - 1. That index is ignored too: the one after it cannot
 * be derived, and a counter set there would fail every new swap.
 */
export const keyIndexAfter = (swaps: any[]): number => {
    let next = 0;
    for (const swap of Array.isArray(swaps) ? swaps : []) {
        for (const raw of [
            swap?.keyIndex,
            swap?.claimDetails?.keyIndex,
            swap?.refundDetails?.keyIndex
        ]) {
            const index =
                typeof raw === 'string' && /^\d+$/.test(raw)
                    ? Number(raw)
                    : raw;
            if (
                Number.isSafeInteger(index) &&
                index >= 0 &&
                index < HARDENED_OFFSET - 1 &&
                index >= next
            ) {
                next = index + 1;
            }
        }
    }
    return next;
};

/**
 * The submarine swap an on-chain send paid, if the send was started from the
 * swap's pay button: a SwapDetails screen for a submarine swap sits below
 * VerifyOnChain in the route stack, and the send went to the swap's lockup
 * address. Returns the swap id, or undefined.
 */
export const submarineSwapPaidBySend = (
    routes: Array<{ name: string; params?: any }>
): string | undefined => {
    let verifyIndex = -1;
    routes.forEach((route, index) => {
        if (route.name === 'VerifyOnChain') verifyIndex = index;
    });
    if (verifyIndex === -1) return undefined;

    let swap: any;
    routes.slice(0, verifyIndex).forEach((route) => {
        if (route.name === 'SwapDetails') swap = route.params?.swapData;
    });
    if (swap?.type !== 'Submarine' || !swap?.id) return undefined;

    const swapAddress = swap.address || swap.lockupAddress;
    const destination = routes[verifyIndex].params?.destination;
    if (
        typeof swapAddress !== 'string' ||
        typeof destination !== 'string' ||
        swapAddress.toLowerCase() !== destination.toLowerCase()
    ) {
        return undefined;
    }
    return swap.id;
};

export const SWAPS_KEY = 'swaps';
export const REVERSE_SWAPS_KEY = 'reverse-swaps';
export const SWAPS_RESCUE_KEY = 'swaps-rescue-key';
export const SWAPS_LAST_USED_KEY = 'swaps-last-used-key';
// AsyncStorage flag: the stored rescue key was a wallet seed and has been
// removed, so the Swaps screen explains why it asks for a new one
export const RESCUE_KEY_REPLACED_KEY = 'swaps-rescue-key-replaced';

export const RESCUE_KEY_WORD_COUNT = 12;

export const RESCUE_KEY_FILENAME = 'rescue_key.json';

// Older builds' rescue-key download wrote the mnemonic as plaintext JSON to
// shared storage: the public Downloads dir on Android and the Files-app
// visible Documents dir on iOS. Those files outlive the app, so they must be
// purged wherever the rescue key itself is deleted. The paths must stay in
// sync with the legacy writer, which used RNFS.DownloadDirectoryPath (public
// /sdcard/Download) and RNFS.DocumentDirectoryPath. Best-effort only: under
// Android scoped storage the file can only be removed by the install that
// created it, and a failed unlink can never succeed on a later retry.
export const purgeLegacyRescueKeyFiles = async (): Promise<void> => {
    const dir =
        Platform.OS === 'android'
            ? RNFS.DownloadDirectoryPath
            : RNFS.DocumentDirectoryPath;
    const path = `${dir}/${RESCUE_KEY_FILENAME}`;
    try {
        if (await RNFS.exists(path)) {
            await RNFS.unlink(path);
            console.log('[SwapUtils] Legacy rescue key file deleted:', path);
        }
    } catch (e) {
        console.warn(
            `[SwapUtils] Error deleting legacy rescue key file ${path}:`,
            e
        );
    }
};

// Staging file for the rescue-key export, in app-private cache on both
// platforms. saveRescueKeyFile removes it before returning; the launch-time
// and wipe-path unlinks are belt-and-braces for saves interrupted by a
// crash and for files staged by earlier share-sheet builds of this flow.
export const rescueKeyStagingPath = `${RNFS.CachesDirectoryPath}/${RESCUE_KEY_FILENAME}`;

export const unlinkRescueKeyStagingFile = async (): Promise<void> => {
    try {
        if (await RNFS.exists(rescueKeyStagingPath)) {
            await RNFS.unlink(rescueKeyStagingPath);
        }
    } catch (e) {
        console.warn('[SwapUtils] Error deleting rescue key staging file:', e);
    }
};

// Exports the rescue key as plaintext JSON through the system save dialog,
// staged from app-private cache. Unlike a share sheet, saveDocuments copies
// the staged file into the user-chosen destination before resolving - there
// are no lazy readers, so the staging copy is always removed before this
// returns. The dialog is also the only Android path that can write to local
// device storage (the share sheet offers no save-to-device target). Rejects
// with code OPERATION_CANCELED when the user dismisses the dialog.
export const saveRescueKeyFile = async (mnemonic: string): Promise<void> => {
    try {
        await unlinkRescueKeyStagingFile();
        await RNFS.writeFile(
            rescueKeyStagingPath,
            JSON.stringify({ mnemonic }, null, 2),
            'utf8'
        );

        const [result] = await duringSystemDialog(() =>
            saveDocuments({
                sourceUris: [`file://${rescueKeyStagingPath}`],
                fileName: RESCUE_KEY_FILENAME,
                mimeType: 'application/json',
                copy: true
            })
        );
        if (result?.error) {
            throw new Error(result.error);
        }
    } finally {
        await unlinkRescueKeyStagingFile();
    }
};

// Swap rescue keys are 12-word BIP39 mnemonics; the checksum must be
// enforced before persisting, since refund keys derived from a corrupted
// seed cannot be reproduced from the user's real backup.
export const isValidRescueKey = (mnemonic: string): boolean => {
    const words = mnemonic?.trim().split(/\s+/) || [];
    if (words.length !== RESCUE_KEY_WORD_COUNT) return false;
    return validateMnemonic(words.join(' '), BIP39_WORD_LIST);
};

const normalizeMnemonic = (mnemonic: string): string =>
    mnemonic.trim().toLowerCase().split(/\s+/).join(' ');

// v13.0.0 to v13.1.3 stored an LDK Node wallet's own mnemonic as the swap
// rescue key. True when `mnemonic` is the mnemonic of one of `nodes`.
export const isWalletSeed = (
    mnemonic: string | false | null | undefined,
    nodes?: Array<{ ldkMnemonic?: string }>
): boolean => {
    if (!mnemonic || !Array.isArray(nodes)) return false;
    const key = normalizeMnemonic(mnemonic);
    return nodes.some(
        (node) =>
            typeof node?.ldkMnemonic === 'string' &&
            node.ldkMnemonic.trim() !== '' &&
            normalizeMnemonic(node.ldkMnemonic) === key
    );
};

// Locale key of the error for a mnemonic entered under "Restore rescue
// key", or null when it can be stored. A configured wallet's seed is
// refused: the retirement migration removed it as the rescue key together
// with its key index, so storing it again would bring back the xpub
// exposure and restart key derivation at index 0, reusing the keys and
// preimages of the swaps made with it.
export const rescueKeyRestoreError = (
    mnemonic: string,
    nodes?: Array<{ ldkMnemonic?: string }>
): string | null => {
    if (!isValidRescueKey(mnemonic))
        return 'views.Settings.SeedRecovery.invalidChecksum';
    if (isWalletSeed(mnemonic, nodes))
        return 'views.Swaps.rescueKey.walletSeed';
    return null;
};

export const calculateReceiveAmount = (
    sendAmount: BigNumber,
    serviceFee: number,
    minerFee: number,
    reverse: boolean
): BigNumber => {
    const receiveAmount = reverse
        ? sendAmount
              .minus(bigCeil(sendAmount.times(serviceFee).div(100)))
              .minus(minerFee)
        : sendAmount
              .minus(minerFee)
              .div(new BigNumber(1).plus(new BigNumber(serviceFee).div(100)));

    return BigNumber.maximum(bigFloor(receiveAmount), 0);
};

export const calculateServiceFeeOnSend = (
    sendAmount: BigNumber,
    serviceFee: number,
    minerFee: number,
    reverse: boolean
): BigNumber => {
    if (sendAmount.isNaN() || sendAmount.isLessThanOrEqualTo(0)) {
        return new BigNumber(0);
    }

    let feeNum: BigNumber;

    if (reverse) {
        feeNum = bigCeil(sendAmount.times(serviceFee).div(100));
    } else {
        const receiveAmt = calculateReceiveAmount(
            sendAmount,
            serviceFee,
            minerFee,
            reverse
        );

        if (sendAmount.isLessThanOrEqualTo(receiveAmt.plus(minerFee))) {
            // If send amount isn't enough to cover receive + miner
            feeNum = new BigNumber(0);
        } else {
            feeNum = sendAmount.minus(receiveAmt).minus(minerFee);
        }

        if (sendAmount.toNumber() < minerFee) {
            feeNum = new BigNumber(0);
        }
    }

    return bigCeil(BigNumber.maximum(feeNum, 0)); // Ensure fee is not negative
};

export const calculateSendAmount = (
    receiveAmount: BigNumber,
    serviceFee: number,
    minerFee: number,
    reverse: boolean
): BigNumber => {
    if (receiveAmount.isNaN() || receiveAmount.isLessThanOrEqualTo(0)) {
        return new BigNumber(0);
    }

    return reverse
        ? bigCeil(
              receiveAmount
                  .plus(minerFee)
                  .div(
                      new BigNumber(1).minus(new BigNumber(serviceFee).div(100))
                  )
          )
        : bigCeil(
              // ensure enough is sent
              receiveAmount
                  .plus(
                      bigCeil(
                          // service fee is on receiveAmount for submarine
                          receiveAmount.times(
                              new BigNumber(serviceFee).div(100)
                          )
                      )
                  )
                  .plus(minerFee)
          );
};

// The network fee the Swaps screen charges: the claim and lockup miner
// fees for a reverse swap, the miner fee for a submarine swap
export const swapNetworkFee = (info: any, reverse: boolean): number =>
    (reverse
        ? new BigNumber(info?.fees?.minerFees?.claim || 0).plus(
              info?.fees?.minerFees?.lockup || 0
          )
        : new BigNumber(info?.fees?.minerFees || 0)
    ).toNumber();

// The receive amount and service fee for a send amount under a quote. Used
// to refresh the Swaps screen when the provider's quote changes after the
// user entered an amount.
export const quoteSwapAmounts = (
    sendAmount: BigNumber,
    info: any,
    reverse: boolean
): { receiveAmount: BigNumber; serviceFee: BigNumber } => {
    const serviceFeePct = info?.fees?.percentage || 0;
    const networkFee = swapNetworkFee(info, reverse);
    return {
        receiveAmount: calculateReceiveAmount(
            sendAmount,
            serviceFeePct,
            networkFee,
            reverse
        ),
        serviceFee: calculateServiceFeeOnSend(
            sendAmount,
            serviceFeePct,
            networkFee,
            reverse
        )
    };
};

export const calculateLimit = (
    limit: number,
    serviceFeePct: number,
    minerFee: number,
    reverse: boolean
): number => {
    return !reverse
        ? calculateSendAmount(
              new BigNumber(limit),
              serviceFeePct,
              minerFee,
              reverse
          ).toNumber()
        : limit;
};

interface SwapPairInfo {
    fees?: { percentage?: number };
    limits?: { minimal?: number; maximal?: number };
}

/**
 * Whether a swap that delivers receiveSats (on-chain for a reverse swap,
 * the invoice amount for a submarine swap) falls inside the host's
 * limits, using the same fee math and limit check as the Swaps view.
 * Returns false without a quote, so callers can gate on it before the
 * rates arrive.
 */
export const isSwapAmountInRange = (
    info: SwapPairInfo | undefined,
    receiveSats: number | string | undefined,
    networkFee: number,
    reverse: boolean
): boolean => {
    const receive = new BigNumber(receiveSats || 0);
    if (!info?.limits || receive.isNaN() || receive.isLessThanOrEqualTo(0)) {
        return false;
    }
    const serviceFeePct = info.fees?.percentage || 0;
    const send = calculateSendAmount(
        receive,
        serviceFeePct,
        networkFee,
        reverse
    );
    const min = calculateLimit(
        info.limits.minimal || 0,
        serviceFeePct,
        networkFee,
        reverse
    );
    const max = calculateLimit(
        info.limits.maximal || 0,
        serviceFeePct,
        networkFee,
        reverse
    );
    return (
        send.isGreaterThanOrEqualTo(min) &&
        (max === 0 || send.isLessThanOrEqualTo(max))
    );
};
