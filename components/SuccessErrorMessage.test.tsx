import React from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
    NavigationContext,
    NavigationRouteContext
} from '@react-navigation/native';

jest.mock('@rneui/themed', () => ({ Icon: 'Icon' }));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#ffffff')
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: jest.fn((key: string) => key)
}));
jest.mock('../utils/UrlUtils', () => ({ goToUrl: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({
    initialWindowMetrics: { insets: { top: 40 } },
    useSafeAreaInsets: () => ({ top: 40 })
}));

import {
    ErrorMessage,
    SuccessMessage,
    WarningMessage,
    getVisibleFraction
} from './SuccessErrorMessage';
import { clearHeaderBottom, setHeaderBottom } from '../utils/HeaderLayoutUtils';
import ErrorBannerHost, {
    hideErrorBanner,
    showErrorBanner
} from './ErrorBanner';

const BANNER_ID = 'error-banner';
let measuredY = 300;

// the first match in the tree, ahead of the banner's copy of the message
const isInlineHidden = () => {
    let node: any = screen.getAllByText('Oops', {
        includeHiddenElements: true
    })[0];
    while (node && node.props.accessibilityElementsHidden === undefined) {
        node = node.parent;
    }
    return node?.props.accessibilityElementsHidden;
};

const bannerTop = () =>
    StyleSheet.flatten(screen.getByTestId(BANNER_ID).parent?.props.style).top;

const mockNavigation = (initiallyFocused = true) => {
    const listeners: Record<string, () => void> = {};
    const state = { focused: initiallyFocused };
    return {
        listeners,
        // navigation is no longer focused by the time it emits blur
        blur: () => {
            state.focused = false;
            listeners.blur?.();
        },
        navigation: {
            isFocused: jest.fn(() => state.focused),
            addListener: jest.fn((event: string, callback: () => void) => {
                listeners[event] = callback;
                return () => delete listeners[event];
            })
        }
    };
};

const advance = (ms: number) =>
    act(async () => {
        jest.advanceTimersByTime(ms);
    });
const flushFrame = () => advance(120);

describe('SuccessErrorMessage', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        measuredY = 300;
        jest.spyOn(View.prototype as any, 'measureInWindow').mockImplementation(
            (callback: any) => callback(0, measuredY, 300, 60)
        );
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it('does not show the banner when the error is on screen', async () => {
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('shows the banner when the error is scrolled off screen', async () => {
        measuredY = -200;
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();
        expect(isInlineHidden()).toBe(true);
    });

    it('brings the inline error back when the banner times out', async () => {
        measuredY = -200;
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        await advance(8000);
        await advance(300);

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
        expect(isInlineHidden()).toBe(false);
    });

    it('keeps a plain error inline when its banner is closed', async () => {
        measuredY = -200;
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        await fireEvent.press(screen.getByLabelText('general.close'));
        await advance(300);

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
        expect(screen.getByText('Oops')).toBeTruthy();
        expect(isInlineHidden()).toBe(false);
    });

    it('keeps a parent retry button working after the banner is closed', async () => {
        measuredY = -200;
        const retry = jest.fn();
        const { TouchableOpacity } = require('react-native');
        await render(
            <>
                <TouchableOpacity accessibilityLabel="retry" onPress={retry}>
                    <ErrorMessage message="Oops" />
                </TouchableOpacity>
                <ErrorBannerHost />
            </>
        );
        await flushFrame();
        await fireEvent.press(screen.getByLabelText('general.close'));
        await advance(300);

        await fireEvent.press(screen.getByLabelText('retry'));
        expect(retry).toHaveBeenCalledTimes(1);
        expect(screen.getByText('Oops')).toBeTruthy();
    });

    it('dismisses a dismissable error when its banner is closed', async () => {
        measuredY = -200;
        await render(
            <>
                <ErrorMessage message="Oops" dismissable />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        await fireEvent.press(screen.getByLabelText('general.close'));
        await advance(300);

        expect(
            screen.queryByText('Oops', { includeHiddenElements: true })
        ).toBeNull();
    });

    it('lets a dismissable screen clear its error from the banner', async () => {
        measuredY = -200;
        const onPress = jest.fn();
        await render(
            <>
                <ErrorMessage message="Oops" dismissable onPress={onPress} />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        await fireEvent.press(screen.getByLabelText('general.close'));

        expect(onPress).toHaveBeenCalledTimes(1);
    });

    it('does not fire onPress when the banner closes a plain error', async () => {
        measuredY = -200;
        const onPress = jest.fn();
        await render(
            <>
                <ErrorMessage message="Oops" onPress={onPress} />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        await fireEvent.press(screen.getByLabelText('general.close'));

        expect(onPress).not.toHaveBeenCalled();
    });

    it('shows a different error after the banner was closed', async () => {
        measuredY = -200;
        const Host = ({ error }: { error: string }) => (
            <>
                <ErrorMessage message={error} />
                <ErrorBannerHost />
            </>
        );
        const { rerender } = await render(<Host error="Oops" />);
        await flushFrame();
        await fireEvent.press(screen.getByLabelText('general.close'));
        await advance(300);

        await rerender(<Host error="Other" />);
        await flushFrame();

        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();
    });

    it('swaps to the inline error when it is scrolled into view', async () => {
        measuredY = -200;
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();
        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();

        measuredY = 300;
        await flushFrame();
        await advance(300);

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
        expect(isInlineHidden()).toBe(false);
    });

    it('shows the banner when a visible error is scrolled away', async () => {
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();
        expect(screen.queryByTestId(BANNER_ID)).toBeNull();

        measuredY = -200;
        await flushFrame();

        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();
    });

    it('keeps the current view while the error rests at the edge', async () => {
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        // about three quarters of the 60pt card is below the header
        measuredY = 40 + 56 - 15;
        await flushFrame();
        expect(screen.queryByTestId(BANNER_ID)).toBeNull();

        measuredY = -200;
        await flushFrame();
        measuredY = 40 + 56 - 15;
        await flushFrame();
        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();
    });

    it('does not bring a closed banner back on scroll', async () => {
        measuredY = -200;
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        await fireEvent.press(screen.getByLabelText('general.close'));
        await advance(300);
        measuredY = 300;
        await flushFrame();
        measuredY = -200;
        await flushFrame();

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('removes the banner when the error is cleared', async () => {
        measuredY = -200;
        const Host = ({ error }: { error?: string }) => (
            <>
                {!!error && <ErrorMessage message={error} />}
                <ErrorBannerHost />
            </>
        );
        const { rerender } = await render(<Host error="Oops" />);
        await flushFrame();
        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();

        await rerender(<Host />);
        await advance(300);

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('shows an error raised before the host subscribed', async () => {
        showErrorBanner(9001, 'Early', () => {});
        await render(<ErrorBannerHost />);
        await flushFrame();

        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();
        expect(screen.getByText('Early')).toBeTruthy();

        await act(async () => hideErrorBanner(9001));
    });

    it('does not truncate a long error in the banner', async () => {
        const message = 'Long error. '.repeat(40);
        showErrorBanner(9002, message, () => {});
        await render(<ErrorBannerHost />);
        await flushFrame();

        expect(screen.getByText(message.trim())).not.toHaveProp(
            'numberOfLines'
        );

        await act(async () => hideErrorBanner(9002));
    });

    it('keeps a long error up for longer before timing out', async () => {
        const message = 'Long error. '.repeat(40);
        showErrorBanner(9003, message, () => {});
        await render(<ErrorBannerHost />);
        await advance(8300);
        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();

        await advance(21000);
        await advance(300);
        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('never promotes a warning to the banner', async () => {
        measuredY = -200;
        await render(
            <>
                <WarningMessage message="Careful" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('shows a new error after a previous one was dismissed', async () => {
        const { rerender } = await render(
            <ErrorMessage message="One" dismissable />
        );
        await fireEvent.press(screen.getByText('One'));
        expect(screen.queryByText('One')).toBeNull();

        await rerender(<ErrorMessage message="Two" dismissable />);

        expect(screen.getByText('Two')).toBeTruthy();
    });

    it('does not show a banner while its screen is not focused', async () => {
        measuredY = -200;
        const { navigation } = mockNavigation(false);
        await render(
            <>
                <NavigationContext.Provider value={navigation as any}>
                    <ErrorMessage message="Oops" />
                </NavigationContext.Provider>
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('hides the banner when its screen loses focus', async () => {
        measuredY = -200;
        const { navigation, blur } = mockNavigation();
        await render(
            <>
                <NavigationContext.Provider value={navigation as any}>
                    <ErrorMessage message="Oops" />
                </NavigationContext.Provider>
                <ErrorBannerHost />
            </>
        );
        await flushFrame();
        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();

        await act(async () => blur());
        await advance(300);

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('shows the banner when the keyboard covers the error', async () => {
        measuredY = 300;
        jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
        jest.spyOn(Keyboard, 'metrics').mockReturnValue({
            screenX: 0,
            screenY: 250,
            width: 300,
            height: 400
        });
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();
    });

    it('shows the previous error again, with a new timeout, when the newer one hides', async () => {
        showErrorBanner(9101, 'First', () => {});
        await render(<ErrorBannerHost />);
        await advance(5000);
        showErrorBanner(9102, 'Second', () => {});
        await advance(300);
        expect(screen.getByText('Second')).toBeTruthy();

        await act(async () => hideErrorBanner(9102));
        await advance(300);
        expect(screen.getByText('First')).toBeTruthy();

        // 5s had passed on First before Second: it gets a full timeout again
        await advance(5000);
        expect(screen.getByText('First')).toBeTruthy();
        await advance(3000);
        await advance(300);
        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('does not bring a timed-out banner back on scroll', async () => {
        measuredY = -200;
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();
        await advance(8000);
        await advance(300);
        expect(screen.queryByTestId(BANNER_ID)).toBeNull();

        measuredY = 300;
        await flushFrame();
        measuredY = -200;
        await flushFrame();

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('shows the banner again for the same error after it was cleared', async () => {
        measuredY = -200;
        const Host = ({ error }: { error?: string }) => (
            <>
                {<ErrorMessage message={error} />}
                <ErrorBannerHost />
            </>
        );
        const { rerender } = await render(<Host error="Oops" />);
        await flushFrame();
        await fireEvent.press(screen.getByLabelText('general.close'));
        await advance(300);

        // a retry clears the error, then fails with the same text
        await rerender(<Host />);
        await flushFrame();
        await rerender(<Host error="Oops" />);
        await flushFrame();

        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();
    });

    it('updates the banner in place when the error text changes', async () => {
        measuredY = -200;
        const Host = ({ error }: { error: string }) => (
            <>
                <ErrorMessage message={error} />
                <ErrorBannerHost />
            </>
        );
        const { rerender } = await render(<Host error="Oops" />);
        await flushFrame();
        expect(screen.getAllByText('Oops').length).toBeGreaterThan(0);

        await rerender(<Host error="Oops again" />);
        await advance(10);

        // no fade out and back in: the banner stays up with the new text,
        // and the inline message stays hidden
        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();
        expect(
            screen.getAllByText('Oops again', { includeHiddenElements: true })
                .length
        ).toBe(2);
        let inline: any = screen.getAllByText('Oops again', {
            includeHiddenElements: true
        })[0];
        while (inline && inline.props.accessibilityElementsHidden === undefined)
            inline = inline.parent;
        expect(inline.props.accessibilityElementsHidden).toBe(true);
    });

    it('never promotes a success message to the banner', async () => {
        measuredY = -200;
        await render(
            <>
                <SuccessMessage message="Done" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });

    it('places the banner below its screen header', async () => {
        measuredY = -200;
        setHeaderBottom('route-1', 150);
        await render(
            <>
                <NavigationRouteContext.Provider
                    value={{ key: 'route-1', name: 'Send' } as any}
                >
                    <ErrorMessage message="Oops" />
                </NavigationRouteContext.Provider>
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(bannerTop()).toBe(158);
        clearHeaderBottom('route-1');
    });

    it('places the banner below the safe area when there is no header', async () => {
        measuredY = -200;
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(bannerTop()).toBe(48);
    });

    it('treats an error under its screen header as hidden', async () => {
        // the 60pt card sits from 100 to 160, the header ends at 150
        measuredY = 100;
        setHeaderBottom('route-2', 150);
        await render(
            <>
                <NavigationRouteContext.Provider
                    value={{ key: 'route-2', name: 'Send' } as any}
                >
                    <ErrorMessage message="Oops" />
                </NavigationRouteContext.Provider>
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(screen.getByTestId(BANNER_ID)).toBeTruthy();
        clearHeaderBottom('route-2');
    });

    it('keeps a fully visible error near the top inline on a screen with no header', async () => {
        measuredY = 50;
        await render(
            <>
                <ErrorMessage message="Oops" />
                <ErrorBannerHost />
            </>
        );
        await flushFrame();

        expect(screen.queryByTestId(BANNER_ID)).toBeNull();
    });
});

describe('getVisibleFraction', () => {
    afterEach(() => jest.restoreAllMocks());

    it('counts only the part below the header', () => {
        expect(getVisibleFraction(100, 60, 130)).toBe(0.5);
        expect(getVisibleFraction(40, 60, 100)).toBe(0);
        expect(getVisibleFraction(200, 60, 100)).toBe(1);
    });

    it('counts only the part above the keyboard', () => {
        jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
        jest.spyOn(Keyboard, 'metrics').mockReturnValue({
            screenX: 0,
            screenY: 230,
            width: 300,
            height: 400
        });
        expect(getVisibleFraction(200, 60, 100)).toBe(0.5);
        expect(getVisibleFraction(300, 60, 100)).toBe(0);
    });

    it('is 0 for a message with no height', () => {
        expect(getVisibleFraction(200, 0, 100)).toBe(0);
    });
});
