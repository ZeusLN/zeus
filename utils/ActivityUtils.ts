import { localeString } from './LocaleUtils';
import { LSPOrderState } from '../models/LSP';
import type Transaction from '../models/Transaction';

export type ActivityRightTitleTheme =
    | 'text'
    | 'highlight'
    | 'secondaryText'
    | 'success'
    | 'warning'
    | 'warningReserve';

// TODO this feels like an odd place to do all this deciding
// TODO on-chain has "-" sign but lightning doesn't?
export const getRightTitleTheme = (item: any): ActivityRightTitleTheme => {
    if (item.getAmount == 0) return 'secondaryText';

    if (item.model === localeString('general.transaction')) {
        if (item.getAmount.toString().includes('-')) return 'warning';
        return 'success';
    }

    if (item.model === localeString('views.Payment.title')) return 'warning';

    if (item.model === localeString('views.Cashu.CashuPayment.title'))
        return 'warning';

    if (item.model === localeString('views.Swaps.title')) {
        return 'text';
    }

    // moves funds between the wallet's own on-chain and Lightning balances
    if (item.model === 'Splice') return 'text';

    if (item.model === 'LSPS1Order' || item.model === 'LSPS7Order') {
        switch (item.state) {
            case LSPOrderState.CREATED:
                return 'highlight';
            case LSPOrderState.COMPLETED:
                return 'success';
            case LSPOrderState.FAILED:
                return 'warning';
            default:
                return 'text';
        }
    }

    if (item.model === localeString('cashu.token')) {
        return item.sent ? (item.spent ? 'warning' : 'highlight') : 'success';
    }

    if (item.model === localeString('views.Invoice.title')) {
        if (item.isExpired && !item.isPaid) {
            return 'text';
        } else if (!item.isPaid) {
            return 'highlight';
        }
    }

    if (item.model === localeString('views.Cashu.CashuInvoice.title')) {
        if (item.isExpired && !item.isPaid) {
            return 'text';
        } else if (!item.isPaid) {
            return 'highlight';
        }
    }

    if (item.isPaid) return 'success';

    return 'secondaryText';
};

// embedded LND keeps a num_confirmations of 0 on the protobuf prototype,
// which BaseModel does not copy, so check isConfirmed instead of
// comparing num_confirmations to 0
export const getTransactionSubtitle = (transaction: Transaction): string =>
    transaction.isConfirmed
        ? localeString('general.onchain')
        : `${localeString('general.onchain')}: ${localeString(
              'general.unconfirmed'
          )}`;

const normalizeKeyPart = (value: unknown): string | undefined => {
    if (typeof value === 'string' && value.length > 0) {
        return value;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    if (value instanceof Uint8Array && value.length > 0) {
        return Array.from(value, (b) => b.toString(16).padStart(2, '0')).join(
            ''
        );
    }
    if (
        value &&
        typeof value === 'object' &&
        (value as any).type === 'Buffer' &&
        Array.isArray((value as any).data) &&
        (value as any).data.length > 0
    ) {
        return (value as any).data
            .map((b: number) => b.toString(16).padStart(2, '0'))
            .join('');
    }
    return undefined;
};

export const getActivityItemKey = (item: any, index: number): string => {
    const prefix = item?.model || 'activity';
    if (!item || typeof item !== 'object') {
        return `${prefix}-${index}`;
    }

    const uniqueId =
        normalizeKeyPart(item.cdkTransactionId) ??
        normalizeKeyPart(item.tx_hash) ??
        normalizeKeyPart(item.txid) ??
        normalizeKeyPart(item.quote) ??
        normalizeKeyPart(item.cdkQuoteId) ??
        normalizeKeyPart(item.meltResponse?.quote?.quote) ??
        normalizeKeyPart(item.id) ??
        normalizeKeyPart(item.paymentHash) ??
        normalizeKeyPart(item.r_hash) ??
        normalizeKeyPart(item.payment_hash) ??
        normalizeKeyPart(item.encodedToken) ??
        normalizeKeyPart(item.proofs?.[0]?.secret) ??
        normalizeKeyPart(item.payment_request) ??
        normalizeKeyPart(item.request) ??
        normalizeKeyPart(item.bolt11) ??
        normalizeKeyPart(item.bolt12) ??
        normalizeKeyPart(item.pay_req) ??
        normalizeKeyPart(item.paymentRequest) ??
        normalizeKeyPart(item.invoice) ??
        normalizeKeyPart(item.add_index) ??
        normalizeKeyPart(item.label);

    if (!uniqueId) {
        return `${prefix}-${index}`;
    }

    const direction =
        item.sent && !item.received
            ? 'sent:'
            : item.received && !item.sent
            ? 'recv:'
            : '';

    return `${prefix}:${direction}${uniqueId}`;
};
