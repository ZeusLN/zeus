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
import {
    executeRestRequest,
    extractLastNewlineDelimitedLine
} from './RestClientUtils';

const mockFetch = ReactNativeBlobUtil.fetch as jest.Mock;
const mockConfig = ReactNativeBlobUtil.config as jest.Mock;
const mockDoTorRequest = doTorRequest as jest.Mock;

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
});
