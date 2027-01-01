import { UR } from '@ngraveio/bc-ur';
import { Bytes, CryptoPSBT } from '@keystonehq/bc-ur-registry';

import AddressUtils from './AddressUtils';
import Base64Utils from './Base64Utils';
import { JoinResult } from './BbqrUtils';
import { localeString } from './LocaleUtils';

/** The view to open, or text that still has to go through handleAnything */
export type ScannedQR =
    | { route: ['PSBT', { psbt: string }] | ['TxHex', { txHex: string }] }
    | { text: string };

/**
 * Reads a complete BBQr by the file type in its header.
 * @throws if ZEUS has no use for the file
 */
export const readBBQr = ({ fileType, raw }: JoinResult): ScannedQR => {
    // Older versions of ZEUS read transaction hex and Cashu tokens as base64
    // before showing them, so for their codes this gives the text back, if its
    // length was a multiple of 4. If not, its last character is damaged, which
    // leaves padding here, or lost, and then a token does not decode.
    const base64 = Base64Utils.bytesToBase64(raw);

    if (fileType === 'P' && AddressUtils.isPsbt(base64)) {
        return { route: ['PSBT', { psbt: base64 }] };
    }

    if (fileType === 'T') {
        const txHex = [Buffer.from(raw).toString('hex'), base64].find(
            AddressUtils.isValidTxHex
        );
        if (txHex) return { route: ['TxHex', { txHex }] };
    }

    if (fileType === 'J' || fileType === 'U') {
        const isOldToken = fileType === 'U' && /^cashu[AB][^=]+$/.test(base64);
        return {
            text: isOldToken
                ? Base64Utils.base64ToBase64Url(base64)
                : Base64Utils.bytesToUtf8(raw)
        };
    }

    throw new Error(localeString('utils.handleAnything.notValid'));
};

/**
 * Reads a complete BC-UR, other than a crypto-account.
 * @throws if the content does not match the type of the UR
 */
export const readUR = (ur: UR): ScannedQR => {
    if (ur.type === 'crypto-psbt') {
        // fromCBOR does not check that this is a PSBT
        const data = CryptoPSBT.fromCBOR(ur.cbor).getPSBT();
        const psbt = Buffer.isBuffer(data) ? data.toString('base64') : '';
        if (AddressUtils.isPsbt(psbt)) return { route: ['PSBT', { psbt }] };
        throw new Error(localeString('utils.handleAnything.notValid'));
    }

    if (ur.type === 'bytes') {
        const data = Buffer.from(Bytes.fromCBOR(ur.cbor).getData());
        // The type does not say what the bytes are, and ZEUS shows both
        // transactions and text like this
        const txHex = data.toString('hex');
        return AddressUtils.isValidTxHex(txHex)
            ? { route: ['TxHex', { txHex }] }
            : { text: data.toString() };
    }

    return { text: ur.decodeCBOR().toString() };
};
