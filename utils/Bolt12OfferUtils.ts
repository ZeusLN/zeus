import type { DecodedOffer } from '../ldknode/LdkNodeInjection';
import Base64Utils from './Base64Utils';

export interface OfferPayBlockers {
    isExpired: boolean;
    isFiatDenominated: boolean;
    expectsQuantity: boolean;
    isUnderpaying: boolean;
    isMissingAmount: boolean;
    offerAmountSats?: number;
    cannotPay: boolean;
}

export interface LndCreateOfferParams {
    description?: string;
    amount_msat?: number | string;
    absolute_expiry?: number | string;
    quantity_max?: number | string;
    public_node_id?: boolean;
    blinded_path_config?: any;
}

export interface NormalizedLndOffer {
    offer_id: string;
    bolt12: string;
    active: boolean;
    description: string;
    creation_date?: number;
    index?: number;
}

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const OFFER_DESCRIPTION_TLV_TYPE = 10;

const readBigSize = (
    bytes: Uint8Array,
    offset: number
): { value: number; nextOffset: number } | null => {
    if (offset >= bytes.length) return null;
    const first = bytes[offset];
    if (first < 0xfd) {
        return { value: first, nextOffset: offset + 1 };
    }
    if (first === 0xfd) {
        if (offset + 3 > bytes.length) return null;
        return {
            value: (bytes[offset + 1] << 8) | bytes[offset + 2],
            nextOffset: offset + 3
        };
    }
    if (first === 0xfe) {
        if (offset + 5 > bytes.length) return null;
        const value =
            ((bytes[offset + 1] << 24) >>> 0) +
            ((bytes[offset + 2] << 16) |
                (bytes[offset + 3] << 8) |
                bytes[offset + 4]);
        return { value, nextOffset: offset + 5 };
    }
    if (offset + 9 > bytes.length) return null;
    let value = 0;
    for (let i = 1; i <= 8; i++) {
        value = value * 256 + bytes[offset + i];
    }
    if (!Number.isSafeInteger(value)) return null;
    return { value, nextOffset: offset + 9 };
};

/**
 * Extracts the UTF-8 description (TLV type 10) from a BOLT 12 offer string
 * (lno1...). LND's ListOffers RPC returns only the encoded offer string, hash,
 * status, and timestamps; decoding locally avoids extra DecodeOffer round trips.
 */
export const extractOfferDescription = (offer?: string): string | undefined => {
    if (!offer || typeof offer !== 'string') return undefined;
    // BOLT 12 allows '+' followed by optional whitespace to split long strings
    const cleaned = offer.trim().replace(/\+\s*/g, '');
    const lower = cleaned.toLowerCase();
    // Mixed case is invalid in bech32
    if (cleaned !== lower && cleaned !== cleaned.toUpperCase()) {
        return undefined;
    }
    if (!lower.startsWith('lno1')) return undefined;
    const dataPart = lower.slice(4);
    if (!dataPart.length) return undefined;

    // Convert 5-bit bech32 words (no checksum in BOLT 12) to 8-bit bytes
    const bytes: number[] = [];
    let acc = 0;
    let bits = 0;
    for (let i = 0; i < dataPart.length; i++) {
        const val = BECH32_CHARSET.indexOf(dataPart[i]);
        if (val === -1) return undefined;
        acc = (acc << 5) | val;
        bits += 5;
        while (bits >= 8) {
            bits -= 8;
            bytes.push((acc >> bits) & 0xff);
        }
    }
    // Trailing padding bits must be zero and fewer than 5 bits
    if (bits >= 5 || (acc & ((1 << bits) - 1)) !== 0) {
        return undefined;
    }

    const buf = new Uint8Array(bytes);
    let offset = 0;
    while (offset < buf.length) {
        const typeRes = readBigSize(buf, offset);
        if (!typeRes) return undefined;
        const lenRes = readBigSize(buf, typeRes.nextOffset);
        if (!lenRes) return undefined;
        const valueEnd = lenRes.nextOffset + lenRes.value;
        if (valueEnd > buf.length) return undefined;

        if (typeRes.value === OFFER_DESCRIPTION_TLV_TYPE) {
            return Buffer.from(
                buf.subarray(lenRes.nextOffset, valueEnd)
            ).toString('utf8');
        }
        offset = valueEnd;
    }
    return undefined;
};

/**
 * Converts an LND offer_hash (Uint8Array from lndmobile, base64 string from
 * REST/LNC, or an already hex-encoded 32-byte hash) into a lowercase hex string.
 */
export const lndOfferHashToHex = (offerHash: any): string => {
    if (!offerHash) return '';
    if (typeof offerHash === 'string') {
        if (/^[0-9a-fA-F]{64}$/.test(offerHash)) {
            return offerHash.toLowerCase();
        }
        return Base64Utils.base64ToHex(offerHash);
    }
    const raw = offerHash.data || offerHash;
    if (raw instanceof Uint8Array) {
        return Buffer.from(raw).toString('hex');
    }
    if (typeof raw === 'object') {
        return Base64Utils.bytesToHex(raw);
    }
    return '';
};

export const buildLndCreateOfferRequest = (data: LndCreateOfferParams = {}) => {
    const req: Record<string, any> = {};
    if (data.description) {
        req.description = data.description;
    }
    if (data.amount_msat != null && Number(data.amount_msat) > 0) {
        req.amount_msat = Number(data.amount_msat);
    }
    if (data.absolute_expiry != null && Number(data.absolute_expiry) > 0) {
        req.absolute_expiry = Number(data.absolute_expiry);
    }
    if (data.quantity_max != null) {
        req.quantity_max = Number(data.quantity_max);
    }
    if (data.public_node_id) {
        req.public_node_id = true;
    }
    if (data.blinded_path_config) {
        req.blinded_path_config = data.blinded_path_config;
    }
    return req;
};

export const normalizeLndCreateOfferResponse = (
    resp: any,
    description?: string
): NormalizedLndOffer => {
    const bolt12 = resp?.offer || '';
    return {
        bolt12,
        offer_id: lndOfferHashToHex(resp?.offer_hash),
        description: description ?? extractOfferDescription(bolt12) ?? '',
        active: true
    };
};

export const normalizeLndOffer = (offer: any): NormalizedLndOffer => {
    const bolt12 = offer?.offer || '';
    const creationDate =
        offer?.creation_date != null && Number(offer.creation_date) > 0
            ? Number(offer.creation_date)
            : undefined;
    const index =
        offer?.index != null && Number(offer.index) > 0
            ? Number(offer.index)
            : undefined;
    return {
        offer_id: lndOfferHashToHex(offer?.offer_hash),
        bolt12,
        active: !offer?.disabled,
        description: extractOfferDescription(bolt12) ?? '',
        ...(creationDate !== undefined ? { creation_date: creationDate } : {}),
        ...(index !== undefined ? { index } : {})
    };
};

export const normalizeLndListOffersResponse = (resp: any) => ({
    offers: Array.isArray(resp?.offers)
        ? resp.offers.map(normalizeLndOffer)
        : [],
    last_index_offset: resp?.last_index_offset
        ? Number(resp.last_index_offset)
        : 0
});

export const LND_LIST_OFFERS_PAGE_SIZE = 100;
const MAX_LIST_OFFERS_PAGES = 100;

export interface ListOffersPageParams {
    index_offset?: number;
    num_max_offers?: number;
}

export interface ListOffersPageResponse<T = any> {
    offers?: T[];
    last_index_offset?: number | string;
}

/**
 * Fetches all pages from a listOffers backend call, following LND's
 * last_index_offset cursor while preserving single-call behavior for
 * non-paginated backends (CLNRest, LdkNode) that omit last_index_offset.
 */
export const listAllOffers = async <T extends { offer_id?: string } = any>(
    fetchPage: (
        params?: ListOffersPageParams
    ) => Promise<ListOffersPageResponse<T> | false | null | undefined>,
    options: {
        pageSize?: number;
        maxPages?: number;
        stopWhen?: (offer: T) => boolean;
        shouldContinue?: () => boolean;
    } = {}
): Promise<T[]> => {
    const pageSize =
        options.pageSize && options.pageSize > 0
            ? options.pageSize
            : LND_LIST_OFFERS_PAGE_SIZE;
    const maxPages =
        options.maxPages && options.maxPages > 0
            ? options.maxPages
            : MAX_LIST_OFFERS_PAGES;

    const allOffers: T[] = [];
    const seenOfferIds = new Set<string>();
    let indexOffset = 0;

    for (let page = 0; page < maxPages; page++) {
        if (options.shouldContinue && !options.shouldContinue()) {
            break;
        }
        const params: ListOffersPageParams =
            indexOffset > 0
                ? { index_offset: indexOffset, num_max_offers: pageSize }
                : { num_max_offers: pageSize };
        const resp = await fetchPage(params);
        if (options.shouldContinue && !options.shouldContinue()) {
            break;
        }
        if (!resp || !Array.isArray(resp.offers) || resp.offers.length === 0) {
            break;
        }

        let matchedStop = false;
        for (const offer of resp.offers) {
            const offerId = offer?.offer_id;
            if (offerId) {
                if (seenOfferIds.has(offerId)) continue;
                seenOfferIds.add(offerId);
            }
            allOffers.push(offer);
            if (options.stopWhen?.(offer)) {
                matchedStop = true;
            }
        }

        if (matchedStop) {
            break;
        }

        const rawOffset = resp.last_index_offset;
        if (rawOffset == null || rawOffset === '') {
            break;
        }
        const nextOffset = Number(rawOffset);
        if (!Number.isFinite(nextOffset) || nextOffset <= indexOffset) {
            break;
        }
        if (resp.offers.length < pageSize) {
            break;
        }
        indexOffset = nextOffset;
    }

    return allOffers;
};

export const normalizeLndDecodeOfferResponse = (
    resp: any,
    nowSeconds: number = Date.now() / 1000
): DecodedOffer & {
    offer_hash: string;
    chains?: string[];
    currency?: string;
} => {
    const offerId = lndOfferHashToHex(resp?.offer_hash);
    const currency = resp?.currency || '';
    const hasAmount = resp?.amount != null && resp.amount !== '';
    const amountNum = hasAmount ? Number(resp.amount) : undefined;
    const absoluteExpirySeconds =
        resp?.absolute_expiry != null && resp.absolute_expiry !== ''
            ? Number(resp.absolute_expiry)
            : undefined;
    const expectsQuantity =
        resp?.quantity_max != null && resp.quantity_max !== '';

    return {
        offerId,
        offer_hash: offerId,
        description: resp?.description || undefined,
        issuer: resp?.issuer || undefined,
        amountType: hasAmount ? (currency ? 'currency' : 'bitcoin') : undefined,
        amountMsats: hasAmount && !currency ? amountNum : undefined,
        iso4217Code: hasAmount && currency ? currency : undefined,
        currencyAmount: hasAmount && currency ? amountNum : undefined,
        absoluteExpirySeconds,
        isExpired:
            absoluteExpirySeconds != null &&
            nowSeconds >= absoluteExpirySeconds,
        expectsQuantity,
        chains: resp?.chains,
        currency: currency || undefined
    };
};

// ldk-node rejects each of these locally, before any invoice_request
// leaves the device, so callers fail closed rather than let the user swipe
// into a guaranteed error:
//   expired offer               -> Bolt12SemanticError::AlreadyExpired
//   currency-denominated offer  -> Error::UnsupportedCurrency
//   offer expecting a quantity  -> Bolt12SemanticError::MissingQuantity
//     (payOffer never sends one)
//   amount below the offer's    -> Error::InvalidAmount
//
// A zero amount is not one of them: ldk-node accepts Some(0) for an
// amountless offer, so a zero, empty, non-finite or unparseable amount is
// blocked here. On an offer with an amount, a zero amount is reported as
// underpaying.
//
// The native isExpired flag is taken at decode time, so expiry is
// re-evaluated against the current time to cover a review screen left open
// past the offer's absolute expiry
export const getOfferPayBlockers = (
    decodedOffer: DecodedOffer,
    satAmount: string | number,
    nowSeconds: number = Date.now() / 1000
): OfferPayBlockers => {
    const isExpired =
        decodedOffer.isExpired ||
        (decodedOffer.absoluteExpirySeconds != null &&
            nowSeconds >= decodedOffer.absoluteExpirySeconds);
    const offerAmountMsats =
        decodedOffer.amountType === 'bitcoin'
            ? decodedOffer.amountMsats
            : undefined;
    const offerAmountSats = offerAmountMsats
        ? Math.ceil(offerAmountMsats / 1000)
        : undefined;
    const isFiatDenominated = decodedOffer.amountType === 'currency';
    const expectsQuantity = decodedOffer.expectsQuantity;
    const amountMsats = Number(satAmount) * 1000;
    const isUnderpaying =
        offerAmountMsats != null && amountMsats < offerAmountMsats;
    const isMissingAmount =
        !(Number.isFinite(amountMsats) && amountMsats > 0) && !isUnderpaying;

    return {
        isExpired,
        isFiatDenominated,
        expectsQuantity,
        isUnderpaying,
        isMissingAmount,
        offerAmountSats,
        cannotPay:
            isExpired ||
            isFiatDenominated ||
            expectsQuantity ||
            isUnderpaying ||
            isMissingAmount
    };
};
