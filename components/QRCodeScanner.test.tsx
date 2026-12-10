// Records, per system dialog call, whether it ran inside duringSystemDialog
let mockInsideDialog = false;
const mockDialogCalls: Array<[string, boolean]> = [];
let mockPermissionStatus = 'granted';
let mockPickerResponse: any;

jest.mock('../utils/BackgroundLockUtils', () => ({
    duringSystemDialog: async (task: () => Promise<any>) => {
        mockInsideDialog = true;
        try {
            return await task();
        } finally {
            mockInsideDialog = false;
        }
    }
}));
jest.mock('react-native-vision-camera', () => {
    const Camera: any = () => null;
    Camera.getCameraPermissionStatus = () => mockPermissionStatus;
    Camera.requestCameraPermission = async () => {
        mockDialogCalls.push(['requestCameraPermission', mockInsideDialog]);
        return 'granted';
    };
    return {
        Camera,
        useCameraDevice: () => ({ hasFlash: false }),
        useCodeScanner: (config: any) => config
    };
});
jest.mock('react-native-image-picker', () => ({
    launchImageLibrary: async () => {
        mockDialogCalls.push(['launchImageLibrary', mockInsideDialog]);
        return mockPickerResponse;
    }
}));
jest.mock('react-native-qr-kit', () => ({
    __esModule: true,
    default: {
        decodeBase64: jest.fn(async () => ({
            success: true,
            data: 'lnbc1decoded'
        }))
    }
}));
jest.mock('react-native-gesture-handler', () => ({
    Gesture: { Tap: () => ({ onEnd: () => ({}) }) },
    GestureDetector: ({ children }: any) => children
}));
jest.mock('react-native-reanimated', () => ({
    runOnJS: (fn: any) => fn
}));
// Renders the header's buttons, where the gallery button lives
jest.mock('./Header', () => (props: any) => props.rightComponent ?? null);
jest.mock('../components/Button', () => 'Button');
jest.mock('../utils/HashingUtils', () => ({
    sha256StringToHex: (value: string) => value
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../assets/images/SVG/Flash Off.svg', () => 'Svg');
jest.mock('../assets/images/SVG/Flash On.svg', () => 'Svg');
jest.mock('../assets/images/SVG/Gallery.svg', () => 'Svg');

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import QRKit from 'react-native-qr-kit';

import QRCodeScanner from './QRCodeScanner';

const GALLERY = 'components.QRCodeScanner.chooseFromGallery';

const renderScanner = async () => {
    const handleQRScanned = jest.fn();
    await render(
        <QRCodeScanner
            handleQRScanned={handleQRScanned}
            goBack={jest.fn()}
            navigation={{ addListener: jest.fn() } as any}
        />
    );
    // Let the mount effect's permission check settle
    await act(async () => {});
    return handleQRScanned;
};

describe('QRCodeScanner system dialogs', () => {
    beforeEach(() => {
        mockDialogCalls.length = 0;
        mockPermissionStatus = 'granted';
        (QRKit.decodeBase64 as jest.Mock).mockClear();
    });

    it('asks for camera access with the background lock suppressed', async () => {
        mockPermissionStatus = 'not-determined';

        await renderScanner();

        expect(mockDialogCalls).toEqual([['requestCameraPermission', true]]);
        expect(screen.getByLabelText(GALLERY)).toBeTruthy();
    });

    it('does not ask again once access was granted', async () => {
        await renderScanner();

        expect(mockDialogCalls).toEqual([]);
    });

    it('opens the gallery with the background lock suppressed and reads the picked QR', async () => {
        mockPickerResponse = { assets: [{ base64: 'cXI=' }] };
        const handleQRScanned = await renderScanner();

        await fireEvent.press(screen.getByLabelText(GALLERY));

        expect(mockDialogCalls).toEqual([['launchImageLibrary', true]]);
        expect(QRKit.decodeBase64).toHaveBeenCalledWith('cXI=');
        expect(handleQRScanned).toHaveBeenCalledWith('lnbc1decoded');
    });

    it('does nothing when the gallery is canceled', async () => {
        mockPickerResponse = { didCancel: true };
        const handleQRScanned = await renderScanner();

        await fireEvent.press(screen.getByLabelText(GALLERY));

        expect(mockDialogCalls).toEqual([['launchImageLibrary', true]]);
        expect(QRKit.decodeBase64).not.toHaveBeenCalled();
        expect(handleQRScanned).not.toHaveBeenCalled();
    });
});
