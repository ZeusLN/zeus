import React from 'react';
import { render } from '@testing-library/react-native';

import { useQRAnimation, QREncoderType, BBQrFileType } from './useQRAnimation';

describe('useQRAnimation', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    const mountHook = async (
        data: string,
        encoderType: QREncoderType,
        fileType: BBQrFileType
    ) => {
        let latest: ReturnType<typeof useQRAnimation> | undefined;
        const Harness = () => {
            latest = useQRAnimation({ data, encoderType, fileType });
            return null;
        };
        const rendered = await render(<Harness />);
        return {
            get result() {
                return latest!;
            },
            unmount: rendered.unmount
        };
    };

    it('reports isBcurMultiFrame as false for a single-frame PSBT', async () => {
        const shortPsbt = Buffer.from('70736274ff0100', 'hex').toString(
            'base64'
        );
        const { result, unmount } = await mountHook(shortPsbt, 'psbt', 'P');

        expect(result.isBcurMultiFrame).toBe(false);
        expect(result.bcurPart.startsWith('UR:CRYPTO-PSBT/')).toBe(true);
        // Single-part BC-ur has no sequence segment (only ur:type/body)
        expect(result.bcurPart.split('/')).toHaveLength(2);
        await unmount();
    });

    it('reports isBcurMultiFrame as true for a multi-frame PSBT', async () => {
        const longPsbt = Buffer.alloc(600, 0x42).toString('base64');
        const { result, unmount } = await mountHook(longPsbt, 'psbt', 'P');

        expect(result.isBcurMultiFrame).toBe(true);
        // Multi-part BC-ur includes sequence segment (ur:type/seq-total/body)
        expect(result.bcurPart.split('/')).toHaveLength(3);
        await unmount();
    });

    it('distinguishes single-frame and multi-frame generic BC-ur payloads', async () => {
        const shortHook = await mountHook('cashuAshortToken', 'generic', 'U');
        expect(shortHook.result.isBcurMultiFrame).toBe(false);
        expect(shortHook.result.bcurPart.startsWith('ur:bytes/')).toBe(true);
        expect(shortHook.result.bcurPart.split('/')).toHaveLength(2);
        await shortHook.unmount();

        const longHook = await mountHook('a'.repeat(500), 'generic', 'U');
        expect(longHook.result.isBcurMultiFrame).toBe(true);
        expect(longHook.result.bcurPart.split('/')).toHaveLength(3);
        await longHook.unmount();
    });
});
