jest.mock('react-native-blob-util', () => {
    const fetch = jest.fn();
    return {
        __esModule: true,
        default: { fetch, config: jest.fn(() => ({ fetch })) }
    };
});
jest.mock('./TorUtils', () => ({
    doTorRequest: jest.fn(),
    isOnionHttpsUrl: jest.fn((url: string) => url.includes('.onion')),
    RequestMethod: {}
}));

import ReactNativeBlobUtil from 'react-native-blob-util';
import { doTorRequest } from './TorUtils';
import { deferred } from './StreamRequestUtils';
import {
    executeRestRequest,
    extractLastNewlineDelimitedLine
} from './RestClientUtils';

const mockFetch = ReactNativeBlobUtil.fetch as jest.Mock;
const mockConfig = ReactNativeBlobUtil.config as jest.Mock;
const mockDoTorRequest = doTorRequest as jest.Mock;

const flushMicrotasks = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

const response = (status: number, data: string) => ({
    info: () => ({ status }),
    data,
    json: () => JSON.parse(data)
});

describe('extractLastNewlineDelimitedLine', () => {
    it('returns the last complete line before a trailing newline', () => {
        expect(
            extractLastNewlineDelimitedLine('{"n":1}\n{"n":2}\n{"n":3}\n')
        ).toBe('{"n":3}');
    });

    it('handles a single line with a trailing newline', () => {
        expect(extractLastNewlineDelimitedLine('{"ok":true}\n')).toBe(
            '{"ok":true}'
        );
    });

    it('matches split[length - 2] when there is no trailing newline', () => {
        expect(extractLastNewlineDelimitedLine('{"n":1}\n{"n":2}')).toBe(
            '{"n":1}'
        );
    });

    it('returns empty string for a lone newline', () => {
        expect(extractLastNewlineDelimitedLine('\n')).toBe('');
    });
});

describe('executeRestRequest', () => {
    let calls: Map<string, Promise<any>>;

    beforeEach(() => {
        jest.useFakeTimers();
        calls = new Map();
        mockFetch.mockReset();
        mockConfig.mockClear();
        mockDoTorRequest.mockReset();
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
    });

    it('clears the timeout timer once a request resolves', async () => {
        mockFetch.mockResolvedValue(response(200, '{"ok":true}'));

        const result = await executeRestRequest({
            calls,
            headers: { Rune: 'r' },
            url: 'https://node.example.com/v1/getinfo',
            method: 'post',
            parseErrorResponse: () => new Error('err')
        });

        expect(result).toEqual({ ok: true });
        expect(jest.getTimerCount()).toBe(0);
        expect(calls.size).toBe(0);
    });

    it('clears the timeout timer once a request rejects', async () => {
        mockFetch.mockResolvedValue(response(500, 'boom'));
        const onError = jest.fn();

        await expect(
            executeRestRequest({
                calls,
                headers: {},
                url: 'https://node.example.com/v1/fail',
                method: 'get',
                parseErrorResponse: () => new Error('parsed failure'),
                onError
            })
        ).rejects.toThrow('parsed failure');

        expect(jest.getTimerCount()).toBe(0);
        expect(calls.size).toBe(0);
        expect(onError).toHaveBeenCalledTimes(1);
    });

    it('rejects on timeout and evicts the cached entry', async () => {
        mockFetch.mockReturnValue(new Promise(() => {}));

        const promise = executeRestRequest({
            calls,
            headers: {},
            url: 'https://node.example.com/v1/slow',
            method: 'get',
            timeout: 5000,
            parseErrorResponse: () => new Error('err')
        });

        jest.advanceTimersByTime(5000);

        await expect(promise).rejects.toThrow('Request timeout');
        expect(jest.getTimerCount()).toBe(0);
        expect(calls.size).toBe(0);
    });

    it('evicts failed Tor requests from the dedup cache', async () => {
        mockDoTorRequest.mockRejectedValueOnce(new Error('tor failed'));
        mockDoTorRequest.mockResolvedValueOnce({ recovered: true });

        const opts = {
            calls,
            headers: {},
            url: 'https://abc.onion:8080/v1/getinfo',
            method: 'get',
            useTor: true,
            parseErrorResponse: () => new Error('err')
        };

        await expect(executeRestRequest(opts)).rejects.toThrow('tor failed');
        expect(calls.size).toBe(0);
        await expect(executeRestRequest(opts)).resolves.toEqual({
            recovered: true
        });
        expect(mockDoTorRequest).toHaveBeenCalledTimes(2);
    });

    describe('a stale request does not evict a newer one with the same key', () => {
        const clearnetOpts = () => ({
            calls,
            headers: {},
            url: 'https://node.example.com/v1/getinfo',
            method: 'get',
            timeout: 5000,
            parseErrorResponse: () => new Error('err')
        });
        const torOpts = () => ({
            ...clearnetOpts(),
            url: 'https://abc.onion:8080/v1/getinfo',
            useTor: true
        });

        it('keeps a retry deduped when a timed-out request answers late', async () => {
            const stale = deferred();
            const fresh = deferred();
            mockFetch
                .mockReturnValueOnce(stale.promise)
                .mockReturnValueOnce(fresh.promise);

            const first = executeRestRequest(clearnetOpts());
            jest.advanceTimersByTime(5000);
            await expect(first).rejects.toThrow('Request timeout');

            const retry = executeRestRequest(clearnetOpts());
            stale.resolve(response(200, '{"stale":true}'));
            await flushMicrotasks();

            const joined = executeRestRequest(clearnetOpts());
            fresh.resolve(response(200, '{"fresh":true}'));

            await expect(retry).resolves.toEqual({ fresh: true });
            await expect(joined).resolves.toEqual({ fresh: true });
            expect(mockFetch).toHaveBeenCalledTimes(2);
        });

        it.each([
            ['clearnet', 'resolves'],
            ['clearnet', 'rejects'],
            ['Tor', 'resolves'],
            ['Tor', 'rejects']
        ])(
            '%s request that %s after clearCachedCalls keeps the newer entry',
            async (transport, outcome) => {
                const mock = transport === 'Tor' ? mockDoTorRequest : mockFetch;
                const opts = transport === 'Tor' ? torOpts : clearnetOpts;
                const old = deferred();
                const current = deferred();
                mock.mockReturnValueOnce(old.promise).mockReturnValueOnce(
                    current.promise
                );

                const before = executeRestRequest(opts());
                // what clearCachedCalls() does on reconnect
                calls.clear();
                const after = executeRestRequest(opts());

                if (outcome === 'resolves') {
                    old.resolve(
                        transport === 'Tor'
                            ? { old: true }
                            : response(200, '{"old":true}')
                    );
                    await expect(before).resolves.toEqual({ old: true });
                } else {
                    old.reject(new Error('old failed'));
                    await expect(before).rejects.toThrow('old failed');
                }

                const joined = executeRestRequest(opts());
                current.resolve(
                    transport === 'Tor'
                        ? { current: true }
                        : response(200, '{"current":true}')
                );

                await expect(after).resolves.toEqual({ current: true });
                await expect(joined).resolves.toEqual({ current: true });
                expect(mock).toHaveBeenCalledTimes(2);
                expect(calls.size).toBe(0);
            }
        );
    });

    describe('TLS settings passed to the transport', () => {
        const run = (opts: {
            certVerification?: boolean;
            pinnedCerts?: string[];
        }) => {
            mockFetch.mockResolvedValue(response(200, '{"ok":true}'));
            return executeRestRequest({
                calls,
                headers: { Rune: 'r' },
                url: 'https://node.example.com/v1/getinfo',
                method: 'post',
                parseErrorResponse: () => new Error('err'),
                ...opts
            });
        };

        it('verifies certificates when certVerification is not given', async () => {
            await run({});

            expect(mockConfig.mock.calls[0][0].trusty).toBe(false);
            expect(mockConfig.mock.calls[0][0]).not.toHaveProperty(
                'pinnedCerts'
            );
        });

        it('trusts any certificate only when verification is turned off', async () => {
            await run({ certVerification: false });

            expect(mockConfig.mock.calls[0][0].trusty).toBe(true);
        });

        it('passes pinned certs and verifies even with verification off', async () => {
            await run({ certVerification: false, pinnedCerts: ['MIIBpin'] });

            expect(mockConfig.mock.calls[0][0].trusty).toBe(false);
            expect(mockConfig.mock.calls[0][0].pinnedCerts).toEqual([
                'MIIBpin'
            ]);
        });

        it('treats an empty pin list as no pins', async () => {
            await run({ certVerification: false, pinnedCerts: [] });

            expect(mockConfig.mock.calls[0][0].trusty).toBe(true);
            expect(mockConfig.mock.calls[0][0]).not.toHaveProperty(
                'pinnedCerts'
            );
        });
    });
});
