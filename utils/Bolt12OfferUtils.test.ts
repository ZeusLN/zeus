import Long from 'long';
import type { DecodedOffer } from '../ldknode/LdkNodeInjection';

import {
    buildLndCreateOfferRequest,
    extractOfferDescription,
    getOfferPayBlockers,
    listAllOffers,
    LND_LIST_OFFERS_PAGE_SIZE,
    lndOfferHashToHex,
    normalizeLndCreateOfferResponse,
    normalizeLndDecodeOfferResponse,
    normalizeLndListOffersResponse,
    normalizeLndOffer
} from './Bolt12OfferUtils';

const NOW = 1_800_000_000;

const offer = (overrides: Partial<DecodedOffer> = {}): DecodedOffer => ({
    offerId: 'offer-id',
    isExpired: false,
    expectsQuantity: false,
    ...overrides
});

describe('getOfferPayBlockers', () => {
    it('allows an amountless, unexpired offer', () => {
        const result = getOfferPayBlockers(offer(), '1000', NOW);
        expect(result).toEqual({
            isExpired: false,
            isFiatDenominated: false,
            expectsQuantity: false,
            isUnderpaying: false,
            isMissingAmount: false,
            offerAmountSats: undefined,
            cannotPay: false
        });
    });

    it('blocks when the native decode flagged the offer as expired', () => {
        const result = getOfferPayBlockers(
            offer({ isExpired: true }),
            '1000',
            NOW
        );
        expect(result.isExpired).toBe(true);
        expect(result.cannotPay).toBe(true);
    });

    it('blocks an offer that expired after it was decoded', () => {
        const result = getOfferPayBlockers(
            offer({ isExpired: false, absoluteExpirySeconds: NOW - 1 }),
            '1000',
            NOW
        );
        expect(result.isExpired).toBe(true);
        expect(result.cannotPay).toBe(true);
    });

    it('blocks at the exact expiry second', () => {
        const result = getOfferPayBlockers(
            offer({ absoluteExpirySeconds: NOW }),
            '1000',
            NOW
        );
        expect(result.cannotPay).toBe(true);
    });

    it('allows an offer whose expiry is still in the future', () => {
        const result = getOfferPayBlockers(
            offer({ absoluteExpirySeconds: NOW + 60 }),
            '1000',
            NOW
        );
        expect(result.isExpired).toBe(false);
        expect(result.cannotPay).toBe(false);
    });

    it('defaults to the current time', () => {
        const past = Math.floor(Date.now() / 1000) - 10;
        expect(
            getOfferPayBlockers(offer({ absoluteExpirySeconds: past }), '1000')
                .cannotPay
        ).toBe(true);
    });

    it('blocks a currency-denominated offer', () => {
        const result = getOfferPayBlockers(
            offer({
                amountType: 'currency',
                iso4217Code: 'USD',
                currencyAmount: 250
            }),
            '1000',
            NOW
        );
        expect(result.isFiatDenominated).toBe(true);
        expect(result.offerAmountSats).toBeUndefined();
        expect(result.cannotPay).toBe(true);
    });

    it('blocks an offer that expects a quantity', () => {
        const result = getOfferPayBlockers(
            offer({ expectsQuantity: true }),
            '1000',
            NOW
        );
        expect(result.expectsQuantity).toBe(true);
        expect(result.cannotPay).toBe(true);
    });

    it('blocks an amount below the offer amount', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
            '2999',
            NOW
        );
        expect(result.isUnderpaying).toBe(true);
        expect(result.offerAmountSats).toBe(3000);
        expect(result.cannotPay).toBe(true);
    });

    it('allows an amount equal to the offer amount', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
            3000,
            NOW
        );
        expect(result.isUnderpaying).toBe(false);
        expect(result.cannotPay).toBe(false);
    });

    it('rounds a sub-sat offer amount up for display and still blocks underpaying', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_500 }),
            '3000',
            NOW
        );
        expect(result.offerAmountSats).toBe(3001);
        expect(result.isUnderpaying).toBe(true);
        expect(
            getOfferPayBlockers(
                offer({ amountType: 'bitcoin', amountMsats: 3_000_500 }),
                '3001',
                NOW
            ).cannotPay
        ).toBe(false);
    });

    // ldk-node accepts Some(0) for an amountless offer (#4972), so a zero
    // or unparseable amount has to be blocked here
    it.each([
        ['the string zero', '0'],
        ['the number zero', 0],
        ['an empty string', ''],
        ['a negative amount', '-5'],
        ['a non-numeric amount', 'abc'],
        ['Infinity', 'Infinity'],
        ['an overflowing exponent', '1e309'],
        ['an amount overflowing millisats', '1e306']
    ] as const)('blocks an amountless offer with %s', (_label, satAmount) => {
        const result = getOfferPayBlockers(offer(), satAmount, NOW);
        expect(result.isMissingAmount).toBe(true);
        expect(result.isUnderpaying).toBe(false);
        expect(result.cannotPay).toBe(true);
    });

    it('allows an amountless offer with a positive amount', () => {
        const result = getOfferPayBlockers(offer(), '1', NOW);
        expect(result.isMissingAmount).toBe(false);
        expect(result.cannotPay).toBe(false);
    });

    it('reports a zero amount on a fixed-amount offer as underpaying only', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
            '0',
            NOW
        );
        expect(result.isUnderpaying).toBe(true);
        expect(result.isMissingAmount).toBe(false);
        expect(result.cannotPay).toBe(true);
    });

    it.each([
        ['non-numeric', 'abc'],
        ['non-finite', 'Infinity']
    ] as const)(
        'blocks a %s amount on a fixed-amount offer',
        (_label, satAmount) => {
            const result = getOfferPayBlockers(
                offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
                satAmount,
                NOW
            );
            expect(result.isMissingAmount).toBe(true);
            expect(result.cannotPay).toBe(true);
        }
    );
});

// Encode raw TLV bytes as a checksumless BOLT 12 offer (lno1...)
const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const encodeBolt12Offer = (tlvBytes: Uint8Array): string => {
    let acc = 0;
    let bits = 0;
    let out = 'lno1';
    for (const b of tlvBytes) {
        acc = (acc << 8) | b;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            out += BECH32_CHARSET[(acc >> bits) & 31];
        }
    }
    if (bits > 0) {
        out += BECH32_CHARSET[(acc << (5 - bits)) & 31];
    }
    return out;
};

const tlvRecord = (type: number, value: Uint8Array): number[] => [
    type,
    value.length,
    ...value
];

describe('extractOfferDescription', () => {
    it('extracts TLV type 10 UTF-8 description from a BOLT 12 offer', () => {
        const descBytes = Uint8Array.from(Buffer.from('Coffee ☕', 'utf8'));
        const offerStr = encodeBolt12Offer(
            new Uint8Array([
                ...tlvRecord(8, new Uint8Array([0x01, 0x02])), // offer_amount
                ...tlvRecord(10, descBytes), // offer_description
                ...tlvRecord(22, new Uint8Array(33).fill(0x02)) // offer_issuer_id
            ])
        );

        expect(extractOfferDescription(offerStr)).toBe('Coffee ☕');
    });

    it('handles uppercase offers and BOLT 12 + line continuations', () => {
        const descBytes = Uint8Array.from(Buffer.from('alice@twelve.cash'));
        const offerStr = encodeBolt12Offer(
            new Uint8Array(tlvRecord(10, descBytes))
        );
        const split = `${offerStr.slice(0, 10)}+\n  ${offerStr.slice(10)}`;

        expect(extractOfferDescription(split)).toBe('alice@twelve.cash');
        expect(extractOfferDescription(offerStr.toUpperCase())).toBe(
            'alice@twelve.cash'
        );
    });

    it('returns undefined when the offer has no description TLV or is malformed', () => {
        const noDesc = encodeBolt12Offer(
            new Uint8Array(tlvRecord(22, new Uint8Array(33).fill(0x02)))
        );
        expect(extractOfferDescription(noDesc)).toBeUndefined();
        expect(extractOfferDescription('lnbc1notanoffer')).toBeUndefined();
        expect(extractOfferDescription('lno1MixedCase')).toBeUndefined();
        expect(extractOfferDescription('lno1!!!')).toBeUndefined();
        expect(extractOfferDescription('')).toBeUndefined();
    });
});

describe('lndOfferHashToHex', () => {
    const HASH_HEX = 'ab'.repeat(32);
    const HASH_BYTES = Uint8Array.from(Buffer.from(HASH_HEX, 'hex'));
    const HASH_B64 = Buffer.from(HASH_HEX, 'hex').toString('base64');

    it('normalizes Uint8Array, base64, Buffer-like objects, and hex', () => {
        expect(lndOfferHashToHex(HASH_BYTES)).toBe(HASH_HEX);
        expect(lndOfferHashToHex(HASH_B64)).toBe(HASH_HEX);
        expect(lndOfferHashToHex({ data: Array.from(HASH_BYTES) })).toBe(
            HASH_HEX
        );
        expect(lndOfferHashToHex(HASH_HEX.toUpperCase())).toBe(HASH_HEX);
        expect(lndOfferHashToHex(undefined)).toBe('');
    });
});

describe('LND offer request/response helpers', () => {
    const HASH_HEX = 'cd'.repeat(32);
    const HASH_B64 = Buffer.from(HASH_HEX, 'hex').toString('base64');
    const OFFER_WITH_DESC = encodeBolt12Offer(
        new Uint8Array(tlvRecord(10, Uint8Array.from(Buffer.from('Tips'))))
    );

    it('builds a CreateOfferRequest keeping only set LND fields', () => {
        expect(
            buildLndCreateOfferRequest({
                description: 'Donation',
                amount_msat: 5000,
                absolute_expiry: 1_900_000_000,
                quantity_max: 0,
                public_node_id: true
            })
        ).toEqual({
            description: 'Donation',
            amount_msat: 5000,
            absolute_expiry: 1_900_000_000,
            quantity_max: 0,
            public_node_id: true
        });
        expect(buildLndCreateOfferRequest({})).toEqual({});
    });

    it('normalizes CreateOfferResponse', () => {
        expect(
            normalizeLndCreateOfferResponse(
                { offer: OFFER_WITH_DESC, offer_hash: HASH_B64 },
                'Tips'
            )
        ).toEqual({
            bolt12: OFFER_WITH_DESC,
            offer_id: HASH_HEX,
            description: 'Tips',
            active: true
        });
    });

    it('normalizes ListOffersResponse with active flag and extracted description', () => {
        expect(
            normalizeLndListOffersResponse({
                offers: [
                    {
                        index: Long.fromNumber(3, true),
                        offer: OFFER_WITH_DESC,
                        offer_hash: Uint8Array.from(
                            Buffer.from(HASH_HEX, 'hex')
                        ),
                        disabled: false,
                        creation_date: Long.fromNumber(1_766_000_000)
                    },
                    {
                        index: '4',
                        offer: OFFER_WITH_DESC,
                        offer_hash: HASH_B64,
                        disabled: true,
                        creation_date: '1766000100'
                    }
                ],
                last_index_offset: '4'
            })
        ).toEqual({
            offers: [
                {
                    offer_id: HASH_HEX,
                    bolt12: OFFER_WITH_DESC,
                    active: true,
                    description: 'Tips',
                    creation_date: 1_766_000_000,
                    index: 3
                },
                {
                    offer_id: HASH_HEX,
                    bolt12: OFFER_WITH_DESC,
                    active: false,
                    description: 'Tips',
                    creation_date: 1_766_000_100,
                    index: 4
                }
            ],
            last_index_offset: 4
        });
    });

    it('normalizes DecodeOfferResponse for bitcoin and currency offers', () => {
        expect(
            normalizeLndDecodeOfferResponse(
                {
                    offer_hash: HASH_B64,
                    description: 'Espresso',
                    amount: '250000',
                    issuer: 'Cafe',
                    absolute_expiry: String(NOW + 60),
                    quantity_max: '5',
                    chains: ['00'.repeat(32)],
                    currency: ''
                },
                NOW
            )
        ).toEqual({
            offerId: HASH_HEX,
            offer_hash: HASH_HEX,
            description: 'Espresso',
            issuer: 'Cafe',
            amountType: 'bitcoin',
            amountMsats: 250000,
            iso4217Code: undefined,
            currencyAmount: undefined,
            absoluteExpirySeconds: NOW + 60,
            isExpired: false,
            expectsQuantity: true,
            chains: ['00'.repeat(32)],
            currency: undefined
        });

        const expiredUsd = normalizeLndDecodeOfferResponse(
            {
                offer_hash: HASH_B64,
                description: 'Latte',
                amount: Long.fromNumber(500, true),
                currency: 'USD',
                absolute_expiry: Long.fromNumber(NOW - 1, true)
            },
            NOW
        );
        expect(expiredUsd.amountType).toBe('currency');
        expect(expiredUsd.iso4217Code).toBe('USD');
        expect(expiredUsd.currencyAmount).toBe(500);
        expect(expiredUsd.isExpired).toBe(true);
        expect(expiredUsd.expectsQuantity).toBe(false);
    });

    it('normalizes a single offer with missing fields safely', () => {
        expect(normalizeLndOffer({})).toEqual({
            offer_id: '',
            bolt12: '',
            active: true,
            description: ''
        });
    });
});

describe('listAllOffers', () => {
    const makeOffer = (index: number) => ({
        offer_id: `offer-${index}`,
        bolt12: `lno1offer${index}`,
        active: true,
        description: `Offer ${index}`,
        index
    });

    it('paginates across more than 100 offers following last_index_offset', async () => {
        const all = Array.from({ length: 101 }, (_, i) => makeOffer(i + 1));
        const fetchPage = jest.fn(async (params?: any) => {
            const offset = params?.index_offset ?? 0;
            const limit = params?.num_max_offers ?? LND_LIST_OFFERS_PAGE_SIZE;
            const slice = all.filter((o) => o.index > offset).slice(0, limit);
            return {
                offers: slice,
                last_index_offset: slice.length
                    ? slice[slice.length - 1].index
                    : 0
            };
        });

        const result = await listAllOffers(fetchPage);

        expect(result).toHaveLength(101);
        expect(result[0].offer_id).toBe('offer-1');
        expect(result[100].offer_id).toBe('offer-101');
        expect(fetchPage).toHaveBeenCalledTimes(2);
        expect(fetchPage).toHaveBeenNthCalledWith(1, { num_max_offers: 100 });
        expect(fetchPage).toHaveBeenNthCalledWith(2, {
            index_offset: 100,
            num_max_offers: 100
        });
    });

    it('stops after an empty page on an exact multiple of pageSize', async () => {
        const all = Array.from({ length: 200 }, (_, i) => makeOffer(i + 1));
        const fetchPage = jest.fn(async (params?: any) => {
            const offset = params?.index_offset ?? 0;
            const limit = params?.num_max_offers ?? LND_LIST_OFFERS_PAGE_SIZE;
            const slice = all.filter((o) => o.index > offset).slice(0, limit);
            return {
                offers: slice,
                last_index_offset: slice.length
                    ? slice[slice.length - 1].index
                    : 0
            };
        });

        const result = await listAllOffers(fetchPage);

        expect(result).toHaveLength(200);
        expect(fetchPage).toHaveBeenCalledTimes(3);
    });

    it('makes a single request when fewer than pageSize offers are returned', async () => {
        const fetchPage = jest.fn(async () => ({
            offers: [makeOffer(1), makeOffer(2)],
            last_index_offset: 2
        }));

        const result = await listAllOffers(fetchPage);

        expect(result).toHaveLength(2);
        expect(fetchPage).toHaveBeenCalledTimes(1);
    });

    it('preserves single-call behavior for non-paginated backends without last_index_offset', async () => {
        const all = Array.from({ length: 120 }, (_, i) => makeOffer(i + 1));
        const fetchPage = jest.fn(async () => ({ offers: all }));

        const result = await listAllOffers(fetchPage);

        expect(result).toHaveLength(120);
        expect(fetchPage).toHaveBeenCalledTimes(1);
    });

    it('stops when last_index_offset stops advancing and deduplicates offer_id', async () => {
        const page = Array.from({ length: 100 }, (_, i) => makeOffer(i + 1));
        const fetchPage = jest.fn(async () => ({
            offers: page,
            last_index_offset: 100
        }));

        const result = await listAllOffers(fetchPage);

        expect(result).toHaveLength(100);
        expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it('stops early once stopWhen matches an offer', async () => {
        const all = Array.from({ length: 250 }, (_, i) => makeOffer(i + 1));
        const fetchPage = jest.fn(async (params?: any) => {
            const offset = params?.index_offset ?? 0;
            const limit = params?.num_max_offers ?? LND_LIST_OFFERS_PAGE_SIZE;
            const slice = all.filter((o) => o.index > offset).slice(0, limit);
            return {
                offers: slice,
                last_index_offset: slice.length
                    ? slice[slice.length - 1].index
                    : 0
            };
        });

        const result = await listAllOffers(fetchPage, {
            stopWhen: (offer) => offer.offer_id === 'offer-101'
        });

        expect(result).toHaveLength(200);
        expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it('stops before fetching subsequent pages when shouldContinue returns false', async () => {
        let active = true;
        const page1 = Array.from({ length: 100 }, (_, i) => makeOffer(i + 1));
        const fetchPage = jest.fn(async (params?: any) => {
            if (!params?.index_offset) {
                active = false;
                return { offers: page1, last_index_offset: 100 };
            }
            return { offers: [makeOffer(101)], last_index_offset: 101 };
        });

        const result = await listAllOffers(fetchPage, {
            shouldContinue: () => active
        });

        expect(fetchPage).toHaveBeenCalledTimes(1);
        expect(result).toEqual([]);
    });

    it('returns an empty array when the backend returns false or nullish', async () => {
        expect(await listAllOffers(async () => false)).toEqual([]);
        expect(await listAllOffers(async () => undefined)).toEqual([]);
    });
});
