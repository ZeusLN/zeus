jest.mock('react-native-blob-util', () => ({ fetch: jest.fn() }));
jest.mock('./SettingsStore', () => ({
    __esModule: true,
    default: class {}
}));
jest.mock('./Stores', () => ({
    __esModule: true,
    settingsStore: { settings: {} },
    fiatStore: {}
}));

import ReactNativeBlobUtil from 'react-native-blob-util';
import FiatStore from './FiatStore';

const mockFetch = jest.mocked(ReactNativeBlobUtil.fetch);

const ZEUS_RATES = [
    {
        name: 'US Dollar',
        cryptoCode: 'BTC',
        currencyPair: 'BTC_USD',
        code: 'USD',
        rate: 100000
    },
    {
        name: 'Euro',
        cryptoCode: 'BTC',
        currencyPair: 'BTC_EUR',
        code: 'EUR',
        rate: 90000
    }
];

// Every request stays open until the test answers it
let requests: {
    url: string;
    answer: (rate?: number) => void;
    fail: () => void;
}[];

const requested = () =>
    requests.map(({ url }) =>
        url.includes('yadio') ? `yadio ${url.split('/')[4]}` : 'zeus'
    );

const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
};

// Answers request n, then lets getFiatRates finish what follows it
const answer = async (n: number, rate?: number) => {
    requests[n].answer(rate);
    await flush();
};

const newStore = (initial: { fiat: string; fiatRatesSource: string }) => {
    let settings = { fiatEnabled: true, ...initial };
    const store = new FiatStore({
        get settings() {
            return settings;
        },
        getSettings: async () => settings
    } as any);
    const change = (patch: Partial<typeof settings>) => {
        settings = { ...settings, ...patch };
    };
    // keeps the same object, as getSettings returns the store's own one
    const changeInPlace = (patch: Partial<typeof settings>) => {
        Object.assign(settings, patch);
    };
    return { store, change, changeInPlace };
};

const codes = (store: FiatStore) =>
    (store.fiatRates || []).map((rate) => rate.code);

afterEach(() => jest.restoreAllMocks());

beforeEach(() => {
    requests = [];
    mockFetch.mockReset().mockImplementation(
        ((_method: string, url: string) =>
            new Promise((resolve, reject) =>
                requests.push({
                    url,
                    fail: () => reject(new Error('Network request failed')),
                    answer: (rate?: number) =>
                        resolve({
                            info: () => ({ status: 200 }),
                            json: () =>
                                url.includes('yadio')
                                    ? {
                                          rate:
                                              rate ??
                                              (url.includes('/EUR/')
                                                  ? 95000
                                                  : 105000)
                                      }
                                    : ZEUS_RATES
                        })
                })
            )) as any
    );
});

describe('FiatStore.getFiatRates when the settings change during a load', () => {
    it('loads the currency picked during a Yadio request once it ends', async () => {
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        let firstCallDone = false;
        store.getFiatRates().then(() => (firstCallDone = true));
        await flush();
        change({ fiat: 'EUR' });
        store.getFiatRates();
        await flush();
        expect(requested()).toEqual(['yadio USD']);

        await answer(0);
        expect(requested()).toEqual(['yadio USD', 'yadio EUR']);
        expect(store.loading).toBe(true);
        expect(firstCallDone).toBe(false);

        await answer(1);
        expect(firstCallDone).toBe(true);
        expect(codes(store)).toEqual(['USD', 'EUR']);
        expect(store.hasUsableRate).toBe(true);
        expect(store.loading).toBe(false);
    });

    it('loads the currency picked during a Yadio request that fails', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        store.getFiatRates();
        await flush();
        change({ fiat: 'EUR' });
        store.getFiatRates();
        await flush();

        requests[0].fail();
        await flush();
        expect(requested()).toEqual(['yadio USD', 'yadio EUR']);

        await answer(1);
        expect(codes(store)).toEqual(['EUR']);
        expect(store.hasUsableRate).toBe(true);
    });

    it('loads the new currency when the settings object is changed in place', async () => {
        const { store, changeInPlace } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        store.getFiatRates();
        await flush();
        changeInPlace({ fiat: 'EUR' });
        store.getFiatRates();
        await flush();

        await answer(0);
        await answer(1);

        expect(requested()).toEqual(['yadio USD', 'yadio EUR']);
        expect(codes(store)).toEqual(['USD', 'EUR']);
    });

    it('loads the currency picked during a Yadio request when no call follows', async () => {
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        store.getFiatRates();
        await flush();
        change({ fiat: 'EUR' });

        await answer(0);
        expect(requested()).toEqual(['yadio USD', 'yadio EUR']);

        await answer(1);
        expect(codes(store)).toEqual(['USD', 'EUR']);
        expect(store.loading).toBe(false);
    });

    it('does not load the new currency when fiat is turned off during the request', async () => {
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        store.getFiatRates();
        await flush();
        change({ fiat: 'AUD' });
        store.getFiatRates();
        change({ fiatEnabled: false });
        await flush();

        await answer(0);

        expect(requested()).toEqual(['yadio USD']);
        expect(store.loading).toBe(false);
    });

    it.each([
        ['Zeus', 'Yadio', 'USD', 'USD', ['zeus', 'yadio USD'], ['USD']],
        ['Yadio', 'Zeus', 'USD', 'EUR', ['yadio USD', 'zeus'], ['USD', 'EUR']]
    ])(
        'loads from the new source after a switch from %s to %s',
        async (from, to, fiat, newFiat, expected, expectedCodes) => {
            const { store, change } = newStore({
                fiat,
                fiatRatesSource: from
            });
            store.getFiatRates();
            await flush();
            change({ fiatRatesSource: to, fiat: newFiat });
            store.getFiatRates();
            await flush();

            await answer(0);
            await answer(1);

            expect(requested()).toEqual(expected);
            // the rates of the old source are gone
            expect(codes(store)).toEqual(expectedCodes);
            expect((store as any).sourceOfCurrentFiatRates).toBe(to);
            expect(store.hasUsableRate).toBe(true);
            expect(store.loading).toBe(false);
        }
    );

    it('does not load again for a currency the ZEUS response already has', async () => {
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Zeus'
        });
        store.getFiatRates();
        await flush();
        change({ fiat: 'EUR' });
        store.getFiatRates();
        await flush();

        await answer(0);

        expect(requested()).toEqual(['zeus']);
        expect(store.hasUsableRate).toBe(true);
        expect(store.loading).toBe(false);
    });

    it('does not load again when the settings did not change', async () => {
        const { store } = newStore({ fiat: 'USD', fiatRatesSource: 'Yadio' });
        store.getFiatRates();
        await flush();
        store.getFiatRates();
        store.getFiatRates();
        await flush();

        await answer(0);

        expect(requested()).toEqual(['yadio USD']);
        expect(store.loading).toBe(false);
    });

    it('loads once more for several calls during one request', async () => {
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        store.getFiatRates();
        await flush();
        change({ fiat: 'EUR' });
        store.getFiatRates();
        store.getFiatRates();
        store.getFiatRates();
        await flush();

        await answer(0);
        await answer(1);

        expect(requested()).toEqual(['yadio USD', 'yadio EUR']);
    });

    it('loads the latest currency when it changes again during the second request', async () => {
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        store.getFiatRates();
        await flush();
        change({ fiat: 'EUR' });
        store.getFiatRates();
        await flush();
        await answer(0);

        change({ fiat: 'GBP' });
        store.getFiatRates();
        await flush();
        await answer(1);
        await answer(2);

        expect(requested()).toEqual(['yadio USD', 'yadio EUR', 'yadio GBP']);
        expect(store.hasUsableRate).toBe(true);
        expect(store.loading).toBe(false);
    });

    it('does not load again after the settings changed back', async () => {
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        store.getFiatRates();
        await flush();
        change({ fiat: 'EUR' });
        store.getFiatRates();
        change({ fiat: 'USD' });
        await flush();

        await answer(0);

        expect(requested()).toEqual(['yadio USD']);
    });
});

describe('FiatStore.getFiatRates from Yadio when rates are already loaded', () => {
    it('keeps one row when the same currency loads again', async () => {
        const { store } = newStore({ fiat: 'USD', fiatRatesSource: 'Yadio' });
        store.getFiatRates();
        await flush();
        await answer(0);

        store.getFiatRates();
        await flush();
        await answer(1, 110000);

        expect(requested()).toEqual(['yadio USD', 'yadio USD']);
        expect(codes(store)).toEqual(['USD']);
        expect(store.fiatRates![0].rate).toBe(110000);
    });

    it('adds no row when the request for a new currency fails', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        store.getFiatRates();
        await flush();
        await answer(0);

        change({ fiat: 'EUR' });
        store.getFiatRates();
        await flush();
        requests[1].fail();
        await flush();

        expect(requested()).toEqual(['yadio USD', 'yadio EUR']);
        expect(store.fiatRates).toHaveLength(1);
        expect(codes(store)).toEqual(['USD']);
        expect(store.loading).toBe(false);
    });

    it('replaces the row of the fetched currency when the settings object is changed in place', async () => {
        const { store, changeInPlace } = newStore({
            fiat: 'USD',
            fiatRatesSource: 'Yadio'
        });
        store.getFiatRates();
        await flush();
        await answer(0);

        store.getFiatRates();
        await flush();
        changeInPlace({ fiat: 'EUR' });
        await answer(1, 110000);
        await answer(2);

        expect(requested()).toEqual(['yadio USD', 'yadio USD', 'yadio EUR']);
        expect(codes(store)).toEqual(['USD', 'EUR']);
        expect(store.fiatRates![0].rate).toBe(110000);
    });
});

describe('FiatStore.getFiatRates when the first load after a source switch fails', () => {
    it.each([
        ['Zeus', 'Yadio'],
        ['Yadio', 'Zeus']
    ])('leaves the rates unset from %s to %s', async (from, to) => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { store, change } = newStore({
            fiat: 'USD',
            fiatRatesSource: from
        });
        store.getFiatRates();
        await flush();
        await answer(0);
        expect(store.hasUsableRate).toBe(true);

        change({ fiatRatesSource: to });
        store.getFiatRates();
        await flush();
        requests[1].fail();
        await flush();

        expect(store.fiatRates).toBeUndefined();
        expect(store.loading).toBe(false);
    });
});
