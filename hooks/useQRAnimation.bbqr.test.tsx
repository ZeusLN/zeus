jest.mock('../stores/Stores', () => ({ nodeInfoStore: {} }));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));

import { renderHook } from '@testing-library/react-native';
import { URDecoder } from '@ngraveio/bc-ur';

import { joinQRs } from '../utils/BbqrUtils';
import { readBBQr, readUR, ScannedQR } from '../utils/ScannedQRUtils';
import { BBQrFileType, QREncoderType, useQRAnimation } from './useQRAnimation';

const PSBT =
    'cHNidP8BAHUCAAAAASaBcTce3/KF6Tet7qSze3gADAVmy7OtZGQXE8pCFxv2AAAAAAD+////AtPf9QUAAAAAGXapFNDFmQPFusKGh2DpD9UhpGZap2UgiKwA4fUFAAAAABepFDVF5uM7gyxHBQ8k0+65PJwDlIvHh7MuEwAAAAAAAAA=';
// the transaction of the PSBT, 117 bytes
const TX_HEX = Buffer.from(PSBT, 'base64').subarray(8, 125).toString('hex');
const TOKEN = 'cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hA-zEyMw';

const CASES: [
    string,
    QREncoderType,
    BBQrFileType,
    string,
    Buffer,
    ScannedQR
][] = [
    [
        'a PSBT',
        'psbt',
        'P',
        PSBT,
        Buffer.from(PSBT, 'base64'),
        { route: ['PSBT', { psbt: PSBT }] }
    ],
    [
        'a transaction',
        'transaction',
        'T',
        TX_HEX,
        Buffer.from(TX_HEX, 'hex'),
        { route: ['TxHex', { txHex: TX_HEX }] }
    ],
    [
        'a Cashu token',
        'generic',
        'U',
        TOKEN,
        Buffer.from(TOKEN, 'utf-8'),
        { text: TOKEN }
    ]
];

describe.each(CASES)(
    'useQRAnimation with %s',
    (_, encoderType, fileType, data, bytes, scanned) => {
        const show = async () => {
            const { result, unmount } = await renderHook(() =>
                useQRAnimation({ data, encoderType, fileType })
            );
            const { bbqrParts, bcurPart } = result.current;
            await unmount();
            return { bbqrParts, bcurPart };
        };

        it('puts its bytes in the BBQr, for any wallet to read', async () => {
            const { bbqrParts } = await show();
            const joined = joinQRs(bbqrParts);

            expect(joined.fileType).toBe(fileType);
            expect(Buffer.from(joined.raw).equals(bytes)).toBe(true);
        });

        it('shows a BBQr and a BC-UR that ZEUS reads back', async () => {
            const { bbqrParts, bcurPart } = await show();
            const decoder = new URDecoder();
            decoder.receivePart(bcurPart);

            expect(readBBQr(joinQRs(bbqrParts))).toEqual(scanned);
            expect(readUR(decoder.resultUR())).toEqual(scanned);
        });
    }
);
