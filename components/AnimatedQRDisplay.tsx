import * as React from 'react';
import { View } from 'react-native';

import CollapsedQR from './CollapsedQR';
import QRFormatSelector from './QRFormatSelector';

import {
    useQRAnimation,
    QREncoderType,
    BBQrFileType
} from '../hooks/useQRAnimation';
import { SINGLE_FRAME_QR_MAX_LEN } from '../utils/QRAnimationUtils';

type QRFormat = 'single' | 'bcur' | 'bbqr';

interface AnimatedQRDisplayProps {
    data: string;
    encoderType: QREncoderType;
    fileType: BBQrFileType;
    copyValue?: string;
    valuePrefix?: string;
    hideSingleFrame?: boolean;
    onShareGiftLink?: () => void;
}

const AnimatedQRDisplay: React.FC<AnimatedQRDisplayProps> = ({
    data,
    encoderType,
    fileType,
    copyValue,
    valuePrefix = '',
    hideSingleFrame = false,
    onShareGiftLink
}) => {
    const [selectedFormat, setSelectedFormat] =
        React.useState<QRFormat>('single');

    // Payloads beyond single-QR capacity can only be shown as animated frames;
    // rendering them as one QR throws in react-native-qrcode-svg
    const hideSingle = hideSingleFrame || data.length > SINGLE_FRAME_QR_MAX_LEN;

    const availableFormats: QRFormat[] = hideSingle
        ? ['bcur', 'bbqr']
        : ['single', 'bcur', 'bbqr'];

    const activeFormat: QRFormat = availableFormats.includes(selectedFormat)
        ? selectedFormat
        : availableFormats[0];
    const selectedIndex = availableFormats.indexOf(activeFormat);

    const handleSelectFormat = (index: number) => {
        const format = availableFormats[index];
        if (format) {
            setSelectedFormat(format);
        }
    };

    const {
        frameIndex,
        bbqrParts,
        bcurPart,
        qrAnimationSpeed,
        setQRAnimationSpeed,
        isMultiFrame,
        isBcurMultiFrame
    } = useQRAnimation({
        data,
        encoderType,
        fileType
    });

    const isSingleFrameSelected = activeFormat === 'single';
    const isBcurSelected = activeFormat === 'bcur';
    const isBbqrSelected = activeFormat === 'bbqr';

    const getQRValue = (): string => {
        if (!data) {
            return '';
        }
        if (isSingleFrameSelected) {
            return valuePrefix ? `${valuePrefix}${data}` : data;
        }
        if (isBcurSelected) {
            return bcurPart;
        }
        return bbqrParts[frameIndex] || '';
    };

    const getCopyValue = (): string => {
        if (copyValue) return copyValue;
        return valuePrefix ? `${valuePrefix}${data}` : data;
    };

    const qrValue = getQRValue();
    const originalValue = getCopyValue();
    const isAnimatedMultiFrame =
        (isBcurSelected && isBcurMultiFrame) ||
        (isBbqrSelected && isMultiFrame);

    return (
        <>
            <QRFormatSelector
                selectedIndex={selectedIndex}
                onSelect={handleSelectFormat}
                hideSingleFrame={hideSingle}
            />
            <View style={{ margin: 10 }}>
                <CollapsedQR
                    value={qrValue}
                    displayValue={originalValue}
                    copyValue={originalValue}
                    showSpeed={isAnimatedMultiFrame}
                    hideShareQR={isAnimatedMultiFrame || !qrValue}
                    truncateLongValue
                    expanded
                    qrAnimationSpeed={qrAnimationSpeed}
                    onQRAnimationSpeedChange={setQRAnimationSpeed}
                    onShareGiftLink={onShareGiftLink}
                />
            </View>
        </>
    );
};

export default AnimatedQRDisplay;
