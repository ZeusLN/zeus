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

describe('OffersStore', () => {
    let store: OffersStore;

    beforeEach(() => {
        jest.clearAllMocks();
        store = new OffersStore();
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
});
