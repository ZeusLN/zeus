jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => key
}));

jest.mock('../lndmobile/log', () => () => ({
    d: jest.fn(),
    e: jest.fn()
}));

jest.mock('../stores/Stores', () => ({
    settingsStore: {
        settings: {
            neutrinoPeersMainnet: ['peer-a.example', 'peer-b.example'],
            neutrinoPeersTestnet: ['testnet-a.example']
        },
        updateSettings: jest.fn()
    }
}));

jest.mock('../lndmobile/LndMobileInjection', () => ({
    index: { neutrinoKitStatus: jest.fn() }
}));

jest.mock('./SleepUtils', () => ({
    sleep: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../stores/SettingsStore', () => ({
    DEFAULT_NEUTRINO_PEERS_MAINNET: ['peer-a.example', 'peer-b.example'],
    DEFAULT_NEUTRINO_PEERS_TESTNET: ['testnet-a.example'],
    SECONDARY_NEUTRINO_PEERS_MAINNET: [
        ['secondary-a.example'],
        ['secondary-b.example']
    ]
}));

import { sleep } from './SleepUtils';
import {
    BITCOIN_MAINNET_P2P_PORT,
    BITCOIN_TESTNET_P2P_PORT,
    NEUTRINO_DNS_SERVICE_BITS,
    NEUTRINO_PING_THRESHOLD_MS,
    bitcoinP2pPort,
    discoverNeutrinoPeersFromDns,
    dnsSeedFqdnWithServices,
    hasUserNeutrinoPeers,
    isWeakNeutrinoProbeOutcome,
    parseNeutrinoPeerEndpoint,
    pingPeer,
    optimizeNeutrinoPeers,
    probeNeutrinoPeer,
    probeNeutrinoPeerList,
    selectNeutrinoPeersByLatency,
    waitForNeutrinoPeers
} from './NeutrinoPeersUtils';
import lndMobile from '../lndmobile/LndMobileInjection';
import { settingsStore } from '../stores/Stores';
import { getDontAllowOtherPeers } from './NeutrinoPeerModeUtils';

const neutrinoKitStatusMock = lndMobile.index
    .neutrinoKitStatus as unknown as jest.Mock;

const dohAnswer = (ips: string[]) => ({
    ok: true,
    json: async () => ({
        Status: 0,
        Answer: ips.map((data) => ({ type: 1, data }))
    })
});

type MockFetchInit = {
    signal?: {
        addEventListener: (event: string, listener: () => void) => void;
    };
};

const mockFetch = jest.fn();
const originalFetch = global.fetch;

describe('NeutrinoPeersUtils', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        global.fetch = mockFetch as typeof fetch;
    });

    afterAll(() => {
        global.fetch = originalFetch;
    });

    describe('bitcoinP2pPort', () => {
        it('returns mainnet and testnet ports', () => {
            expect(bitcoinP2pPort(false)).toBe(BITCOIN_MAINNET_P2P_PORT);
            expect(bitcoinP2pPort(true)).toBe(BITCOIN_TESTNET_P2P_PORT);
        });
    });

    describe('NEUTRINO_DNS_SERVICE_BITS', () => {
        it('requires network, witness, and compact filters (x49)', () => {
            expect(NEUTRINO_DNS_SERVICE_BITS).toBe(0x49);
        });
    });

    describe('parseNeutrinoPeerEndpoint', () => {
        const defaultPort = BITCOIN_MAINNET_P2P_PORT;

        it('parses bare hostnames with default port', () => {
            expect(
                parseNeutrinoPeerEndpoint('btcd1.lnolymp.us', defaultPort)
            ).toEqual({
                host: 'btcd1.lnolymp.us',
                port: defaultPort
            });
        });

        it('parses IPv4 host:port', () => {
            expect(
                parseNeutrinoPeerEndpoint('192.168.0.1:18333', defaultPort)
            ).toEqual({
                host: '192.168.0.1',
                port: 18333
            });
        });

        it('parses bracketed IPv6:port', () => {
            expect(
                parseNeutrinoPeerEndpoint('[2001:db8::1]:8333', defaultPort)
            ).toEqual({
                host: '2001:db8::1',
                port: 8333
            });
        });

        it('parses bare IPv6 with default port', () => {
            expect(
                parseNeutrinoPeerEndpoint('2001:db8::1', defaultPort)
            ).toEqual({
                host: '2001:db8::1',
                port: defaultPort
            });
            expect(parseNeutrinoPeerEndpoint('::1', defaultPort)).toEqual({
                host: '::1',
                port: defaultPort
            });
        });

        it('ignores non-numeric port suffixes', () => {
            expect(
                parseNeutrinoPeerEndpoint('host:with:colons', defaultPort)
            ).toEqual({
                host: 'host:with:colons',
                port: defaultPort
            });
        });

        it('treats trailing colon as bare host', () => {
            expect(parseNeutrinoPeerEndpoint('host:', defaultPort)).toEqual({
                host: 'host:',
                port: defaultPort
            });
        });
    });

    describe('dnsSeedFqdnWithServices', () => {
        it('prefixes normal seeds with service hex', () => {
            expect(
                dnsSeedFqdnWithServices(
                    'seed.bitcoin.sipa.be',
                    NEUTRINO_DNS_SERVICE_BITS
                )
            ).toBe('x49.seed.bitcoin.sipa.be');
        });

        it('skips prefix for IPv4 literals', () => {
            expect(dnsSeedFqdnWithServices('1.2.3.4', 0x49)).toBe('1.2.3.4');
        });

        it('skips prefix for bare IPv6 literals', () => {
            expect(dnsSeedFqdnWithServices('2001:db8::1', 0x49)).toBe(
                '2001:db8::1'
            );
        });

        it('skips prefix for bracketed IPv6 with port', () => {
            expect(dnsSeedFqdnWithServices('[2001:db8::1]:8333', 0x49)).toBe(
                '[2001:db8::1]:8333'
            );
        });

        it('skips prefix for onion and i2p hosts', () => {
            expect(
                dnsSeedFqdnWithServices(
                    'abc123.onion',
                    NEUTRINO_DNS_SERVICE_BITS
                )
            ).toBe('abc123.onion');
            expect(
                dnsSeedFqdnWithServices('abc.i2p', NEUTRINO_DNS_SERVICE_BITS)
            ).toBe('abc.i2p');
        });

        it('skips prefix for localhost', () => {
            expect(
                dnsSeedFqdnWithServices('localhost', NEUTRINO_DNS_SERVICE_BITS)
            ).toBe('localhost');
        });
    });

    describe('isWeakNeutrinoProbeOutcome', () => {
        it('flags timeout, unreachable, and high latency', () => {
            expect(isWeakNeutrinoProbeOutcome('Timed out')).toBe(true);
            expect(isWeakNeutrinoProbeOutcome('Unreachable')).toBe(true);
            expect(
                isWeakNeutrinoProbeOutcome(NEUTRINO_PING_THRESHOLD_MS + 1)
            ).toBe(true);
        });

        it('accepts healthy latency', () => {
            expect(isWeakNeutrinoProbeOutcome(NEUTRINO_PING_THRESHOLD_MS)).toBe(
                false
            );
        });
    });

    describe('probeNeutrinoPeerList', () => {
        it('probes all peers at once', async () => {
            let inFlight = 0;
            let maxInFlight = 0;
            mockFetch.mockImplementation(async () => {
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await Promise.resolve();
                inFlight--;
                return { ok: true };
            });

            const probes = await probeNeutrinoPeerList(
                ['a.example', 'b.example', 'c.example'],
                BITCOIN_MAINNET_P2P_PORT
            );

            expect(probes.map((probe) => probe.peer)).toEqual([
                'a.example',
                'b.example',
                'c.example'
            ]);
            expect(maxInFlight).toBe(3);
        });

        it('reports a peer that cannot be probed as unreachable instead of throwing', async () => {
            mockFetch.mockResolvedValue({ ok: true });

            const probes = await probeNeutrinoPeerList(
                ['http://bad.example', 'good.example'],
                BITCOIN_MAINNET_P2P_PORT
            );

            expect(probes[0]).toEqual({
                peer: 'http://bad.example',
                ms: 'Unreachable'
            });
            expect(typeof probes[1].ms).toBe('number');
        });
    });

    describe('waitForNeutrinoPeers', () => {
        it('returns as soon as neutrino reports a connected peer', async () => {
            neutrinoKitStatusMock
                .mockResolvedValueOnce({ peers: [] })
                .mockResolvedValueOnce({ peers: ['1.2.3.4:8333'] });

            const peers = await waitForNeutrinoPeers(() => true, 30000, 0);

            expect(peers).toEqual(['1.2.3.4:8333']);
            expect(neutrinoKitStatusMock).toHaveBeenCalledTimes(2);
        });

        it('returns an empty list when neutrino answers but never connects', async () => {
            neutrinoKitStatusMock.mockResolvedValue({ peers: [] });

            const peers = await waitForNeutrinoPeers(() => true, 0, 0);

            expect(peers).toEqual([]);
        });

        it('returns null when neutrino cannot report its status', async () => {
            neutrinoKitStatusMock.mockRejectedValue(
                new Error('unknown service neutrinorpc.NeutrinoKit')
            );

            const peers = await waitForNeutrinoPeers(() => true, 0, 0);

            expect(peers).toBeNull();
        });

        it('stops once the connection is no longer current', async () => {
            let current = true;
            neutrinoKitStatusMock.mockImplementation(async () => {
                current = false;
                return { peers: [] };
            });

            const peers = await waitForNeutrinoPeers(() => current, 30000, 0);

            expect(peers).toBeNull();
            expect(neutrinoKitStatusMock).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['the next poll would land on the deadline', 3000, 3],
            ['the sleep wakes past the deadline', 5000, 2]
        ])(
            'makes no status call with no time left when %s',
            async (_, slept, calls) => {
                let now = 0;
                const clock = jest
                    .spyOn(Date, 'now')
                    .mockImplementation(() => now);
                (sleep as jest.Mock)
                    .mockClear()
                    .mockImplementation(async () => {
                        now += slept;
                    });
                neutrinoKitStatusMock.mockResolvedValue({ peers: [] });

                try {
                    await expect(
                        waitForNeutrinoPeers(() => true, 9000, 3000)
                    ).resolves.toEqual([]);

                    expect(neutrinoKitStatusMock).toHaveBeenCalledTimes(calls);
                    expect(sleep).toHaveBeenCalledTimes(2);
                } finally {
                    clock.mockRestore();
                    (sleep as jest.Mock).mockResolvedValue(undefined);
                }
            }
        );

        it('gives up at the deadline when the status call never settles', async () => {
            jest.useFakeTimers();
            try {
                neutrinoKitStatusMock.mockReturnValue(new Promise(() => {}));
                let result: string[] | null | undefined;
                waitForNeutrinoPeers(() => true, 30000, 3000).then((peers) => {
                    result = peers;
                });

                await jest.advanceTimersByTimeAsync(30001);

                // never answered, so no status: null, not []
                expect(result).toBeNull();
                expect(jest.getTimerCount()).toBe(0);
            } finally {
                jest.useRealTimers();
            }
        });

        it('keeps an earlier answer when a later status call times out', async () => {
            jest.useFakeTimers();
            try {
                neutrinoKitStatusMock
                    .mockResolvedValueOnce({ peers: [] })
                    .mockReturnValue(new Promise(() => {}));
                let result: string[] | null | undefined;
                waitForNeutrinoPeers(() => true, 30000, 3000).then((peers) => {
                    result = peers;
                });

                await jest.advanceTimersByTimeAsync(30001);

                expect(result).toEqual([]);
            } finally {
                jest.useRealTimers();
            }
        });
    });

    describe('optimizeNeutrinoPeers', () => {
        afterEach(() => {
            (settingsStore.settings as any).embeddedTor = false;
        });

        it('never makes seed-discovered peers the only allowed peers', async () => {
            mockFetch.mockImplementation((url: string) => {
                if (url.startsWith('https://')) {
                    return Promise.resolve(
                        dohAnswer(['1.1.1.10', '1.1.1.11', '1.1.1.12'])
                    );
                }
                if (url.includes('.example')) {
                    return Promise.reject(
                        new TypeError('Network request failed')
                    );
                }
                return Promise.resolve({ ok: true });
            });

            const selected = await optimizeNeutrinoPeers(false);

            expect(selected).toHaveLength(3);
            expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                expect.objectContaining({ dontAllowOtherPeersMainnet: false })
            );
        });

        it('fills only the empty slots with seed peers, even faster ones', async () => {
            // the preset's performance.now is itself a mock, so swap it back
            // by hand rather than with mockRestore
            const realNow = global.performance.now;
            let now = 0;
            global.performance.now = () => now;
            // keeps the list order, so peer-a is probed before peer-b
            const random = jest.spyOn(Math, 'random').mockReturnValue(0.99);
            mockFetch.mockImplementation(async (url: string) => {
                if (url.startsWith('https://')) {
                    return dohAnswer(['1.1.1.10', '1.1.1.11', '1.1.1.12']);
                }
                if (url.includes('peer-a.example')) {
                    // probed with peer-b only, so the clock is its own
                    now += 300;
                    return { ok: true };
                }
                if (url.includes('.example')) {
                    throw new TypeError('Network request failed');
                }
                return { ok: true };
            });

            const selected = await optimizeNeutrinoPeers(false);
            global.performance.now = realNow;
            random.mockRestore();

            expect(selected).toHaveLength(3);
            expect(selected[0]).toBe('peer-a.example');
        });

        it('keeps curated peers exclusive when they fill the list', async () => {
            mockFetch.mockImplementation((url: string) =>
                url.startsWith('https://')
                    ? Promise.reject(new Error('offline'))
                    : Promise.resolve({ ok: true })
            );

            const selected = await optimizeNeutrinoPeers(false);

            expect(selected).toHaveLength(3);
            expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                expect.objectContaining({ dontAllowOtherPeersMainnet: true })
            );
        });

        it('makes no clearnet request and keeps the peers while embedded Tor is on', async () => {
            (settingsStore.settings as any).embeddedTor = true;
            mockFetch.mockResolvedValue({ ok: true });

            const selected = await optimizeNeutrinoPeers(false);

            expect(selected).toEqual([]);
            // neither DNS-over-HTTPS lookups nor HTTP latency probes
            expect(mockFetch).not.toHaveBeenCalled();
            expect(settingsStore.updateSettings).not.toHaveBeenCalled();
        });

        it("doesn't change the other network's peer restriction", async () => {
            const settings = settingsStore.settings as any;
            const original = { ...settings };
            // testnet was optimized with a seed peer, so it allows others
            settings.dontAllowOtherPeersTestnet = false;
            (settingsStore.updateSettings as jest.Mock).mockImplementation(
                async (update: any) => Object.assign(settings, update)
            );
            mockFetch.mockImplementation((url: string) =>
                url.startsWith('https://')
                    ? Promise.reject(new Error('offline'))
                    : Promise.resolve({ ok: true })
            );

            try {
                // mainnet fills its list with curated peers
                await expect(
                    optimizeNeutrinoPeers(false)
                ).resolves.toHaveLength(3);

                expect(getDontAllowOtherPeers(settings, false)).toBe(true);
                expect(getDontAllowOtherPeers(settings, true)).toBe(false);
                expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                    expect.not.objectContaining({
                        dontAllowOtherPeers: expect.anything()
                    })
                );
            } finally {
                Object.keys(settings).forEach((key) => delete settings[key]);
                Object.assign(settings, original);
                (settingsStore.updateSettings as jest.Mock).mockReset();
            }
        });

        const failed = () =>
            Promise.reject(new TypeError('Network request failed'));
        const probedUrls = () =>
            mockFetch.mock.calls
                .map(([url]) => String(url))
                .filter((url) => url.startsWith('http://'));

        it('does not query DNS when the curated lists fill the list', async () => {
            // the two defaults answer and so does the secondary peer
            mockFetch.mockResolvedValue({ ok: true });

            await expect(optimizeNeutrinoPeers(false)).resolves.toHaveLength(3);

            expect(
                mockFetch.mock.calls.some(([url]) =>
                    String(url).startsWith('https://')
                )
            ).toBe(false);
        });

        it('tries the secondary lists before DNS', async () => {
            mockFetch.mockImplementation(failed);

            await optimizeNeutrinoPeers(false);

            const urls = mockFetch.mock.calls.map(([url]) => String(url));
            expect(
                urls.indexOf('http://secondary-a.example:8333')
            ).toBeGreaterThan(-1);
            expect(
                urls.indexOf('http://secondary-a.example:8333')
            ).toBeLessThan(urls.findIndex((url) => url.startsWith('https://')));
        });

        it('probes no further secondary list once the list is full', async () => {
            mockFetch.mockImplementation((url: string) =>
                url.includes('peer-b.example')
                    ? Promise.reject(new TypeError('Network request failed'))
                    : Promise.resolve({ ok: true })
            );

            await optimizeNeutrinoPeers(false, 2);

            const probed = mockFetch.mock.calls.map(([url]) => String(url));
            expect(probed.some((url) => url.includes('secondary-a'))).toBe(
                true
            );
            expect(probed.some((url) => url.includes('secondary-b'))).toBe(
                false
            );
        });

        it('probes at most 20 seed addresses', async () => {
            mockFetch.mockImplementation((url: string) =>
                url.startsWith('https://')
                    ? Promise.resolve(
                          dohAnswer(
                              Array.from(
                                  { length: 30 },
                                  (_, n) => `203.0.113.${n + 1}`
                              )
                          )
                      )
                    : failed()
            );

            await optimizeNeutrinoPeers(false);

            expect(
                probedUrls().filter((url) => url.includes('203.0.113.'))
            ).toHaveLength(20);
        });

        it('lets neutrino use other peers when only two are selected', async () => {
            mockFetch.mockImplementation((url: string) =>
                url.includes('//peer-')
                    ? Promise.resolve({ ok: true })
                    : failed()
            );

            await expect(optimizeNeutrinoPeers(false)).resolves.toHaveLength(2);

            expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                expect.objectContaining({ dontAllowOtherPeersMainnet: false })
            );
        });

        it('stores the peer restriction under the testnet flag on testnet', async () => {
            mockFetch.mockResolvedValue({ ok: true });

            await optimizeNeutrinoPeers(true);

            const [update] = (settingsStore.updateSettings as jest.Mock).mock
                .calls[0];
            expect(update).toHaveProperty('dontAllowOtherPeersTestnet', false);
            expect(update).not.toHaveProperty('dontAllowOtherPeersMainnet');
            expect(update).not.toHaveProperty('dontAllowOtherPeers');
        });

        it('never probes the mainnet secondary lists on testnet', async () => {
            mockFetch.mockImplementation(failed);

            await optimizeNeutrinoPeers(true);

            expect(probedUrls()).toEqual(['http://testnet-a.example:18333']);
        });

        describe('preserving user-entered peers', () => {
            const originalSettings = settingsStore.settings;

            afterEach(() => {
                settingsStore.settings = originalSettings;
            });

            it('re-selects among peers ZEUS ships (default and secondary)', async () => {
                settingsStore.settings = {
                    neutrinoPeersMainnet: [
                        'peer-b.example',
                        'secondary-a.example'
                    ],
                    neutrinoPeersTestnet: ['testnet-a.example']
                } as any;
                mockFetch.mockImplementation((url: string) =>
                    url.startsWith('https://')
                        ? Promise.reject(new Error('offline'))
                        : Promise.resolve({ ok: true })
                );

                const selected = await optimizeNeutrinoPeers(false);

                expect(selected).toHaveLength(3);
                expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                    expect.objectContaining({
                        neutrinoPeersMainnet: expect.arrayContaining([
                            'peer-a.example',
                            'peer-b.example',
                            'secondary-a.example'
                        ]),
                        dontAllowOtherPeersMainnet: true
                    })
                );
            });

            it.each([
                {
                    change: 'a mainnet peer of their own',
                    isTestnet: false,
                    settings: {
                        neutrinoPeersMainnet: ['bitcoind.home.example']
                    }
                },
                {
                    change: 'their own peer next to a default one',
                    isTestnet: false,
                    settings: {
                        neutrinoPeersMainnet: [
                            'peer-a.example',
                            'bitcoind.home.example'
                        ]
                    }
                },
                {
                    change: 'a testnet peer of their own',
                    isTestnet: true,
                    settings: {
                        neutrinoPeersTestnet: ['testnet.home.example']
                    }
                },
                {
                    change: 'an empty list',
                    isTestnet: false,
                    settings: { neutrinoPeersMainnet: [] }
                }
            ])(
                'keeps $change when a wallet is added on that network',
                async ({ isTestnet, settings }) => {
                    settingsStore.settings = {
                        ...originalSettings,
                        ...settings
                    } as any;
                    mockFetch.mockResolvedValue({ ok: true });

                    const selected = await optimizeNeutrinoPeers(isTestnet);

                    expect(selected).toEqual([]);
                    expect(mockFetch).not.toHaveBeenCalled();
                    expect(settingsStore.updateSettings).not.toHaveBeenCalled();
                }
            );

            it('selects mainnet peers when only testnet peers are their own', async () => {
                settingsStore.settings = {
                    ...originalSettings,
                    neutrinoPeersTestnet: ['testnet.home.example']
                } as any;
                mockFetch.mockImplementation((url: string) =>
                    url.startsWith('https://')
                        ? Promise.reject(new Error('offline'))
                        : Promise.resolve({ ok: true })
                );

                const selected = await optimizeNeutrinoPeers(false);

                expect(selected).toHaveLength(3);
                expect(settingsStore.updateSettings).toHaveBeenCalledTimes(1);
                expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                    expect.objectContaining({
                        dontAllowOtherPeersMainnet: true
                    })
                );
                expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                    expect.not.objectContaining({
                        neutrinoPeersTestnet: expect.anything(),
                        dontAllowOtherPeersTestnet: expect.anything()
                    })
                );
            });

            it('selects testnet peers when only mainnet peers are their own', async () => {
                settingsStore.settings = {
                    ...originalSettings,
                    neutrinoPeersMainnet: ['bitcoind.home.example']
                } as any;
                mockFetch.mockResolvedValue({ ok: true });

                await optimizeNeutrinoPeers(true);

                expect(settingsStore.updateSettings).toHaveBeenCalledTimes(1);
                expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                    expect.objectContaining({
                        neutrinoPeersTestnet: ['testnet-a.example'],
                        dontAllowOtherPeersTestnet: false
                    })
                );
                expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                    expect.not.objectContaining({
                        neutrinoPeersMainnet: expect.anything(),
                        dontAllowOtherPeersMainnet: expect.anything()
                    })
                );
            });

            it('replaces peers of their own when overwriteUserPeers is true', async () => {
                settingsStore.settings = {
                    ...originalSettings,
                    neutrinoPeersMainnet: ['bitcoind.home.example']
                } as any;
                mockFetch.mockImplementation((url: string) =>
                    url.startsWith('https://')
                        ? Promise.reject(new Error('offline'))
                        : Promise.resolve({ ok: true })
                );

                const selected = await optimizeNeutrinoPeers(
                    false,
                    undefined,
                    true
                );

                expect(selected).toHaveLength(3);
                expect(settingsStore.updateSettings).toHaveBeenCalledWith(
                    expect.objectContaining({
                        dontAllowOtherPeersMainnet: true
                    })
                );
            });
        });
    });

    describe('hasUserNeutrinoPeers', () => {
        const known = ['a.mainnet', 'b.mainnet'];

        it('is false when no list is stored', () => {
            expect(hasUserNeutrinoPeers(undefined, known)).toBe(false);
        });

        it('is false for peers ZEUS ships', () => {
            expect(hasUserNeutrinoPeers(['b.mainnet'], known)).toBe(false);
        });

        it('is true for an empty list or a peer ZEUS does not ship', () => {
            expect(hasUserNeutrinoPeers([], known)).toBe(true);
            expect(
                hasUserNeutrinoPeers(['a.mainnet', 'home.example'], known)
            ).toBe(true);
        });
    });

    describe('selectNeutrinoPeersByLatency', () => {
        it('picks fastest peers within strict tiers first', () => {
            const selected = selectNeutrinoPeersByLatency(
                [
                    { peer: 'slow', ms: 900 },
                    { peer: 'fast', ms: 120 },
                    { peer: 'mid', ms: 400 },
                    { peer: 'unreachable', ms: 'Unreachable' },
                    { peer: 'timeout', ms: 'Timed out' }
                ],
                3
            );

            expect(selected).toEqual(['fast', 'mid', 'slow']);
        });

        it('fills from looser tiers when strict tier is sparse', () => {
            const selected = selectNeutrinoPeersByLatency(
                [
                    { peer: 'a', ms: 750 },
                    { peer: 'b', ms: 850 },
                    { peer: 'c', ms: 950 }
                ],
                2
            );

            expect(selected).toEqual(['a', 'b']);
        });

        it('excludes peers at or above threshold', () => {
            const selected = selectNeutrinoPeersByLatency(
                [
                    { peer: 'ok', ms: NEUTRINO_PING_THRESHOLD_MS - 1 },
                    { peer: 'too-slow', ms: NEUTRINO_PING_THRESHOLD_MS }
                ],
                3
            );

            expect(selected).toEqual(['ok']);
        });

        it('dedupes duplicate peer strings', () => {
            const selected = selectNeutrinoPeersByLatency(
                [
                    { peer: 'peer-a', ms: 100 },
                    { peer: 'peer-a', ms: 150 }
                ],
                3
            );

            expect(selected).toEqual(['peer-a']);
        });
    });

    describe('probeNeutrinoPeer', () => {
        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it('reports timeout when fetch aborts', async () => {
            mockFetch.mockImplementation((_url, opts: MockFetchInit) => {
                return new Promise((_resolve, reject) => {
                    opts.signal?.addEventListener('abort', () =>
                        reject(new Error('aborted'))
                    );
                });
            });

            const resultPromise = probeNeutrinoPeer('peer.example', 1000, 8333);
            jest.advanceTimersByTime(1000);

            await expect(resultPromise).resolves.toEqual({
                ms: expect.any(Number),
                reachable: false,
                timedOut: true
            });
            expect(mockFetch).toHaveBeenCalledWith(
                'http://peer.example:8333',
                expect.objectContaining({ method: 'HEAD' })
            );
        });

        it('treats fast generic errors as reachable peers', async () => {
            let now = 0;
            jest.spyOn(global.performance, 'now').mockImplementation(() => {
                now += 60;
                return now;
            });
            mockFetch.mockRejectedValue(
                new TypeError('Network request failed')
            );

            await expect(
                probeNeutrinoPeer('peer.example', 5000, 8333)
            ).resolves.toEqual({
                ms: 120,
                reachable: true,
                timedOut: false
            });
        });

        it('treats instant generic errors as unreachable', async () => {
            let now = 0;
            jest.spyOn(global.performance, 'now').mockImplementation(() => {
                now += 10;
                return now;
            });
            mockFetch.mockRejectedValue(
                new TypeError('Network request failed')
            );

            await expect(
                probeNeutrinoPeer('peer.example', 5000, 8333)
            ).resolves.toEqual({
                ms: 20,
                reachable: false,
                timedOut: false
            });
        });

        it('treats slow generic errors as reachable peers', async () => {
            let now = 0;
            jest.spyOn(global.performance, 'now').mockImplementation(() => {
                now += 150;
                return now;
            });
            mockFetch.mockRejectedValue(
                new TypeError('Network request failed')
            );

            await expect(
                probeNeutrinoPeer('peer.example', 5000, 8333)
            ).resolves.toEqual({
                ms: 300,
                reachable: true,
                timedOut: false
            });

            jest.spyOn(global.performance, 'now').mockRestore();
        });

        it('throws for invalid host with scheme', async () => {
            await expect(
                probeNeutrinoPeer('http://bad', 1000, 8333)
            ).rejects.toThrow(
                'views.Settings.EmbeddedNode.NeutrinoPeers.invalidHost'
            );
        });
    });

    describe('pingPeer', () => {
        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it('throws localized error on timeout', async () => {
            mockFetch.mockImplementation((_url, opts: MockFetchInit) => {
                return new Promise((_resolve, reject) => {
                    opts.signal?.addEventListener('abort', () =>
                        reject(new Error('aborted'))
                    );
                });
            });

            const pingPromise = pingPeer('peer.example', 500, 8333);
            jest.advanceTimersByTime(500);

            await expect(pingPromise).rejects.toThrow(
                'views.Settings.EmbeddedNode.NeutrinoPeers.timedOut'
            );
        });

        it('returns latency when peer responds', async () => {
            let now = 0;
            jest.spyOn(global.performance, 'now').mockImplementation(() => {
                now += 80;
                return now;
            });
            mockFetch.mockResolvedValue({ ok: true });

            await expect(pingPeer('peer.example', 5000, 8333)).resolves.toEqual(
                {
                    ms: 80,
                    reachable: true
                }
            );

            jest.spyOn(global.performance, 'now').mockRestore();
        });
    });

    describe('discoverNeutrinoPeersFromDns', () => {
        it('queries filtered DNS seeds and returns ip:port endpoints', async () => {
            const requestedUrls: string[] = [];
            mockFetch.mockImplementation((url: string) => {
                requestedUrls.push(url);
                if (url.includes('x49.seed.bitcoin.sipa.be')) {
                    return Promise.resolve({
                        ok: true,
                        json: () =>
                            Promise.resolve({
                                Status: 0,
                                Answer: [{ type: 1, data: '203.0.113.10' }]
                            })
                    });
                }
                return Promise.resolve({ ok: false });
            });

            const peers = await discoverNeutrinoPeersFromDns(false, {
                maxAddresses: 1,
                queryTimeoutMs: 100,
                totalTimeoutMs: 500
            });

            expect(peers).toEqual(['203.0.113.10:8333']);
            expect(
                requestedUrls.some((u) =>
                    u.includes('x49.seed.bitcoin.sipa.be')
                )
            ).toBe(true);
        });

        it('uses testnet port for testnet discovery', async () => {
            mockFetch.mockImplementation((url: string) => {
                if (url.includes('x49.testnet-seed.bluematt.me')) {
                    return Promise.resolve({
                        ok: true,
                        json: () =>
                            Promise.resolve({
                                Status: 0,
                                Answer: [{ type: 1, data: '198.51.100.4' }]
                            })
                    });
                }
                return Promise.resolve({ ok: false });
            });

            const peers = await discoverNeutrinoPeersFromDns(true, {
                maxAddresses: 1,
                queryTimeoutMs: 100,
                totalTimeoutMs: 500
            });

            expect(peers).toEqual(['198.51.100.4:18333']);
        });

        it('asks Cloudflare only, even when it fails', async () => {
            mockFetch.mockRejectedValue(
                new TypeError('Network request failed')
            );

            await expect(discoverNeutrinoPeersFromDns(false)).resolves.toEqual(
                []
            );

            expect(
                mockFetch.mock.calls.every(([url]) =>
                    String(url).startsWith('https://cloudflare-dns.com/')
                )
            ).toBe(true);
        });

        it('keeps only dotted IPv4 A records', async () => {
            mockFetch.mockResolvedValue({
                ok: true,
                json: async () => ({
                    Status: 0,
                    Answer: [
                        { type: 5, data: '198.51.100.1' },
                        { type: 1, data: 'x49.seed.example.' },
                        { type: 1, data: '1.2.3.4\nneutrino.connect=evil' },
                        { type: 1, data: '203.0.113.10' }
                    ]
                })
            });

            await expect(discoverNeutrinoPeersFromDns(false)).resolves.toEqual([
                '203.0.113.10:8333'
            ]);
        });

        it('lists an address answered by several seeds once', async () => {
            mockFetch.mockResolvedValue(dohAnswer(['203.0.113.10']));

            await expect(discoverNeutrinoPeersFromDns(false)).resolves.toEqual([
                '203.0.113.10:8333'
            ]);
        });

        it('stops at maxAddresses within a wave', async () => {
            mockFetch.mockResolvedValue(
                dohAnswer([1, 2, 3, 4, 5].map((n) => `203.0.113.${n}`))
            );

            const peers = await discoverNeutrinoPeersFromDns(false, {
                maxAddresses: 2
            });

            expect(peers).toHaveLength(2);
        });

        it('starts no further wave once the time budget is spent', async () => {
            let now = 0;
            const nowSpy = jest
                .spyOn(global.performance, 'now')
                .mockImplementation(() => now);
            mockFetch.mockImplementation(async () => {
                now = 1000;
                return { ok: false };
            });

            await discoverNeutrinoPeersFromDns(false, { totalTimeoutMs: 500 });

            // one wave of four seed queries
            expect(mockFetch).toHaveBeenCalledTimes(4);
            nowSpy.mockImplementation(() => Date.now());
        });
    });
});
