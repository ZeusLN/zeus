// Lightweight copies of the lnrpc / walletrpc protobuf enums used outside
// lndmobile/. Importing them here avoids pulling the 8.2 MB generated
// proto/lightning.js bundle into app boot for stores, models, and utils.
//
// utils/LnrpcEnums.test.ts asserts exact forward and reverse parity against
// proto/lightning.js so `yarn gen-proto` changes never silently drift.

export enum WalletAddressType {
    UNKNOWN = 0,
    WITNESS_PUBKEY_HASH = 1,
    NESTED_WITNESS_PUBKEY_HASH = 2,
    HYBRID_NESTED_WITNESS_PUBKEY_HASH = 3,
    TAPROOT_PUBKEY = 4
}

export enum PaymentStatus {
    UNKNOWN = 0,
    IN_FLIGHT = 1,
    SUCCEEDED = 2,
    FAILED = 3,
    INITIATED = 4
}

export enum HTLCStatus {
    IN_FLIGHT = 0,
    SUCCEEDED = 1,
    FAILED = 2
}

export enum PaymentFailureReason {
    FAILURE_REASON_NONE = 0,
    FAILURE_REASON_TIMEOUT = 1,
    FAILURE_REASON_NO_ROUTE = 2,
    FAILURE_REASON_ERROR = 3,
    FAILURE_REASON_INCORRECT_PAYMENT_DETAILS = 4,
    FAILURE_REASON_INSUFFICIENT_BALANCE = 5,
    FAILURE_REASON_CANCELED = 6
}

export enum FailureCode {
    RESERVED = 0,
    INCORRECT_OR_UNKNOWN_PAYMENT_DETAILS = 1,
    INCORRECT_PAYMENT_AMOUNT = 2,
    FINAL_INCORRECT_CLTV_EXPIRY = 3,
    FINAL_INCORRECT_HTLC_AMOUNT = 4,
    FINAL_EXPIRY_TOO_SOON = 5,
    INVALID_REALM = 6,
    EXPIRY_TOO_SOON = 7,
    INVALID_ONION_VERSION = 8,
    INVALID_ONION_HMAC = 9,
    INVALID_ONION_KEY = 10,
    AMOUNT_BELOW_MINIMUM = 11,
    FEE_INSUFFICIENT = 12,
    INCORRECT_CLTV_EXPIRY = 13,
    CHANNEL_DISABLED = 14,
    TEMPORARY_CHANNEL_FAILURE = 15,
    REQUIRED_NODE_FEATURE_MISSING = 16,
    REQUIRED_CHANNEL_FEATURE_MISSING = 17,
    UNKNOWN_NEXT_PEER = 18,
    TEMPORARY_NODE_FAILURE = 19,
    PERMANENT_NODE_FAILURE = 20,
    PERMANENT_CHANNEL_FAILURE = 21,
    EXPIRY_TOO_FAR = 22,
    MPP_TIMEOUT = 23,
    INVALID_ONION_PAYLOAD = 24,
    INVALID_ONION_BLINDING = 25,
    INTERNAL_FAILURE = 997,
    UNKNOWN_FAILURE = 998,
    UNREADABLE_FAILURE = 999
}

export enum Initiator {
    INITIATOR_UNKNOWN = 0,
    INITIATOR_LOCAL = 1,
    INITIATOR_REMOTE = 2,
    INITIATOR_BOTH = 3
}

export enum CommitmentType {
    UNKNOWN_COMMITMENT_TYPE = 0,
    LEGACY = 1,
    STATIC_REMOTE_KEY = 2,
    ANCHORS = 3,
    SCRIPT_ENFORCED_LEASE = 4,
    SIMPLE_TAPROOT = 5,
    SIMPLE_TAPROOT_OVERLAY = 6,
    // Declare SIMPLE_TAPROOT_FINAL before TAPROOT so reverse lookup
    // CommitmentType[7] resolves to 'TAPROOT', matching proto/lightning.js.
    SIMPLE_TAPROOT_FINAL = 7,
    TAPROOT = 7
}

export enum ClosureType {
    COOPERATIVE_CLOSE = 0,
    LOCAL_FORCE_CLOSE = 1,
    REMOTE_FORCE_CLOSE = 2,
    BREACH_CLOSE = 3,
    FUNDING_CANCELED = 4,
    ABANDONED = 5
}

export enum WalletState {
    NON_EXISTING = 0,
    LOCKED = 1,
    UNLOCKED = 2,
    RPC_ACTIVE = 3,
    SERVER_ACTIVE = 4,
    WAITING_TO_START = 255
}
