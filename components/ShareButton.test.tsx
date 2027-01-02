import React from 'react';

import { fireEvent, render, screen } from '@testing-library/react-native';

const mockCaptureRef = jest.fn((..._args: any[]) =>
    Promise.resolve('data:image/png;base64,abc')
);
const mockShareOpen = jest.fn((..._args: any[]) => Promise.resolve());
const mockSleep = jest.fn((..._args: any[]) => Promise.resolve());
const mockToggleShareModal = jest.fn();

jest.mock('react-native-qrcode-svg', () => 'QRCode');
jest.mock('react-native-view-shot', () => ({
    captureRef: (...args: any[]) => mockCaptureRef(...args)
}));
jest.mock('react-native-share', () => ({
    open: (...args: any[]) => mockShareOpen(...args)
}));
jest.mock('../utils/SleepUtils', () => ({
    sleep: (...args: any[]) => mockSleep(...args)
}));
jest.mock('@rneui/themed', () => {
    const { Text } = require('react-native');
    return {
        Icon: ({ name }: any) => <Text>{name}</Text>
    };
});
jest.mock('./Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress }: any) => (
        <Pressable onPress={onPress}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (k: string) => k
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));
jest.mock('../stores/Stores', () => ({
    modalStore: {
        toggleShareModal: (...args: any[]) => mockToggleShareModal(...args)
    }
}));

import ShareButton from './ShareButton';

describe('ShareButton', () => {
    beforeEach(() => {
        mockCaptureRef.mockClear();
        mockShareOpen.mockClear();
        mockSleep.mockClear();
        mockToggleShareModal.mockClear();
    });

    it('opens ShareModal with QR and Text options by default', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        await render(
            <ShareButton
                value="cHNidP8BAOriginalPsbt"
                qrRef={null}
                onPress={onPress}
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        expect(onPress).toHaveBeenCalledTimes(1);
        expect(mockToggleShareModal).toHaveBeenCalledWith({
            onShareQR: expect.any(Function),
            onShareText: expect.any(Function),
            onShareGiftLink: undefined
        });
    });

    it('shares text directly when hideShareQR is true and there is no gift link', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        const onShareComplete = jest.fn();
        await render(
            <ShareButton
                value="cHNidP8BAOriginalPsbt"
                qrRef={null}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        expect(onPress).not.toHaveBeenCalled();
        expect(mockToggleShareModal).not.toHaveBeenCalled();
        expect(mockShareOpen).toHaveBeenCalledWith({
            message: 'cHNidP8BAOriginalPsbt'
        });
        expect(onShareComplete).toHaveBeenCalledTimes(1);
    });

    it('opens ShareModal without QR when hideShareQR is true and gift link is provided', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        const onShareGiftLink = jest.fn();
        await render(
            <ShareButton
                value="cashu:tokenPayload"
                qrRef={null}
                onPress={onPress}
                onShareGiftLink={onShareGiftLink}
                hideShareQR
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        expect(onPress).not.toHaveBeenCalled();
        expect(mockToggleShareModal).toHaveBeenCalledWith({
            onShareText: expect.any(Function),
            onShareGiftLink: expect.any(Function)
        });
        expect(mockToggleShareModal.mock.calls[0][0].onShareQR).toBeUndefined();
        mockToggleShareModal.mock.calls[0][0].onShareGiftLink();
        expect(onShareGiftLink).toHaveBeenCalledTimes(1);
    });

    it('shares text directly when hideShareQR becomes true during onPress', async () => {
        const onShareComplete = jest.fn();
        let onPressCalls = 0;

        const Harness = () => {
            const [hideShareQR, setHideShareQR] = React.useState(false);
            const handlePress = () =>
                new Promise<void>((resolve) => {
                    onPressCalls += 1;
                    setHideShareQR(true);
                    setTimeout(resolve, 0);
                });
            return (
                <ShareButton
                    value="02000000oversizedRawTxHex"
                    qrRef={null}
                    onPress={handlePress}
                    onShareComplete={onShareComplete}
                    hideShareQR={hideShareQR}
                    iconOnly
                />
            );
        };

        await render(<Harness />);
        await fireEvent.press(screen.getByText('share'));

        expect(onPressCalls).toBe(1);
        expect(mockToggleShareModal).not.toHaveBeenCalled();
        expect(mockShareOpen).toHaveBeenCalledWith({
            message: '02000000oversizedRawTxHex'
        });
        expect(onShareComplete).toHaveBeenCalledTimes(1);
    });

    it('opens ShareModal without QR when hideShareQR becomes true during onPress with gift link', async () => {
        const onShareGiftLink = jest.fn();
        let onPressCalls = 0;

        const Harness = () => {
            const [hideShareQR, setHideShareQR] = React.useState(false);
            const handlePress = () =>
                new Promise<void>((resolve) => {
                    onPressCalls += 1;
                    setHideShareQR(true);
                    setTimeout(resolve, 0);
                });
            return (
                <ShareButton
                    value="cashu:oversizedToken"
                    qrRef={null}
                    onPress={handlePress}
                    onShareGiftLink={onShareGiftLink}
                    hideShareQR={hideShareQR}
                    iconOnly
                />
            );
        };

        await render(<Harness />);
        await fireEvent.press(screen.getByText('share'));

        expect(onPressCalls).toBe(1);
        expect(mockToggleShareModal).toHaveBeenCalledWith({
            onShareText: expect.any(Function),
            onShareGiftLink: expect.any(Function)
        });
        expect(mockToggleShareModal.mock.calls[0][0].onShareQR).toBeUndefined();
        mockToggleShareModal.mock.calls[0][0].onShareGiftLink();
        expect(onShareGiftLink).toHaveBeenCalledTimes(1);
    });

    it('does not share a QR image when hideShareQR becomes true while ShareModal is open', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        const onShareComplete = jest.fn();
        const qrRef = { current: {} as any };

        const { rerender } = await render(
            <ShareButton
                value="cHNidP8BASmallPsbt"
                qrRef={qrRef}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={false}
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        const { onShareQR } = mockToggleShareModal.mock.calls[0][0];
        expect(onShareQR).toEqual(expect.any(Function));

        await rerender(
            <ShareButton
                value="cHNidP8BAMultiPartPsbt"
                qrRef={qrRef}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={true}
                iconOnly
            />
        );

        await onShareQR();

        expect(mockCaptureRef).not.toHaveBeenCalled();
        expect(mockShareOpen).not.toHaveBeenCalled();
        expect(onShareComplete).toHaveBeenCalledTimes(1);
    });

    it('does not share a QR image when hideShareQR becomes true during the iOS capture delay', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        const onShareComplete = jest.fn();
        const qrRef = { current: {} as any };
        let resolveSleep: () => void = () => {};
        mockSleep.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resolveSleep = resolve;
                })
        );

        const { rerender } = await render(
            <ShareButton
                value="cHNidP8BASmallPsbt"
                qrRef={qrRef}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={false}
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        const { onShareQR } = mockToggleShareModal.mock.calls[0][0];
        const sharePromise = onShareQR();

        await rerender(
            <ShareButton
                value="cHNidP8BAMultiPartPsbt"
                qrRef={qrRef}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={true}
                iconOnly
            />
        );

        resolveSleep();
        await sharePromise;

        expect(mockCaptureRef).not.toHaveBeenCalled();
        expect(mockShareOpen).not.toHaveBeenCalled();
        expect(onShareComplete).toHaveBeenCalledTimes(1);
    });

    it('shares the captured QR image and matching message when payload is unchanged', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        const onShareComplete = jest.fn();
        const qrRef = { current: { id: 'qr-a' } as any };

        await render(
            <ShareButton
                value="cHNidP8BASmallPsbt"
                qrRef={qrRef}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={false}
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        const { onShareQR } = mockToggleShareModal.mock.calls[0][0];
        await onShareQR();

        expect(mockCaptureRef).toHaveBeenCalledTimes(1);
        expect(mockCaptureRef).toHaveBeenCalledWith(qrRef.current, {
            format: 'png',
            quality: 1
        });
        expect(mockShareOpen).toHaveBeenCalledTimes(1);
        expect(mockShareOpen).toHaveBeenCalledWith({
            message: 'cHNidP8BASmallPsbt',
            url: 'data:image/png;base64,abc'
        });
        expect(onShareComplete).toHaveBeenCalledTimes(1);
    });

    it('does not share a mismatched QR image when value changes during captureRef', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        const onShareComplete = jest.fn();
        const qrRef = { current: { id: 'qr-a' } as any };
        let resolveCapture: (data: string) => void = () => {};
        let markCaptureStarted: () => void = () => {};
        const captureStarted = new Promise<void>((resolve) => {
            markCaptureStarted = resolve;
        });
        mockCaptureRef.mockImplementationOnce(
            () =>
                new Promise<string>((resolve) => {
                    resolveCapture = resolve;
                    markCaptureStarted();
                })
        );

        const { rerender } = await render(
            <ShareButton
                value="cHNidP8BASmallPsbtA"
                qrRef={qrRef}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={false}
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        const { onShareQR } = mockToggleShareModal.mock.calls[0][0];
        const sharePromise = onShareQR();
        await captureStarted;

        await rerender(
            <ShareButton
                value="cHNidP8BASmallPsbtB"
                qrRef={qrRef}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={false}
                iconOnly
            />
        );

        resolveCapture('data:image/png;base64,payloadA');
        await sharePromise;

        expect(mockCaptureRef).toHaveBeenCalledTimes(1);
        expect(mockShareOpen).not.toHaveBeenCalled();
        expect(onShareComplete).toHaveBeenCalledTimes(1);
    });

    it('does not share a QR image when qrRef target changes during captureRef', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        const onShareComplete = jest.fn();
        const qrRefA = { current: { id: 'qr-a' } as any };
        const qrRefB = { current: { id: 'qr-b' } as any };
        let resolveCapture: (data: string) => void = () => {};
        let markCaptureStarted: () => void = () => {};
        const captureStarted = new Promise<void>((resolve) => {
            markCaptureStarted = resolve;
        });
        mockCaptureRef.mockImplementationOnce(
            () =>
                new Promise<string>((resolve) => {
                    resolveCapture = resolve;
                    markCaptureStarted();
                })
        );

        const { rerender } = await render(
            <ShareButton
                value="cHNidP8BASmallPsbtA"
                qrRef={qrRefA}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={false}
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        const { onShareQR } = mockToggleShareModal.mock.calls[0][0];
        const sharePromise = onShareQR();
        await captureStarted;

        await rerender(
            <ShareButton
                value="cHNidP8BASmallPsbtA"
                qrRef={qrRefB}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={false}
                iconOnly
            />
        );

        resolveCapture('data:image/png;base64,payloadA');
        await sharePromise;

        expect(mockCaptureRef).toHaveBeenCalledTimes(1);
        expect(mockShareOpen).not.toHaveBeenCalled();
        expect(onShareComplete).toHaveBeenCalledTimes(1);
    });

    it('does not share a QR image when value changes during the iOS capture delay', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        const onShareComplete = jest.fn();
        const qrRef = { current: { id: 'qr-a' } as any };
        let resolveSleep: () => void = () => {};
        mockSleep.mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resolveSleep = resolve;
                })
        );

        const { rerender } = await render(
            <ShareButton
                value="cHNidP8BASmallPsbtA"
                qrRef={qrRef}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={false}
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        const { onShareQR } = mockToggleShareModal.mock.calls[0][0];
        const sharePromise = onShareQR();

        await rerender(
            <ShareButton
                value="cHNidP8BASmallPsbtB"
                qrRef={qrRef}
                onPress={onPress}
                onShareComplete={onShareComplete}
                hideShareQR={false}
                iconOnly
            />
        );

        resolveSleep();
        await sharePromise;

        expect(mockCaptureRef).not.toHaveBeenCalled();
        expect(mockShareOpen).not.toHaveBeenCalled();
        expect(onShareComplete).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])(
        'uses the latest gift link callback and text payload when props change while ShareModal is open (hideShareQR=%s)',
        async (hideShareQR) => {
            const onPress = jest.fn(() => Promise.resolve());
            const giftLinkA = jest.fn();
            const giftLinkB = jest.fn();

            const { rerender } = await render(
                <ShareButton
                    value="cashu:tokenA"
                    qrRef={null}
                    onPress={onPress}
                    onShareGiftLink={giftLinkA}
                    hideShareQR={hideShareQR}
                    iconOnly
                />
            );

            await fireEvent.press(screen.getByText('share'));
            const { onShareText, onShareGiftLink } =
                mockToggleShareModal.mock.calls[0][0];

            await rerender(
                <ShareButton
                    value="cashu:tokenB"
                    qrRef={null}
                    onPress={onPress}
                    onShareGiftLink={giftLinkB}
                    hideShareQR={hideShareQR}
                    iconOnly
                />
            );

            await onShareText();
            onShareGiftLink();

            expect(mockShareOpen).toHaveBeenCalledWith({
                message: 'cashu:tokenB'
            });
            expect(giftLinkA).not.toHaveBeenCalled();
            expect(giftLinkB).toHaveBeenCalledTimes(1);
        }
    );

    it('does not invoke a stale gift link callback if onShareGiftLink is removed while ShareModal is open', async () => {
        const onPress = jest.fn(() => Promise.resolve());
        const giftLinkA = jest.fn();

        const { rerender } = await render(
            <ShareButton
                value="cashu:tokenA"
                qrRef={null}
                onPress={onPress}
                onShareGiftLink={giftLinkA}
                hideShareQR
                iconOnly
            />
        );

        await fireEvent.press(screen.getByText('share'));
        const { onShareGiftLink } = mockToggleShareModal.mock.calls[0][0];

        await rerender(
            <ShareButton
                value="cHNidP8BAOriginalPsbt"
                qrRef={null}
                onPress={onPress}
                onShareGiftLink={undefined}
                hideShareQR
                iconOnly
            />
        );

        onShareGiftLink();

        expect(giftLinkA).not.toHaveBeenCalled();
    });
});
