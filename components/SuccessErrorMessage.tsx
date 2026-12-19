import React, { useContext, useEffect, useRef, useState } from 'react';
import {
    Animated,
    Dimensions,
    Keyboard,
    LayoutAnimation,
    StyleSheet,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import {
    NavigationContext,
    NavigationRouteContext
} from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
    ANIMATION_DURATION,
    hideErrorBanner,
    showErrorBanner
} from './ErrorBanner';

import UrlUtils from '../utils/UrlUtils';
import { getHeaderBottom } from '../utils/HeaderLayoutUtils';

// How often the mounted errors check whether scrolling has moved them on or
// off screen. React Native has no way to observe this without the screen's
// ScrollView taking part.
const POSITION_CHECK_INTERVAL = 100;
// The gap between these keeps a message resting at the edge of the screen from
// flickering between the inline message and the banner.
const SHOW_BANNER_BELOW = 0.5;
const HIDE_BANNER_ABOVE = 0.9;

let nextBannerId = 0;

// One timer runs the position checks of every mounted error, and only while
// there is one to check.
const positionChecks = new Set<() => void>();
let positionTimer: ReturnType<typeof setInterval> | undefined;

const addPositionCheck = (check: () => void) => {
    positionChecks.add(check);
    if (!positionTimer) {
        positionTimer = setInterval(
            () => positionChecks.forEach((c) => c()),
            POSITION_CHECK_INTERVAL
        );
    }
    return () => {
        positionChecks.delete(check);
        if (!positionChecks.size && positionTimer) {
            clearInterval(positionTimer);
            positionTimer = undefined;
        }
    };
};

/**
 * The share of a message, `height` tall at window position `y`, that can be
 * seen between `top` (where its screen's header ends, or the safe area when
 * there is no header) and the keyboard or the bottom of the window.
 */
export const getVisibleFraction = (y: number, height: number, top: number) => {
    if (height <= 0) return 0;
    const windowHeight = Dimensions.get('window').height;
    const bottom = Keyboard.isVisible()
        ? Keyboard.metrics()?.screenY ?? windowHeight
        : windowHeight;
    const visible = Math.min(y + height, bottom) - Math.max(y, top);
    return Math.max(visible, 0) / height;
};

interface MessageProps {
    message?: string;
    fontSize?: number;
    link?: string;
    dismissable?: boolean;
    onPress?: () => void;
}

interface VariantProps extends MessageProps {
    fieldStyle: object;
    // repeat the message in a floating banner when it is off-screen
    showBanner?: boolean;
}

const Message = ({
    message,
    fontSize,
    link,
    dismissable,
    onPress,
    fieldStyle,
    showBanner
}: VariantProps) => {
    // keyed by message so that dismissing one error can't hide the next one
    const [dismissedMessage, setDismissedMessage] = useState<string>();
    const isDismissed = !!message && dismissedMessage === message;
    const [isInBanner, setIsInBanner] = useState(false);
    const [bannerId] = useState(() => ++nextBannerId);

    const navigation = useContext(NavigationContext);
    const routeKey = useContext(NavigationRouteContext)?.key;
    const insets = useSafeAreaInsets();
    const containerRef = useRef<View>(null);
    const inlineOpacity = useRef(new Animated.Value(1)).current;

    // the current props, for the position check and the banner's onHide,
    // which outlive the render they were created in
    const latest = useRef({ message, dismissable, onPress, routeKey });
    latest.current = { message, dismissable, onPress, routeKey };
    const topRef = useRef(insets.top);
    topRef.current = getHeaderBottom(routeKey) ?? insets.top;

    const inBanner = useRef(false);
    const hidingFromScroll = useRef(false);
    // A banner that was closed or timed out is not brought back by
    // scrolling, until the error is cleared or its text changes
    const retiredMessage = useRef<string | undefined>(undefined);

    const onBannerHide = useRef((closedByUser: boolean) => {
        inBanner.current = false;
        setIsInBanner(false);
        if (hidingFromScroll.current) return;
        const current = latest.current;
        retiredMessage.current = current.message;
        // A non-dismissable error only loses its banner; its inline message
        // comes back. A dismissable one is dismissed, as when it is tapped:
        // onPress is how its screen clears it.
        if (closedByUser && current.dismissable) {
            LayoutAnimation.easeInEaseOut();
            if (current.onPress) current.onPress();
            else setDismissedMessage(current.message);
        }
    }).current;

    const hideFromScroll = useRef(() => {
        hidingFromScroll.current = true;
        hideErrorBanner(bannerId);
        hidingFromScroll.current = false;
    }).current;

    const active = !!showBanner && !!message && !isDismissed;

    useEffect(() => {
        if (!message) retiredMessage.current = undefined;
    }, [message]);

    // A text change while the banner is up updates the banner in place
    useEffect(() => {
        if (inBanner.current && message) {
            showErrorBanner(
                bannerId,
                message,
                onBannerHide,
                getHeaderBottom(routeKey)
            );
        }
    }, [bannerId, message, onBannerHide, routeKey]);

    useEffect(() => {
        if (!active) return;
        let cancelled = false;

        const check = () => {
            if (navigation && !navigation.isFocused()) return;
            const current = latest.current.message;
            if (!current || retiredMessage.current === current) return;
            containerRef.current?.measureInWindow?.((_x, y, width, height) => {
                if (cancelled || (!width && !height)) return;
                const visibleFraction = getVisibleFraction(
                    y,
                    height,
                    topRef.current
                );
                if (!inBanner.current && visibleFraction <= SHOW_BANNER_BELOW) {
                    inBanner.current = true;
                    setIsInBanner(true);
                    showErrorBanner(
                        bannerId,
                        current,
                        onBannerHide,
                        getHeaderBottom(latest.current.routeKey)
                    );
                } else if (
                    inBanner.current &&
                    visibleFraction >= HIDE_BANNER_ABOVE
                ) {
                    hideFromScroll();
                }
            });
        };

        const removeCheck = addPositionCheck(check);
        // a banner never outlives its screen
        const unsubscribeBlur = navigation?.addListener('blur', hideFromScroll);

        return () => {
            cancelled = true;
            removeCheck();
            unsubscribeBlur?.();
            hideFromScroll();
        };
    }, [active, bannerId, hideFromScroll, navigation, onBannerHide]);

    useEffect(() => {
        Animated.timing(inlineOpacity, {
            toValue: isInBanner ? 0 : 1,
            duration: ANIMATION_DURATION,
            useNativeDriver: true
        }).start();
    }, [inlineOpacity, isInBanner]);

    if (isDismissed) return <></>;

    const handlePress = onPress
        ? onPress
        : dismissable
        ? () => setDismissedMessage(message)
        : link
        ? () => UrlUtils.goToUrl(link)
        : undefined;

    const text = (
        <Text style={[styles.field, fieldStyle, { fontSize: fontSize || 20 }]}>
            {message}
        </Text>
    );

    // The banner takes over from the inline message while it's up. The inline
    // message keeps its space so that the content below it doesn't jump, and
    // comes back when the banner goes away.
    return (
        <Animated.View
            ref={containerRef}
            collapsable={false}
            accessibilityElementsHidden={isInBanner}
            importantForAccessibility={
                isInBanner ? 'no-hide-descendants' : 'auto'
            }
            style={[styles.container, { opacity: inlineOpacity }]}
        >
            {handlePress ? (
                <TouchableOpacity
                    style={styles.field}
                    disabled={isInBanner}
                    onPress={handlePress}
                >
                    {text}
                </TouchableOpacity>
            ) : (
                text
            )}
        </Animated.View>
    );
};

const SuccessMessage = (props: MessageProps) => (
    <Message {...props} fieldStyle={styles.successField} />
);

const WarningMessage = (props: MessageProps) => (
    <Message {...props} fieldStyle={styles.warningField} />
);

const ErrorMessage = (props: MessageProps) => (
    <Message {...props} fieldStyle={styles.errorField} showBanner />
);

const styles = StyleSheet.create({
    container: {
        width: '100%'
    },
    field: {
        fontFamily: 'Roboto-Regular',
        width: '100%',
        top: 10,
        borderRadius: 6,
        marginBottom: 20,
        padding: 15,
        textAlign: 'center'
    },
    successField: {
        color: '#41CF3E',
        backgroundColor: '#273832'
    },
    warningField: {
        color: '#FFD60A',
        backgroundColor: '#3A3520'
    },
    errorField: {
        color: '#E14C4C',
        backgroundColor: '#372C33'
    }
});

export { SuccessMessage, WarningMessage, ErrorMessage };
