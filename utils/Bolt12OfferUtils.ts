import type { DecodedOffer } from '../ldknode/LdkNodeInjection';

export interface OfferPayBlockers {
    isExpired: boolean;
    isFiatDenominated: boolean;
    expectsQuantity: boolean;
    isUnderpaying: boolean;
    isMissingAmount: boolean;
    isFractionalAmount: boolean;
    offerAmountSats?: number;
    cannotPay: boolean;
}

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
// underpaying. Fractional sat amounts (and unsafe integers) are also
// blocked here because TransactionsStore.sendPayment refuses non-whole
// sat amounts after leaving the review screen.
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
    const amountSats = Number(satAmount);
    const amountMsats = amountSats * 1000;
    const isUnderpaying =
        offerAmountMsats != null && amountMsats < offerAmountMsats;
    const hasPositiveAmount = Number.isFinite(amountMsats) && amountMsats > 0;
    const isMissingAmount = !hasPositiveAmount && !isUnderpaying;
    const isFractionalAmount =
        hasPositiveAmount && !Number.isSafeInteger(amountSats);

    return {
        isExpired,
        isFiatDenominated,
        expectsQuantity,
        isUnderpaying,
        isMissingAmount,
        isFractionalAmount,
        offerAmountSats,
        cannotPay:
            isExpired ||
            isFiatDenominated ||
            expectsQuantity ||
            isUnderpaying ||
            isMissingAmount ||
            isFractionalAmount
    };
};
