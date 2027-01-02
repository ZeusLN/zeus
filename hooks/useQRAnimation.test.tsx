import React from 'react';
import { act, render } from '@testing-library/react-native';

import * as BbqrUtils from '../utils/BbqrUtils';
import { useQRAnimation, QREncoderType, BBQrFileType } from './useQRAnimation';

const makeIncompressiblePsbt = (byteLength: number): string => {
    const buf = Buffer.alloc(byteLength);
    let seed = 0x12345678;
    for (let i = 0; i < byteLength; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        buf[i] = (seed >>> 24) & 0xff;
    }
    return buf.toString('base64');
};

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
        const Harness = (props: {
            data: string;
            encoderType: QREncoderType;
            fileType: BBQrFileType;
        }) => {
            latest = useQRAnimation(props);
            return null;
        };
        const rendered = await render(
            <Harness
                data={data}
                encoderType={encoderType}
                fileType={fileType}
            />
        );
        return {
            get result() {
                return latest!;
            },
            rerender: async (
                nextData: string,
                nextEncoderType: QREncoderType = encoderType,
                nextFileType: BBQrFileType = fileType
            ) => {
                await rendered.rerender(
                    <Harness
                        data={nextData}
                        encoderType={nextEncoderType}
                        fileType={nextFileType}
                    />
                );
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

    it('resets frameIndex to 0 when replacing a multi-frame payload with a single-frame payload', async () => {
        const multiFramePsbt = makeIncompressiblePsbt(3000);
        const singleFramePsbt = Buffer.from('70736274ff0100', 'hex').toString(
            'base64'
        );

        const hook = await mountHook(multiFramePsbt, 'psbt', 'P');
        expect(hook.result.isMultiFrame).toBe(true);
        expect(hook.result.bbqrParts.length).toBeGreaterThan(1);
        expect(hook.result.frameIndex).toBe(0);

        await act(async () => {
            jest.advanceTimersToNextTimer();
        });
        expect(hook.result.frameIndex).toBe(1);

        await hook.rerender(singleFramePsbt);
        expect(hook.result.isMultiFrame).toBe(false);
        expect(hook.result.bbqrParts).toHaveLength(1);
        expect(hook.result.frameIndex).toBe(0);
        expect(hook.result.bbqrParts[hook.result.frameIndex]).toBeTruthy();

        await hook.unmount();
    });

    it('resets frameIndex to 0 when replacing a multi-frame payload with a shorter multi-frame payload', async () => {
        const largerPsbt = makeIncompressiblePsbt(9000);
        const smallerMultiFramePsbt = makeIncompressiblePsbt(3000);

        const hook = await mountHook(largerPsbt, 'psbt', 'P');
        const initialPartCount = hook.result.bbqrParts.length;
        expect(initialPartCount).toBeGreaterThan(2);

        // Advance past the frame count of the replacement payload
        for (let i = 0; i < initialPartCount - 1; i++) {
            await act(async () => {
                jest.advanceTimersToNextTimer();
            });
        }
        expect(hook.result.frameIndex).toBe(initialPartCount - 1);

        await hook.rerender(smallerMultiFramePsbt);
        expect(hook.result.bbqrParts.length).toBeGreaterThan(1);
        expect(hook.result.bbqrParts.length).toBeLessThan(initialPartCount);
        expect(hook.result.frameIndex).toBe(0);
        expect(hook.result.bbqrParts[hook.result.frameIndex]).toBeTruthy();

        // Subsequent ticks stay within bounds and wrap cleanly
        for (let i = 0; i < hook.result.bbqrParts.length + 1; i++) {
            await act(async () => {
                jest.advanceTimersToNextTimer();
            });
            expect(hook.result.bbqrParts[hook.result.frameIndex]).toBeTruthy();
        }

        await hook.unmount();
    });

    it('clears stale frames and multipart state when splitQRs throws during payload replacement', async () => {
        const multiFramePsbt = makeIncompressiblePsbt(3000);
        const replacementPsbt = makeIncompressiblePsbt(120);
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const splitSpy = jest.spyOn(BbqrUtils, 'splitQRs');

        try {
            const hook = await mountHook(multiFramePsbt, 'psbt', 'P');
            expect(hook.result.isMultiFrame).toBe(true);
            expect(hook.result.isBcurMultiFrame).toBe(true);
            expect(hook.result.bbqrParts.length).toBeGreaterThan(1);
            expect(hook.result.bcurPart).toBeTruthy();

            await act(async () => {
                jest.advanceTimersToNextTimer();
            });
            expect(hook.result.frameIndex).toBe(1);

            splitSpy.mockImplementationOnce(() => {
                throw new Error('Cannot make it fit');
            });

            await hook.rerender(replacementPsbt);
            expect(hook.result.bbqrParts).toEqual([]);
            expect(hook.result.bcurPart).toBe('');
            expect(hook.result.frameIndex).toBe(0);
            expect(hook.result.isMultiFrame).toBe(false);
            expect(hook.result.isBcurMultiFrame).toBe(false);

            await act(async () => {
                jest.advanceTimersByTime(5000);
            });
            expect(hook.result.bbqrParts).toEqual([]);
            expect(hook.result.bcurPart).toBe('');
            expect(hook.result.frameIndex).toBe(0);

            await hook.unmount();
        } finally {
            splitSpy.mockRestore();
            logSpy.mockRestore();
        }
    });

    it('clears stale frames and multipart state when data becomes empty', async () => {
        const multiFramePsbt = makeIncompressiblePsbt(3000);

        const hook = await mountHook(multiFramePsbt, 'psbt', 'P');
        expect(hook.result.isMultiFrame).toBe(true);
        expect(hook.result.isBcurMultiFrame).toBe(true);

        await act(async () => {
            jest.advanceTimersToNextTimer();
        });
        expect(hook.result.frameIndex).toBe(1);

        await hook.rerender('');
        expect(hook.result.bbqrParts).toEqual([]);
        expect(hook.result.bcurPart).toBe('');
        expect(hook.result.frameIndex).toBe(0);
        expect(hook.result.isMultiFrame).toBe(false);
        expect(hook.result.isBcurMultiFrame).toBe(false);

        await act(async () => {
            jest.advanceTimersByTime(5000);
        });
        expect(hook.result.frameIndex).toBe(0);

        await hook.unmount();
    });
});
