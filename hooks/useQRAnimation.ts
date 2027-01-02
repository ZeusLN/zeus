import { useState, useEffect, useRef, useCallback } from 'react';
import { UR } from '@ngraveio/bc-ur';
import UREncoder from '@ngraveio/bc-ur/dist/urEncoder';

interface BCUREncoder {
    nextPart(): string;
    readonly fragmentsLength: number;
}
import { CryptoPSBT } from '@keystonehq/bc-ur-registry';

import Base64Utils from '../utils/Base64Utils';
import { DEFAULT_SPLIT_OPTIONS, splitQRs } from '../utils/BbqrUtils';
import {
    getQRAnimationInterval,
    QRAnimationSpeed
} from '../utils/QRAnimationUtils';

export type QREncoderType = 'psbt' | 'transaction' | 'generic';
export type BBQrFileType = 'P' | 'T' | 'U'; // PSBT, Transaction, Unicode

interface UseQRAnimationOptions {
    data: string;
    encoderType: QREncoderType;
    fileType: BBQrFileType;
    initialSpeed?: QRAnimationSpeed;
}

interface UseQRAnimationResult {
    frameIndex: number;
    bbqrParts: string[];
    bcurPart: string;
    qrAnimationSpeed: QRAnimationSpeed;
    setQRAnimationSpeed: (speed: QRAnimationSpeed) => void;
    isMultiFrame: boolean;
    isBcurMultiFrame: boolean;
}

export const useQRAnimation = ({
    data,
    encoderType,
    fileType,
    initialSpeed = 'medium'
}: UseQRAnimationOptions): UseQRAnimationResult => {
    const [frameIndex, setFrameIndex] = useState(0);
    const [bbqrParts, setBbqrParts] = useState<string[]>([]);
    const [bcurPart, setBcurPart] = useState('');
    const [isBcurMultiFrame, setIsBcurMultiFrame] = useState(false);
    const [encodedSourceKey, setEncodedSourceKey] = useState('');
    const [qrAnimationSpeed, setQRAnimationSpeed] =
        useState<QRAnimationSpeed>(initialSpeed);

    const bcurEncoderRef = useRef<BCUREncoder | null>(null);
    const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const sourceKey = data ? `${encoderType}:${fileType}:${data}` : '';

    const clearFrames = useCallback(() => {
        if (intervalRef.current) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
        }
        bcurEncoderRef.current = null;
        setBbqrParts([]);
        setFrameIndex(0);
        setBcurPart('');
        setIsBcurMultiFrame(false);
        setEncodedSourceKey('');
    }, []);

    const generateInfo = useCallback(() => {
        if (!data) {
            clearFrames();
            return;
        }

        // this runs from a render effect with no error boundary above it;
        // a throw on malformed data would take down the whole app
        try {
            // BBQr encoding
            const input = Base64Utils.base64ToBytes(data);
            const splitResult = splitQRs(
                input,
                fileType,
                DEFAULT_SPLIT_OPTIONS
            );

            // BC-UR encoding
            const maxFragmentLength = 200;
            const firstSeqNum = 0;
            let encoder: BCUREncoder;

            if (encoderType === 'psbt') {
                const messageBuffer = Buffer.from(data, 'base64');
                const cryptoPSBT = new CryptoPSBT(messageBuffer);
                encoder = cryptoPSBT.toUREncoder(
                    maxFragmentLength,
                    firstSeqNum
                );
            } else {
                const messageBuffer =
                    encoderType === 'generic'
                        ? Buffer.from(data, 'utf-8')
                        : Buffer.from(data, 'hex');
                const ur = UR.fromBuffer(messageBuffer);
                encoder = new UREncoder(ur, maxFragmentLength, firstSeqNum);
            }

            const bcurIsMultiFrame = (encoder.fragmentsLength ?? 0) > 1;
            const firstBcurPart = encoder.nextPart();
            const initialBcurPart =
                encoderType === 'psbt'
                    ? firstBcurPart.toUpperCase()
                    : firstBcurPart;

            // Clear any existing interval
            if (intervalRef.current) {
                clearInterval(intervalRef.current);
                intervalRef.current = null;
            }

            bcurEncoderRef.current = encoder;
            setBbqrParts(splitResult.parts);
            setFrameIndex(0);
            setIsBcurMultiFrame(bcurIsMultiFrame);
            setBcurPart(initialBcurPart);
            setEncodedSourceKey(sourceKey);

            // Start animation interval only when at least one format has multiple frames
            const length = splitResult.parts.length;
            if (length > 1 || bcurIsMultiFrame) {
                const interval = getQRAnimationInterval(qrAnimationSpeed);

                intervalRef.current = setInterval(() => {
                    if (length > 1) {
                        setFrameIndex((prev) =>
                            prev >= length - 1 ? 0 : prev + 1
                        );
                    }
                    if (bcurEncoderRef.current && bcurIsMultiFrame) {
                        const part = bcurEncoderRef.current.nextPart();
                        setBcurPart(
                            encoderType === 'psbt' ? part.toUpperCase() : part
                        );
                    }
                }, interval);
            }
        } catch (e) {
            console.log('useQRAnimation: failed to generate QR frames', e);
            clearFrames();
        }
    }, [clearFrames, data, encoderType, fileType, qrAnimationSpeed, sourceKey]);

    // Generate info when data or speed changes
    useEffect(() => {
        generateInfo();
        return () => {
            if (intervalRef.current) {
                clearInterval(intervalRef.current);
                intervalRef.current = null;
            }
        };
    }, [generateInfo]);

    const hasCurrentFrames =
        Boolean(sourceKey) && encodedSourceKey === sourceKey;

    return {
        frameIndex: hasCurrentFrames ? frameIndex : 0,
        bbqrParts: hasCurrentFrames ? bbqrParts : [],
        bcurPart: hasCurrentFrames ? bcurPart : '',
        qrAnimationSpeed,
        setQRAnimationSpeed,
        isMultiFrame: hasCurrentFrames && bbqrParts.length > 1,
        isBcurMultiFrame: hasCurrentFrames && isBcurMultiFrame
    };
};
