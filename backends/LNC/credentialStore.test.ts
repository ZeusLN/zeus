const store: Record<string, string> = {};
const mockGetItem = jest.fn(async (key: string) => store[key] ?? false);
const mockSetItem = jest.fn(async (key: string, value: any) => {
    store[key] = typeof value === 'string' ? value : JSON.stringify(value);
    return true;
});
const mockRemoveItem = jest.fn(async (key: string) => {
    delete store[key];
    return true;
});

jest.mock('../../storage', () => ({
    __esModule: true,
    default: {
        getItem: (...args: any[]) => (mockGetItem as any)(...args),
        setItem: (...args: any[]) => (mockSetItem as any)(...args),
        removeItem: (...args: any[]) => (mockRemoveItem as any)(...args)
    }
}));

jest.mock('../../zeus_modules/@lightninglabs/lnc-rn', () => ({}));

import LncCredentialStore, {
    LNC_STORAGE_KEY,
    hash,
    lncPairingPhrases,
    forgetCredentials,
    rememberCredentials
} from './credentialStore';

const PHRASE = 'abandon ability able about above absent absorb abstract';
// Stored credentials are keyed by sha256 of the pairing phrase (UTF-8),
// computed here with Node's crypto so a hashing change cannot go unnoticed
const PHRASE_HASH =
    '98b1b7f7d1782f0c481e855d228ba071de6c67b2750be0cd0cd671835d5a1b10';
const BASE_KEY = `${LNC_STORAGE_KEY}:${PHRASE_HASH}`;
const HOST_KEY = `${BASE_KEY}:host`;

const seed = (value: Record<string, string>) => {
    store[BASE_KEY] = JSON.stringify(value);
};

describe('hash', () => {
    it('is the sha256 hex of the pairing phrase', () => {
        expect(hash(PHRASE)).toBe(PHRASE_HASH);
        expect(LNC_STORAGE_KEY).toBe('lnc-rn');
    });
});

describe('lncPairingPhrases', () => {
    const lnc = (pairingPhrase: unknown) => ({
        implementation: 'lightning-node-connect',
        pairingPhrase
    });

    it('returns the pairing phrases of the LNC wallets in order', () => {
        expect(lncPairingPhrases([lnc('first'), lnc('second')])).toEqual([
            'first',
            'second'
        ]);
    });

    it('skips nodes that are not LNC wallets', () => {
        expect(
            lncPairingPhrases([
                { implementation: 'lnd', pairingPhrase: 'not lnc' },
                lnc('lnc')
            ])
        ).toEqual(['lnc']);
    });

    it('skips missing, empty and non-string pairing phrases', () => {
        expect(
            lncPairingPhrases([
                lnc(undefined),
                lnc(''),
                lnc(42),
                lnc(['phrase']),
                lnc('kept')
            ])
        ).toEqual(['kept']);
    });

    it('skips entries that are not objects', () => {
        expect(
            lncPairingPhrases([null, undefined, 'lnc', lnc('kept')])
        ).toEqual(['kept']);
    });

    it('returns nothing for a list that is not an array', () => {
        expect(lncPairingPhrases(undefined)).toEqual([]);
        expect(lncPairingPhrases(null)).toEqual([]);
        expect(lncPairingPhrases({ 0: lnc('phrase'), length: 1 })).toEqual([]);
        expect(lncPairingPhrases('phrase')).toEqual([]);
    });
});

describe('LNC credentialStore', () => {
    beforeEach(() => {
        for (const key of Object.keys(store)) delete store[key];
        jest.clearAllMocks();
    });

    describe('pairing phrase', () => {
        it('is held in memory without touching storage', () => {
            const credentials = new LncCredentialStore(PHRASE);

            expect(credentials.pairingPhrase).toBe(PHRASE);
            // the setter used to fire an unawaited load(), which raced the
            // awaited load() callers make and could resolve after the
            // connection had already written new keys
            expect(mockGetItem).not.toHaveBeenCalled();
        });
    });

    describe('load', () => {
        it('populates the keys from storage', async () => {
            seed({
                serverHost: '',
                localKey: 'local-abc',
                remoteKey: 'remote-def',
                pairingPhrase: PHRASE
            });

            const credentials = new LncCredentialStore(PHRASE);
            await credentials.load(PHRASE);

            expect(credentials.localKey).toBe('local-abc');
            expect(credentials.remoteKey).toBe('remote-def');
            expect(credentials.isPaired).toBe(true);
        });

        it('prefers the standalone host key over the legacy blob', async () => {
            seed({
                serverHost: 'stale.example.com:443',
                localKey: 'local-abc',
                remoteKey: 'remote-def',
                pairingPhrase: PHRASE
            });
            store[HOST_KEY] = 'lnc.zeusln.app:443';

            const credentials = new LncCredentialStore(PHRASE);
            await credentials.load(PHRASE);

            expect(credentials.serverHost).toBe('lnc.zeusln.app:443');
        });

        it('is a no-op without a pairing phrase', async () => {
            const credentials = new LncCredentialStore();
            await credentials.load(undefined);

            expect(credentials.localKey).toBe('');
            expect(mockGetItem).not.toHaveBeenCalled();
        });
    });

    describe('persistence', () => {
        it('does not write a half-paired session', async () => {
            const credentials = new LncCredentialStore(PHRASE);

            credentials.localKey = 'local-abc';
            await credentials.flushWrites();

            expect(mockSetItem).not.toHaveBeenCalled();
        });

        it('writes both keys once the pairing completes', async () => {
            const credentials = new LncCredentialStore(PHRASE);

            credentials.localKey = 'local-abc';
            credentials.remoteKey = 'remote-def';
            await credentials.flushWrites();

            expect(JSON.parse(store[BASE_KEY])).toMatchObject({
                localKey: 'local-abc',
                remoteKey: 'remote-def',
                pairingPhrase: PHRASE
            });
        });

        it('flushWrites resolves only after the write lands', async () => {
            let release: () => void = () => {};
            mockSetItem.mockImplementationOnce(async (key: string, value) => {
                await new Promise<void>((resolve) => (release = resolve));
                store[key] =
                    typeof value === 'string' ? value : JSON.stringify(value);
                return true;
            });

            const credentials = new LncCredentialStore(PHRASE);
            credentials.localKey = 'local-abc';
            credentials.remoteKey = 'remote-def';

            let flushed = false;
            const flush = credentials.flushWrites().then(() => {
                flushed = true;
            });

            await Promise.resolve();
            expect(flushed).toBe(false);

            release();
            await flush;
            expect(flushed).toBe(true);
            expect(store[BASE_KEY]).toBeDefined();
        });

        it('serializes concurrent writes in order', async () => {
            const credentials = new LncCredentialStore(PHRASE);

            credentials.localKey = 'local-abc';
            credentials.remoteKey = 'remote-1';
            credentials.remoteKey = 'remote-2';
            await credentials.flushWrites();

            const writes = mockSetItem.mock.calls
                .filter((call) => call[0] === BASE_KEY)
                .map((call) => (call[1] as any).remoteKey);
            expect(writes).toEqual(['remote-1', 'remote-2']);
            expect(JSON.parse(store[BASE_KEY]).remoteKey).toBe('remote-2');
        });

        it('reports a dropped write instead of failing silently', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            // keychain accepted the write but nothing came back on read
            mockSetItem.mockImplementationOnce(async () => true);

            const credentials = new LncCredentialStore(PHRASE);
            credentials.localKey = 'local-abc';
            credentials.remoteKey = 'remote-def';

            await expect(credentials.flushWrites()).resolves.toBeUndefined();
            expect(consoleError).toHaveBeenCalledWith(
                'LNC credential store: failed to persist credentials',
                expect.stringContaining('did not persist')
            );

            consoleError.mockRestore();
        });

        it('keeps persisting after a failed write', async () => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            mockSetItem.mockImplementationOnce(async () => {
                throw new Error('keychain unavailable');
            });

            const credentials = new LncCredentialStore(PHRASE);
            credentials.localKey = 'local-abc';
            credentials.remoteKey = 'remote-def';
            await credentials.flushWrites();

            credentials.remoteKey = 'remote-ghi';
            await credentials.flushWrites();

            expect(JSON.parse(store[BASE_KEY]).remoteKey).toBe('remote-ghi');
        });
    });

    // A native LNC client keeps reporting keys to its store after the
    // wallet is deleted (a dial cannot be cancelled), so writes for a
    // deleted wallet's phrase must not recreate its cleared entries
    describe('after the wallet was deleted', () => {
        const OTHER_PHRASE = 'zoo zoo zoo zoo zoo zoo zoo zoo';

        afterEach(() => {
            rememberCredentials(PHRASE);
            rememberCredentials(OTHER_PHRASE);
        });

        it('drops keys reported later', async () => {
            const credentials = new LncCredentialStore(PHRASE);
            credentials.localKey = 'local-abc';

            forgetCredentials(PHRASE);
            credentials.remoteKey = 'remote-def';
            credentials.serverHost = 'lnc.zeusln.app:443';
            await credentials.flushWrites();

            expect(mockSetItem).not.toHaveBeenCalled();
            expect(store[BASE_KEY]).toBeUndefined();
            expect(store[HOST_KEY]).toBeUndefined();
        });

        it('drops writes queued before the deletion', async () => {
            let release: () => void = () => {};
            let started: () => void = () => {};
            const inFlight = new Promise<void>(
                (resolve) => (started = resolve)
            );
            mockSetItem.mockImplementationOnce(async (key: string, value) => {
                started();
                await new Promise<void>((resolve) => (release = resolve));
                store[key] =
                    typeof value === 'string' ? value : JSON.stringify(value);
                return true;
            });
            const credentials = new LncCredentialStore(PHRASE);
            credentials.serverHost = 'lnc.zeusln.app:443';
            await inFlight;
            // queued behind the host write, which is still in flight
            credentials.localKey = 'local-abc';
            credentials.remoteKey = 'remote-def';

            forgetCredentials(PHRASE);
            release();
            await credentials.flushWrites();

            expect(store[BASE_KEY]).toBeUndefined();
            // the write that was in flight is undone too
            expect(store[HOST_KEY]).toBeUndefined();
        });

        it('keeps writing other wallets', async () => {
            forgetCredentials(OTHER_PHRASE);

            const credentials = new LncCredentialStore(PHRASE);
            credentials.localKey = 'local-abc';
            credentials.remoteKey = 'remote-def';
            await credentials.flushWrites();

            expect(store[BASE_KEY]).toBeDefined();
        });

        it('writes again once a wallet uses the phrase again', async () => {
            forgetCredentials(PHRASE);
            rememberCredentials(PHRASE);

            const credentials = new LncCredentialStore(PHRASE);
            credentials.localKey = 'local-abc';
            credentials.remoteKey = 'remote-def';
            await credentials.flushWrites();

            expect(JSON.parse(store[BASE_KEY]).remoteKey).toBe('remote-def');
        });
    });

    describe('serverHost', () => {
        it('writes to the standalone host key', async () => {
            const credentials = new LncCredentialStore(PHRASE);

            credentials.serverHost = 'lnc.zeusln.app:443';
            await credentials.flushWrites();

            expect(store[HOST_KEY]).toBe('lnc.zeusln.app:443');
        });

        it('skips a redundant write', async () => {
            const credentials = new LncCredentialStore(PHRASE);

            credentials.serverHost = 'lnc.zeusln.app:443';
            await credentials.flushWrites();
            mockSetItem.mockClear();

            credentials.serverHost = 'lnc.zeusln.app:443';
            await credentials.flushWrites();

            expect(mockSetItem).not.toHaveBeenCalled();
        });
    });

    describe('clear', () => {
        it('removes both storage keys', async () => {
            const credentials = new LncCredentialStore(PHRASE);
            credentials.localKey = 'local-abc';
            credentials.remoteKey = 'remote-def';
            credentials.serverHost = 'lnc.zeusln.app:443';
            await credentials.flushWrites();

            credentials.clear();

            expect(mockRemoveItem).toHaveBeenCalledWith(BASE_KEY);
            expect(mockRemoveItem).toHaveBeenCalledWith(HOST_KEY);
            expect(credentials.localKey).toBe('');
            expect(credentials.remoteKey).toBe('');
            expect(credentials.isPaired).toBe(false);
        });
    });
});
