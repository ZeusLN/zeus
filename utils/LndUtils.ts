export interface LndCreationDateRange {
    creationDateStart?: number;
    creationDateEnd?: number;
}

export interface LndInvoiceListParams extends LndCreationDateRange {
    limit?: number;
    reversed?: boolean;
    indexOffset?: number | string;
    offset?: number;
}

export interface LndPaymentListParams extends LndCreationDateRange {
    maxPayments?: number;
    reversed?: boolean;
    indexOffset?: number | string;
    offset?: number;
}

export const getLndCreationDateRange = (
    startDate?: Date,
    endDate?: Date
): LndCreationDateRange | undefined => {
    if (!startDate && !endDate) return undefined;

    const range: LndCreationDateRange = {};

    if (startDate) {
        range.creationDateStart = Math.floor(
            new Date(
                startDate.getFullYear(),
                startDate.getMonth(),
                startDate.getDate()
            ).getTime() / 1000
        );
    }

    if (endDate) {
        const nextDay = new Date(
            endDate.getFullYear(),
            endDate.getMonth(),
            endDate.getDate() + 1
        );
        range.creationDateEnd = Math.floor(nextDay.getTime() / 1000) - 1;
    }

    return range;
};

export const getLndInvoiceCreationDateRange = (
    endDate?: Date
): LndCreationDateRange | undefined =>
    getLndCreationDateRange(undefined, endDate);

// LND's lnrpc.NewAddress endpoint expects the AddressType enum by name.
// Address types reach the backend in three forms:
//
// 1. The numeric strings used by the address-type picker / settings ('0',
//    '1', '4') — LND REST's grpc-gateway silently treats these as the
//    default (WITNESS_PUBKEY_HASH = native segwit) unless converted.
// 2. The lnrpc enum names (already correct).
// 3. The walletrpc enum names returned by ListAccounts and forwarded by
//    OnChainAddresses → Receive: NESTED_WITNESS_PUBKEY_HASH and
//    HYBRID_NESTED_WITNESS_PUBKEY_HASH. lnrpc.NewAddress has no hybrid
//    variant; the resulting address is still a nested-segwit p2sh-p2wkh,
//    which is the visible part the receiver cares about.
const LNRPC_NEW_ADDRESS_TYPE_NAMES: { [key: string]: string } = {
    '0': 'WITNESS_PUBKEY_HASH',
    '1': 'NESTED_PUBKEY_HASH',
    '2': 'UNUSED_WITNESS_PUBKEY_HASH',
    '3': 'UNUSED_NESTED_PUBKEY_HASH',
    '4': 'TAPROOT_PUBKEY',
    '5': 'UNUSED_TAPROOT_PUBKEY',
    NESTED_WITNESS_PUBKEY_HASH: 'NESTED_PUBKEY_HASH',
    HYBRID_NESTED_WITNESS_PUBKEY_HASH: 'NESTED_PUBKEY_HASH'
};

export const toLnrpcAddressType = (
    value: string | number | undefined | null
): string | undefined => {
    if (value == null) return undefined;
    const key = String(value);
    return LNRPC_NEW_ADDRESS_TYPE_NAMES[key] ?? key;
};

// Numeric form of the lnrpc enum, for the embedded LND backend.
// protobufjs's NewAddressRequest encoder writes the `type` field via
// `writer.int32(...)`, which does numeric coercion — enum-name strings
// like 'NESTED_PUBKEY_HASH' become NaN and get serialized as 0
// (= WITNESS_PUBKEY_HASH). Always send a number.
const LNRPC_ADDRESS_TYPE_NUMS: { [key: string]: number } = {
    WITNESS_PUBKEY_HASH: 0,
    NESTED_PUBKEY_HASH: 1,
    UNUSED_WITNESS_PUBKEY_HASH: 2,
    UNUSED_NESTED_PUBKEY_HASH: 3,
    TAPROOT_PUBKEY: 4,
    UNUSED_TAPROOT_PUBKEY: 5
};

export const toLnrpcAddressTypeNum = (
    value: string | number | undefined | null
): number | undefined => {
    const name = toLnrpcAddressType(value);
    if (name == null) return undefined;
    if (LNRPC_ADDRESS_TYPE_NUMS[name] !== undefined)
        return LNRPC_ADDRESS_TYPE_NUMS[name];
    const num = Number(name);
    return Number.isInteger(num) ? num : undefined;
};

// walletrpc.AddressType helpers, for values that live in the walletrpc enum
// space: ListAccounts / ListAddresses responses and NextAddr requests.
// walletrpc numbering differs from lnrpc numbering (WITNESS_PUBKEY_HASH is 1
// in walletrpc but 0 in lnrpc), and REST/LNC decode enums to their names
// while the embedded proto decode yields raw numbers, so account address
// types must be normalized through here, never fed to the lnrpc helpers
// above directly.
const WALLETRPC_ADDRESS_TYPE_NAMES: { [key: string]: string } = {
    '1': 'WITNESS_PUBKEY_HASH',
    '2': 'NESTED_WITNESS_PUBKEY_HASH',
    '3': 'HYBRID_NESTED_WITNESS_PUBKEY_HASH',
    '4': 'TAPROOT_PUBKEY',
    WITNESS_PUBKEY_HASH: 'WITNESS_PUBKEY_HASH',
    NESTED_WITNESS_PUBKEY_HASH: 'NESTED_WITNESS_PUBKEY_HASH',
    HYBRID_NESTED_WITNESS_PUBKEY_HASH: 'HYBRID_NESTED_WITNESS_PUBKEY_HASH',
    TAPROOT_PUBKEY: 'TAPROOT_PUBKEY',
    // lnrpc's name for nested segwit, accepted for convenience
    NESTED_PUBKEY_HASH: 'NESTED_WITNESS_PUBKEY_HASH'
};

export const toWalletrpcAddressTypeName = (
    value: string | number | undefined | null
): string | undefined => {
    if (value == null) return undefined;
    return WALLETRPC_ADDRESS_TYPE_NAMES[String(value)];
};

const WALLETRPC_ADDRESS_TYPE_NUMS: { [key: string]: number } = {
    WITNESS_PUBKEY_HASH: 1,
    NESTED_WITNESS_PUBKEY_HASH: 2,
    HYBRID_NESTED_WITNESS_PUBKEY_HASH: 3,
    TAPROOT_PUBKEY: 4
};

export const toWalletrpcAddressTypeNum = (
    value: string | number | undefined | null
): number | undefined => {
    const name = toWalletrpcAddressTypeName(value);
    if (name == null) return undefined;
    return WALLETRPC_ADDRESS_TYPE_NUMS[name];
};

// lnd refuses an invoice whose memo is longer than this, even when the
// invoice carries a description_hash instead of the memo
export const LND_MAX_MEMO_BYTES = 1024;

/**
 * The memo to send to lnd. With a description_hash the invoice carries only
 * the hash, so the memo is local display text: a long description (an LNURL
 * metadata or a zap request) is cut to LND_MAX_MEMO_BYTES on a character
 * boundary rather than failing the invoice. Without a hash the memo goes in
 * the invoice and is sent unchanged.
 */
export const lndInvoiceMemo = (
    memo: string | undefined,
    descriptionHash: string | undefined
): string | undefined => {
    if (!descriptionHash || typeof memo !== 'string') return memo;
    if (Buffer.byteLength(memo, 'utf8') <= LND_MAX_MEMO_BYTES) return memo;
    let cut = '';
    let bytes = 0;
    for (const char of memo) {
        const size = Buffer.byteLength(char, 'utf8');
        if (bytes + size > LND_MAX_MEMO_BYTES) break;
        cut += char;
        bytes += size;
    }
    return cut;
};
