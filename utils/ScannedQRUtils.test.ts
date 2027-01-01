jest.mock('../stores/Stores', () => ({ nodeInfoStore: {} }));
jest.mock('./LocaleUtils', () => ({ localeString: (key: string) => key }));

import * as bitcoin from 'bitcoinjs-lib';
import { UR, URDecoder, UREncoder } from '@ngraveio/bc-ur';
import { CryptoPSBT } from '@keystonehq/bc-ur-registry';

import Base64Utils from './Base64Utils';
import { FileType, joinQRs, splitQRs } from './BbqrUtils';
import { readBBQr, readUR } from './ScannedQRUtils';

const PSBT =
    'cHNidP8BAHUCAAAAASaBcTce3/KF6Tet7qSze3gADAVmy7OtZGQXE8pCFxv2AAAAAAD+////AtPf9QUAAAAAGXapFNDFmQPFusKGh2DpD9UhpGZap2UgiKwA4fUFAAAAABepFDVF5uM7gyxHBQ8k0+65PJwDlIvHh7MuEwAAAAAAAAA=';

const txHexWithScript = (length: number) => {
    const tx = new bitcoin.Transaction();
    tx.addInput(Buffer.alloc(32, 1), 0);
    tx.addOutput(Buffer.alloc(length, 0x51), 1000);
    return tx.toHex();
};
// 82 and 83 bytes
const TX_EVEN = txHexWithScript(22);
const TX_ODD = txHexWithScript(23);

const scanBBQr = (data: Uint8Array, fileType: FileType) =>
    readBBQr(joinQRs(splitQRs(data, fileType).parts));

const scanUR = (ur: UR) => {
    const decoder = new URDecoder();
    decoder.receivePart(new UREncoder(ur, 10000).nextPart());
    return readUR(decoder.resultUR());
};

describe('readBBQr', () => {
    it.each([
        ['a PSBT', PSBT],
        ['a PSBT with lnurl in its base64', 'cHNidP8BlnurlAAA']
    ])('opens %s', (_, psbt) => {
        expect(scanBBQr(Base64Utils.base64ToBytes(psbt), 'P')).toEqual({
            route: ['PSBT', { psbt }]
        });
    });

    it.each([
        ['an even', TX_EVEN],
        ['an odd', TX_ODD]
    ])('opens a transaction with %s number of bytes', (_, txHex) => {
        expect(scanBBQr(Base64Utils.hexToBytes(txHex), 'T')).toEqual({
            route: ['TxHex', { txHex }]
        });
    });

    // those versions read the text as base64 before showing it
    it('opens a transaction shown by an older version of ZEUS', () => {
        expect(scanBBQr(Base64Utils.base64ToBytes(TX_EVEN), 'T')).toEqual({
            route: ['TxHex', { txHex: TX_EVEN }]
        });
    });

    it.each([
        'cashuAeyJ0b2tlbiI6W3sibWludCI6Im0ifV19AA',
        'cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hA-zEyMw'
    ])('returns a token shown by an older version of ZEUS: %s', (text) => {
        expect(scanBBQr(Base64Utils.base64ToBytes(text), 'U')).toEqual({
            text
        });
    });

    it('does not return a token whose end an older version of ZEUS lost', () => {
        const text = 'cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hA-zEyMzQ0';
        const scanned = scanBBQr(Base64Utils.base64ToBytes(text), 'U');

        expect(scanned).toEqual({ text: expect.not.stringMatching(/^cashu/) });
    });

    it.each<[FileType, string]>([
        ['J', '{"MasterFingerprint":"73C5DA0A","Label":"Кошелёк"}'],
        ['U', 'cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hA-zEyMw']
    ])('returns the text of type %s', (fileType, text) => {
        expect(scanBBQr(Base64Utils.utf8ToBytes(text), fileType)).toEqual({
            text
        });
    });

    it.each<[string, FileType]>([
        ['an executable', 'X'],
        ['a binary file', 'B'],
        ['a PSBT type without a PSBT', 'P'],
        ['a transaction type without a transaction', 'T']
    ])('throws for %s', (_, fileType) => {
        expect(() => scanBBQr(Uint8Array.of(1, 2, 3), fileType)).toThrow(
            'utils.handleAnything.notValid'
        );
    });
});

describe('readUR', () => {
    it('opens a crypto-psbt', () => {
        const ur = new CryptoPSBT(Buffer.from(PSBT, 'base64')).toUR();

        expect(scanUR(ur)).toEqual({ route: ['PSBT', { psbt: PSBT }] });
    });

    it.each([
        ['other bytes', new CryptoPSBT(Buffer.from([1, 2, 3])).toUR()],
        // the text "cHNidP8" in CBOR
        ['text', new UR(Buffer.from('6763484e69645038', 'hex'), 'crypto-psbt')]
    ])('throws for a crypto-psbt with %s', (_, ur) => {
        expect(() => scanUR(ur)).toThrow('utils.handleAnything.notValid');
    });

    it('opens a transaction sent as bytes', () => {
        expect(scanUR(UR.fromBuffer(Buffer.from(TX_ODD, 'hex')))).toEqual({
            route: ['TxHex', { txHex: TX_ODD }]
        });
    });

    it('returns text sent as bytes', () => {
        const text = 'cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hA-zEyMw';

        expect(scanUR(UR.fromBuffer(Buffer.from(text, 'utf-8')))).toEqual({
            text
        });
    });
});
