import ReactNativeBlobUtil from 'react-native-blob-util';
import { doTorRequest, isOnionHttpsUrl, RequestMethod } from './TorUtils';
import { inFlightRequestKey } from './InFlightRequestUtils';

export const DEFAULT_REST_TIMEOUT_MS = 30000;

export interface RestRequestOptions {
    calls: Map<string, Promise<any>>;
    headers: any;
    url: string;
    method: any;
    data?: any;
    certVerification?: boolean;
    useTor?: boolean;
    timeout?: number;
    // DER certs (base64) from the connection string; when set they
    // authenticate the endpoint instead of CA validation
    pinnedCerts?: string[];
    defaultTimeout?: number;
    parseErrorResponse: (response: any) => unknown;
    onError?: (error: any, url: string) => void;
}

/**
 * Extracts the line immediately preceding the final newline in a
 * newline-delimited response body without allocating an array of all lines.
 */
export const extractLastNewlineDelimitedLine = (body: string): string => {
    const lastNewline = body.lastIndexOf('\n');
    const prevNewline =
        lastNewline > 0 ? body.lastIndexOf('\n', lastNewline - 1) : -1;
    return body.slice(prevNewline + 1, lastNewline);
};

// Evict only our own entry: a request that settles after a timeout or a
// clearCachedCalls() must not drop a newer in-flight request for the same key.
const evict = (
    calls: Map<string, Promise<any>>,
    id: string,
    promise: Promise<any>
) => {
    if (calls.get(id) === promise) calls.delete(id);
};

export const executeRestRequest = async ({
    calls,
    headers,
    url,
    method,
    data,
    certVerification = true,
    useTor,
    timeout,
    pinnedCerts,
    defaultTimeout = DEFAULT_REST_TIMEOUT_MS,
    parseErrorResponse,
    onError
}: RestRequestOptions): Promise<any> => {
    const id = inFlightRequestKey(headers, url, data, {
        certVerification,
        pinnedCerts
    });
    if (calls.has(id)) {
        return calls.get(id);
    }

    if (useTor === true) {
        const torPromise: Promise<any> = doTorRequest(
            url,
            method as RequestMethod,
            JSON.stringify(data),
            headers,
            // .onion-over-Tor: bypass TLS validation (the .onion
            // address authenticates at the Tor layer, upstream
            // self-signed certs can't match anyway).
            // Clearnet-over-Tor: keep strict TLS because exit
            // nodes can MITM.
            isOnionHttpsUrl(url),
            // undefined keeps doTorRequest's own default; only
            // request-scoped deadlines (payments) override it
            timeout
        )
            .then((response: any) => {
                evict(calls, id, torPromise);
                return response;
            })
            .catch((error: any) => {
                // evict rejected requests too, otherwise every
                // subsequent identical call gets the same cached
                // rejection until the next reconnect clears the map
                evict(calls, id, torPromise);
                throw error;
            });
        calls.set(id, torPromise);
    } else {
        const effectiveTimeout = timeout || defaultTimeout;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(
                () => reject(new Error('Request timeout')),
                effectiveTimeout
            );
        });

        // Pinned certs (from connection-string cert material)
        // authenticate the endpoint directly, so they take precedence
        // over both CA validation and the trust-all opt-out
        const hasPinnedCerts = !!pinnedCerts && pinnedCerts.length > 0;
        const config: any = {
            trusty: !certVerification && !hasPinnedCerts,
            // never replay the macaroon / rune headers to a redirect target
            followRedirect: false,
            // RNBlobUtil's native default is 60s; without this a
            // payment request holding the connection open longer than
            // that dies natively no matter what the race below allows
            timeout: effectiveTimeout
        };
        if (hasPinnedCerts) config.pinnedCerts = pinnedCerts;

        const fetchPromise = ReactNativeBlobUtil.config(config)
            .fetch(method, url, headers, data ? JSON.stringify(data) : data)
            .then((response: any) => {
                if (response.info().status < 300) {
                    // handle ws / newline-delimited responses
                    if (response.data.includes('\n')) {
                        return JSON.parse(
                            extractLastNewlineDelimitedLine(response.data)
                        );
                    }
                    return response.json();
                }
                throw parseErrorResponse(response);
            });

        const racePromise: Promise<any> = Promise.race([
            fetchPromise,
            timeoutPromise
        ]).then(
            (result) => {
                if (timeoutId !== undefined) clearTimeout(timeoutId);
                evict(calls, id, racePromise);
                return result;
            },
            (error) => {
                if (timeoutId !== undefined) clearTimeout(timeoutId);
                evict(calls, id, racePromise);
                onError?.(error, url);
                throw error;
            }
        );

        calls.set(id, racePromise);
    }

    return await calls.get(id);
};
