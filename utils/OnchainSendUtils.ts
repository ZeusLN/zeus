import { randomBytes } from 'react-native-randombytes';
import {
    hasJsonRpcCode,
    httpStatusOf,
    isNodeResponse,
    isRequestNotSent,
    isWalletReply
} from './PaymentLookupUtils';
import {
    isRequestTimeout,
    LookupOptions,
    lookUpWithRetries
} from './RequestTimeoutUtils';

// An on-chain send whose request failed may still have been broadcast:
// lnd keeps executing SendCoins after the client stops waiting (LNC's 60s
// request timer, the 30s REST timeout) or loses the connection. Each LND
// send therefore carries a unique label, so after such a failure the
// wallet's transactions can show whether it went out before anyone is
// offered a retry.

export const SEND_LABEL_PREFIX = 'ZEUS send ';

export const makeSendLabel = (): string =>
    `${SEND_LABEL_PREFIX}${randomBytes(8).toString('hex')}`;

// gRPC codes for a failed connection or stream rather than lnd's answer,
// by name (the LNC Go client's text) and by number (LND's REST gateway
// puts them in its own error bodies when it can't reach lnd: 503 with 14,
// 504 with 4). A broken stream can read as Internal, e.g. "unexpected
// EOF". lnd refuses a send with Unknown (2) or a validation code.
const TRANSPORT_GRPC_CODES: Array<string | number> = [
    'Canceled',
    'DeadlineExceeded',
    'Internal',
    'Unavailable',
    1,
    4,
    13,
    14
];

// The LNC client refuses these before anything goes out
const LNC_NOT_SENT =
    /^(RPC connection not ready|error getting client|rpc with name .* not found|param \w+ required)/;

// Native HTTP errors that only happen before the request is written: a
// refused connection, an unresolved host, or a failed TLS handshake.
// Android passes OkHttp's exception message, iOS the NSURLSession error's
// localizedDescription, and the Tor path the nitro-tor error (reqwest and
// hyper underneath). iOS gives the English text on every device only
// while ios/zeus/Info.plist declares no localization but English: with
// CFBundleLocalizations or CFBundleAllowMixedLocalizations, a German
// device gets German text and the iOS patterns stop matching. A
// connection lost after the request is written ("unexpected end of
// stream", "The network connection was lost.", "connection closed before
// message completed") may still have delivered it, and so may a timeout:
// Android reports connect and read timeouts alike as "The request timed
// out." iOS's "The Internet connection appears to be offline." is
// left out: it was not captured on a device, and nothing shows that iOS
// raises it only before the request is written.
const NOT_DELIVERED = [
    // Android
    /^Failed to connect to /,
    /^Unable to resolve host /,
    /Trust anchor for certification path not found/,
    /^Hostname .+ not verified/,
    /^Handshake failed/,
    /^Chain validation failed/,
    // iOS
    /^Could not connect to the server\./,
    /^A server with the specified hostname could not be found\./,
    /^A TLS error caused the secure connection to fail\./,
    // older iOS
    /^An SSL error has occurred/,
    /^The certificate for this server is invalid/,
    // Tor: nitro-tor 0.6.x refused before sending (1.x's TorError codes
    // are checked first, see TOR_NOT_SENT_CODES), and hyper reports a
    // failed connect (through the SOCKS proxy, or its TLS) as "error trying
    // to connect", e.g. "HTTP request failed: error sending request for url
    // (...): error trying to connect: socks connect error: Host unreachable"
    /^Tor service not running/,
    /^Tor library not initialized/,
    /error trying to connect/
];

const notDelivered = (error: any): boolean => {
    const message = String(error?.message ?? error ?? '');
    return NOT_DELIVERED.some((pattern) => pattern.test(message));
};

// nitro-tor 1.x rejects a request over Tor with a TorError whose code says
// how far it got. With no daemon running (NOT_RUNNING) or a request it
// refuses (INVALID_REQUEST), nothing is sent. A timeout (HTTP_TIMEOUT) or
// the daemon stopping mid-request (TOR_STOPPED) can come after the request
// went out. HTTP_TRANSPORT_ERROR covers both a failed connect and a
// dropped connection, so its text decides.
const TOR_NOT_SENT_CODES = ['NOT_RUNNING', 'INVALID_REQUEST'];
const TOR_MAYBE_SENT_CODES = ['HTTP_TIMEOUT', 'TOR_STOPPED'];

// Whether a failed send or publish may still have reached the node, so the
// outcome is unknown and a retry could pay twice. Only an answer from the
// node itself, a refusal, or a failure before the request went out rules
// that out.
export const mayHaveBeenSent = (
    error: any,
    implementation?: string
): boolean => {
    // tagged before anything went out, even if the text says it timed out
    // (e.g. Tor failing to start)
    if (isRequestNotSent(error)) return false;
    // before the text, which can mention a timeout ("timeoutMs must be a
    // positive integer")
    if (error?.name === 'TorError') {
        if (TOR_NOT_SENT_CODES.includes(error.code)) return false;
        if (TOR_MAYBE_SENT_CODES.includes(error.code)) return true;
    }
    if (isRequestTimeout(error)) return true;
    if (notDelivered(error)) return false;

    switch (implementation) {
        // in-process: every rejection is the node's answer
        case 'embedded-lnd':
        case 'ldk-node':
            return false;
        // the Go client passes lnd's errors and its own as
        // "rpc error: code = <Code> desc = ..."
        case 'lightning-node-connect': {
            const message = String(error?.message ?? error ?? '');
            const code = /^rpc error: code = (\w+)/.exec(message)?.[1];
            if (code) return TRANSPORT_GRPC_CODES.includes(code);
            return !LNC_NOT_SENT.test(message);
        }
        // REST backends. lnd's own errors always carry a gRPC code, and
        // clnrest answers its own with a 500 and a JSON-RPC code. A 3xx or
        // 4xx is a refusal, from the node or a proxy. Any other 5xx (a
        // proxy's 502/503/504, Cloudflare's 520) or no response at all may
        // have come after the node acted.
        case 'lnsocket':
            return !hasJsonRpcCode(error);
        default: {
            const cln = implementation === 'cln-rest';
            // gRPC codes are lnd's; a Core Lightning body's code is a
            // JSON-RPC code even where it falls in the gRPC range
            if (!cln && isNodeResponse(error)) {
                return TRANSPORT_GRPC_CODES.includes((error as any).grpcCode);
            }
            const status = httpStatusOf(error);
            if (status === undefined) return true;
            if (status < 500) return false;
            return !(cln && status === 500 && hasJsonRpcCode(error));
        }
    }
};

// Whether a rejected send's text is the node's (or wallet's) own answer,
// so it can explain a failed payment record that gives no reason. It looks
// at the evidence on the error before the text: a node's answer can
// mention a timeout without being one (Core Lightning's xpay gives up with
// "Timed out after N attempts" when retry_for runs out). Without such
// evidence it falls back to !mayHaveBeenSent, which stays conservative
// about timeouts for the callers that decide whether to retry.
export const isNodeAnswer = (error: any, implementation?: string): boolean => {
    if (isWalletReply(error)) return true;
    if (isRequestNotSent(error)) return false;
    // nitro-tor's own failure: doTorRequest throws the node's (or a
    // proxy's) HTTP answer as a plain Error
    if (error?.name === 'TorError') return false;
    if (implementation === 'cln-rest') {
        // clnrest answers a command's own error with a 500 and a JSON-RPC
        // code; a proxy's 5xx has no code
        if (httpStatusOf(error) === 500 && hasJsonRpcCode(error)) return true;
    } else if (implementation === 'lnsocket') {
        if (hasJsonRpcCode(error)) return true;
    } else if (implementation === 'lightning-node-connect') {
        const message = String(error?.message ?? error ?? '');
        const code = /^rpc error: code = (\w+)/.exec(message)?.[1];
        if (code) return !TRANSPORT_GRPC_CODES.includes(code);
    } else if (isNodeResponse(error)) {
        // lnd's own gRPC codes, or a wallet's NIP-47 answer (no code)
        return !TRANSPORT_GRPC_CODES.includes((error as any).grpcCode);
    }
    return !mayHaveBeenSent(error, implementation);
};

// Looks for a sent transaction in the wallet's transactions. Resolves the
// txid, or undefined if the send was not found.
export const findSentTransaction = (
    getTransactions: () => Promise<any>,
    isSent: (tx: any) => boolean,
    options?: LookupOptions
): Promise<string | undefined> =>
    lookUpWithRetries(async () => {
        const result = await getTransactions();
        const match = (result?.transactions || []).find(
            (tx: any) => tx && isSent(tx)
        );
        return match?.tx_hash || undefined;
    }, options);
