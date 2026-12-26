import OffersStore from './OffersStore';
import BackendUtils from '../utils/BackendUtils';

jest.mock('../utils/LocaleUtils');

jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        listOffers: jest.fn(),
        createOffer: jest.fn(),
        disableOffer: jest.fn(),
        enableOffer: jest.fn()
    }
}));

const listOffersMock = BackendUtils.listOffers as jest.Mock;
const createOfferMock = BackendUtils.createOffer as jest.Mock;
const disableOfferMock = BackendUtils.disableOffer as jest.Mock;
const enableOfferMock = BackendUtils.enableOffer as jest.Mock;

const makeDeferred = <T = any>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: any) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const makeSettingsStore = () => {
    const mock = {
        connectionSeq: 0,
        switchWallet() {
            mock.connectionSeq += 1;
        },
        getConnectionGuard() {
            const seq = mock.connectionSeq;
            return () => mock.connectionSeq === seq;
        }
    };
    return mock;
};

describe('OffersStore', () => {
    let store: OffersStore;
    let settingsStore: ReturnType<typeof makeSettingsStore>;

    beforeEach(() => {
        jest.clearAllMocks();
        settingsStore = makeSettingsStore();
        store = new OffersStore(settingsStore as any);
    });

    it('loads offers and clears error state on success', async () => {
        const offers = [{ offer_id: 'abc', bolt12: 'lno1abc', active: true }];
        listOffersMock.mockResolvedValueOnce({ offers });

        await store.listOffers();

        expect(store.offers).toEqual(offers);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
        expect(store.loading).toBe(false);
    });

    it('paginates across more than 100 offers via last_index_offset', async () => {
        const allOffers = Array.from({ length: 101 }, (_, i) => ({
            offer_id: `offer-${i + 1}`,
            bolt12: `lno1offer${i + 1}`,
            active: true,
            index: i + 1
        }));
        listOffersMock.mockImplementation(async (params?: any) => {
            const offset = params?.index_offset ?? 0;
            const limit = params?.num_max_offers ?? 100;
            const page = allOffers
                .filter((offer) => offer.index > offset)
                .slice(0, limit);
            return {
                offers: page,
                last_index_offset: page.length ? page[page.length - 1].index : 0
            };
        });

        await store.listOffers();

        expect(store.offers).toHaveLength(101);
        expect(store.offers[100].offer_id).toBe('offer-101');
        expect(listOffersMock).toHaveBeenCalledTimes(2);
        expect(listOffersMock).toHaveBeenNthCalledWith(1, {
            num_max_offers: 100
        });
        expect(listOffersMock).toHaveBeenNthCalledWith(2, {
            index_offset: 100,
            num_max_offers: 100
        });
        expect(store.error).toBe(false);
        expect(store.loading).toBe(false);
    });

    it('stops pagination and ignores stale results on wallet switch between pages', async () => {
        const walletAPage1 = Array.from({ length: 100 }, (_, i) => ({
            offer_id: `wallet-a-offer-${i + 1}`,
            bolt12: `lno1a${i + 1}`,
            active: true,
            index: i + 1
        }));
        const walletBOffer = {
            offer_id: 'wallet-b-offer-1',
            bolt12: 'lno1b1',
            active: true,
            index: 1
        };

        const firstPageDeferred = makeDeferred();
        let activeWallet: 'A' | 'B' = 'A';

        listOffersMock.mockImplementation((params?: any) => {
            if (activeWallet === 'A' && !params?.index_offset) {
                return firstPageDeferred.promise;
            }
            if (activeWallet === 'B') {
                return Promise.resolve({
                    offers: [walletBOffer],
                    last_index_offset: 1
                });
            }
            return Promise.resolve({ offers: [], last_index_offset: 0 });
        });

        const walletAList = store.listOffers();
        expect(listOffersMock).toHaveBeenCalledTimes(1);

        // User switches from wallet A to wallet B while page 1 is pending
        activeWallet = 'B';
        settingsStore.switchWallet();

        firstPageDeferred.resolve({
            offers: walletAPage1,
            last_index_offset: 100
        });
        await walletAList;

        // Must not fetch page 2 against wallet B or commit wallet A offers
        expect(listOffersMock).toHaveBeenCalledTimes(1);
        expect(store.offers).toEqual([]);
        expect(store.error).toBe(false);
        expect(store.loading).toBe(false);

        // Listing on wallet B returns only wallet B's offer
        await store.listOffers();
        expect(listOffersMock).toHaveBeenCalledTimes(2);
        expect(listOffersMock).toHaveBeenNthCalledWith(2, {
            num_max_offers: 100
        });
        expect(store.offers).toEqual([walletBOffer]);
        expect(store.loading).toBe(false);
    });

    it('clears loading without setting error when an invalidated listOffers rejects after wallet switch', async () => {
        const deferred = makeDeferred();
        listOffersMock.mockImplementationOnce(() => deferred.promise);

        const walletAList = store.listOffers();
        expect(store.loading).toBe(true);

        settingsStore.switchWallet();

        deferred.reject(new Error('connection closed'));
        await walletAList;

        expect(store.loading).toBe(false);
        expect(store.offers).toEqual([]);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
    });

    it('keeps loading true when an invalidated listOffers settles while a newer createOffer is in flight', async () => {
        const listDeferred = makeDeferred();
        const createDeferred = makeDeferred();
        listOffersMock.mockImplementationOnce(() => listDeferred.promise);
        createOfferMock.mockImplementationOnce(() => createDeferred.promise);

        const walletAList = store.listOffers();
        settingsStore.switchWallet();

        const walletBCreate = store.createOffer({ description: 'Coffee' });
        expect(store.loading).toBe(true);

        listDeferred.resolve({
            offers: [{ offer_id: 'stale', bolt12: 'lno1stale', active: true }]
        });
        await walletAList;

        expect(store.loading).toBe(true);
        expect(store.offers).toEqual([]);

        const created = {
            offer_id: 'fresh',
            bolt12: 'lno1fresh',
            active: true
        };
        createDeferred.resolve(created);
        expect(await walletBCreate).toEqual(created);
        expect(store.loading).toBe(false);
    });

    it('keeps loading true when an older createOffer settles while a newer listOffers is in flight', async () => {
        const createDeferred = makeDeferred();
        const listDeferred = makeDeferred();
        createOfferMock.mockImplementationOnce(() => createDeferred.promise);
        listOffersMock.mockImplementationOnce(() => listDeferred.promise);

        const createPromise = store.createOffer({ description: 'Coffee' });
        const listPromise = store.listOffers();

        createDeferred.resolve({
            offer_id: 'created',
            bolt12: 'lno1created',
            active: true
        });
        await createPromise;

        expect(store.loading).toBe(true);

        const freshOffers = [
            { offer_id: 'created', bolt12: 'lno1created', active: true }
        ];
        listDeferred.resolve({ offers: freshOffers });
        await listPromise;

        expect(store.loading).toBe(false);
        expect(store.offers).toEqual(freshOffers);
    });

    it('ignores an older refresh resolving after a newer refresh succeeds', async () => {
        const firstDeferred = makeDeferred();
        const secondDeferred = makeDeferred();
        listOffersMock
            .mockImplementationOnce(() => firstDeferred.promise)
            .mockImplementationOnce(() => secondDeferred.promise);

        const older = store.listOffers();
        const newer = store.listOffers();

        const freshOffers = [
            { offer_id: 'fresh', bolt12: 'lno1fresh', active: true }
        ];
        secondDeferred.resolve({ offers: freshOffers });
        await newer;

        expect(store.offers).toEqual(freshOffers);
        expect(store.loading).toBe(false);

        // Older refresh resolves later with a full page that would otherwise paginate
        firstDeferred.resolve({
            offers: Array.from({ length: 100 }, (_, i) => ({
                offer_id: `stale-${i + 1}`,
                bolt12: `lno1stale${i + 1}`,
                active: true,
                index: i + 1
            })),
            last_index_offset: 100
        });
        await older;

        expect(listOffersMock).toHaveBeenCalledTimes(2);
        expect(store.offers).toEqual(freshOffers);
        expect(store.error).toBe(false);
        expect(store.loading).toBe(false);
    });

    it('ignores an older refresh rejecting after a newer refresh succeeds', async () => {
        const firstDeferred = makeDeferred();
        const secondDeferred = makeDeferred();
        listOffersMock
            .mockImplementationOnce(() => firstDeferred.promise)
            .mockImplementationOnce(() => secondDeferred.promise);

        const older = store.listOffers();
        const newer = store.listOffers();

        const freshOffers = [
            { offer_id: 'fresh', bolt12: 'lno1fresh', active: true }
        ];
        secondDeferred.resolve({ offers: freshOffers });
        await newer;

        firstDeferred.reject(new Error('stale network timeout'));
        await older;

        expect(store.offers).toEqual(freshOffers);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
        expect(store.loading).toBe(false);
    });

    it('keeps loading true when an older refresh settles while a newer refresh is still in flight', async () => {
        const firstDeferred = makeDeferred();
        const secondDeferred = makeDeferred();
        listOffersMock
            .mockImplementationOnce(() => firstDeferred.promise)
            .mockImplementationOnce(() => secondDeferred.promise);

        const older = store.listOffers();
        const newer = store.listOffers();

        firstDeferred.resolve({
            offers: [{ offer_id: 'stale', bolt12: 'lno1stale', active: true }]
        });
        await older;

        expect(store.loading).toBe(true);
        expect(store.offers).toEqual([]);

        const freshOffers = [
            { offer_id: 'fresh', bolt12: 'lno1fresh', active: true }
        ];
        secondDeferred.resolve({ offers: freshOffers });
        await newer;

        expect(store.loading).toBe(false);
        expect(store.offers).toEqual(freshOffers);
    });

    it('captures error_msg when listOffers fails (e.g. LND without --protocol.bolt12-offers)', async () => {
        listOffersMock.mockRejectedValueOnce(
            new Error(
                'BOLT 12 offers are disabled: start lnd with --protocol.bolt12-offers and --db.use-native-sql'
            )
        );

        await store.listOffers();

        expect(store.offers).toEqual([]);
        expect(store.error).toBe(true);
        expect(store.error_msg).toContain('protocol.bolt12-offers');
        expect(store.loading).toBe(false);
    });

    it('disables and enables an offer', async () => {
        disableOfferMock.mockResolvedValueOnce({
            offer_id: 'abc',
            active: false
        });
        expect(await store.disableOffer('abc')).toEqual({
            offer_id: 'abc',
            active: false
        });
        expect(disableOfferMock).toHaveBeenCalledWith({ offer_id: 'abc' });

        enableOfferMock.mockResolvedValueOnce({
            offer_id: 'abc',
            active: true
        });
        expect(await store.enableOffer('abc')).toEqual({
            offer_id: 'abc',
            active: true
        });
        expect(enableOfferMock).toHaveBeenCalledWith({ offer_id: 'abc' });
    });

    it('records error_msg when enableOffer fails', async () => {
        enableOfferMock.mockRejectedValueOnce(new Error('offer not found'));

        const res = await store.enableOffer('missing');

        expect(res).toBeUndefined();
        expect(store.error).toBe(true);
        expect(store.error_msg).toContain('offer not found');
        expect(store.loading).toBe(false);
    });

    it('creates an offer and forwards the payload', async () => {
        const created = {
            offer_id: 'def',
            bolt12: 'lno1def',
            active: true
        };
        createOfferMock.mockResolvedValueOnce(created);

        const res = await store.createOffer({ description: 'Coffee' });

        expect(res).toEqual(created);
        expect(createOfferMock).toHaveBeenCalledWith({ description: 'Coffee' });
        expect(store.loading).toBe(false);
    });

    describe.each([
        {
            name: 'createOffer',
            mock: createOfferMock,
            invoke: (s: OffersStore) => s.createOffer({ description: 'Coffee' })
        },
        {
            name: 'disableOffer',
            mock: disableOfferMock,
            invoke: (s: OffersStore) => s.disableOffer('offer-a')
        },
        {
            name: 'enableOffer',
            mock: enableOfferMock,
            invoke: (s: OffersStore) => s.enableOffer('offer-a')
        }
    ])('stale $name error guards', ({ mock, invoke }) => {
        let consoleErrorSpy: jest.SpyInstance;

        beforeEach(() => {
            consoleErrorSpy = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
        });

        afterEach(() => {
            consoleErrorSpy.mockRestore();
        });

        it('ignores rejection after wallet switch and wallet B listOffers success', async () => {
            const mutationDeferred = makeDeferred();
            mock.mockImplementationOnce(() => mutationDeferred.promise);

            const walletBOffer = {
                offer_id: 'wallet-b-offer-1',
                bolt12: 'lno1b1',
                active: true
            };
            listOffersMock.mockResolvedValueOnce({ offers: [walletBOffer] });

            const walletAMutation = invoke(store);
            expect(store.loading).toBe(true);

            settingsStore.switchWallet();
            await store.listOffers();

            expect(store.offers).toEqual([walletBOffer]);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
            expect(store.loading).toBe(false);

            mutationDeferred.reject(new Error('wallet A request failed'));
            expect(await walletAMutation).toBeUndefined();

            expect(store.offers).toEqual([walletBOffer]);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
            expect(store.loading).toBe(false);
        });

        it('clears loading without setting error when invalidated by wallet switch with no replacement operation', async () => {
            const mutationDeferred = makeDeferred();
            mock.mockImplementationOnce(() => mutationDeferred.promise);

            const walletAMutation = invoke(store);
            expect(store.loading).toBe(true);

            settingsStore.switchWallet();

            mutationDeferred.reject(new Error('connection closed'));
            expect(await walletAMutation).toBeUndefined();

            expect(store.loading).toBe(false);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
        });

        it('ignores rejection after a newer operation succeeds on the same wallet', async () => {
            const mutationDeferred = makeDeferred();
            mock.mockImplementationOnce(() => mutationDeferred.promise);

            const freshOffers = [
                { offer_id: 'fresh', bolt12: 'lno1fresh', active: true }
            ];
            listOffersMock.mockResolvedValueOnce({ offers: freshOffers });

            const olderMutation = invoke(store);
            await store.listOffers();

            expect(store.offers).toEqual(freshOffers);
            expect(store.loading).toBe(false);

            mutationDeferred.reject(new Error('stale mutation failure'));
            expect(await olderMutation).toBeUndefined();

            expect(store.offers).toEqual(freshOffers);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
            expect(store.loading).toBe(false);
        });
    });

    it('ignores an older listOffers rejection after a newer createOffer succeeds on the same wallet', async () => {
        const listDeferred = makeDeferred();
        const createDeferred = makeDeferred();
        listOffersMock.mockImplementationOnce(() => listDeferred.promise);
        createOfferMock.mockImplementationOnce(() => createDeferred.promise);

        const olderList = store.listOffers();
        const newerCreate = store.createOffer({ description: 'Coffee' });

        const created = {
            offer_id: 'created',
            bolt12: 'lno1created',
            active: true
        };
        createDeferred.resolve(created);
        expect(await newerCreate).toEqual(created);
        expect(store.error).toBe(false);
        expect(store.loading).toBe(false);

        listDeferred.reject(new Error('stale listOffers failure'));
        await olderList;

        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
        expect(store.loading).toBe(false);
    });
});
