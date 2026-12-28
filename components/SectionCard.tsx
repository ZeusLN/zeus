import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    LayoutChangeEvent,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
    ViewStyle
} from 'react-native';
import Animated, {
    Easing,
    Extrapolation,
    interpolate,
    runOnJS,
    useAnimatedReaction,
    useAnimatedStyle,
    useSharedValue,
    withTiming
} from 'react-native-reanimated';
import { Icon } from '@rneui/themed';

import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

const MIN_DURATION_MS = 200;
const MAX_DURATION_MS = 400;
const EASING = Easing.bezier(0.4, 0, 0.2, 1);

function getAnimationDuration(contentHeight: number): number {
    'worklet';
    return Math.round(
        Math.min(
            MAX_DURATION_MS,
            Math.max(MIN_DURATION_MS, contentHeight * 0.5 + 160)
        )
    );
}

interface SectionCardProps {
    title?: string;
    // Shows an info button next to the title
    onInfoPress?: () => void;
    // Nested cards use the screen background so they stand out from the
    // card around them
    nested?: boolean;
    // With onToggle the title opens and closes the card. A closed card
    // shows the summary in place of its children.
    expanded?: boolean;
    onToggle?: () => void;
    summary?: React.ReactNode;
    style?: ViewStyle;
    children?: React.ReactNode;
}

function CardTitle({ title, nested }: { title?: string; nested?: boolean }) {
    return (
        <Text
            style={{
                ...styles.title,
                ...(nested ? styles.nestedTitle : {}),
                color: themeColor('secondaryText')
            }}
        >
            {title}
        </Text>
    );
}

function InfoButton({
    onPress,
    afterToggle
}: {
    onPress: () => void;
    afterToggle?: boolean;
}) {
    return (
        <Icon
            name="info"
            onPress={onPress}
            color={themeColor('text')}
            underlayColor="transparent"
            size={26}
            accessibilityLabel={localeString('general.info')}
            containerStyle={afterToggle ? styles.infoAfterToggle : undefined}
        />
    );
}

function CollapsibleSectionCard({
    title,
    onInfoPress,
    nested,
    expanded,
    onToggle,
    summary,
    style,
    children
}: SectionCardProps) {
    const open = !!expanded;
    const hasSummary = summary != null;

    // Defer mounting children until first expand and keep them mounted
    // until the collapse animation finishes so hidden mount effects or
    // autoFocus inputs never fire while closed.
    const [bodyMounted, setBodyMounted] = useState(open);
    const showBody = open || bodyMounted;
    const isOpenRef = useRef(open);
    isOpenRef.current = open;

    const isOpen = useSharedValue(open);
    const progress = useSharedValue(open ? 1 : 0);
    const bodyHeight = useSharedValue(-1);
    const summaryHeight = useSharedValue(-1);

    const handleCollapseEnd = useCallback(() => {
        if (!isOpenRef.current) {
            setBodyMounted(false);
        }
    }, []);

    useEffect(() => {
        if (open) {
            setBodyMounted(true);
        }
        isOpen.value = open;
    }, [open, isOpen]);

    useEffect(() => {
        if (!showBody) {
            bodyHeight.value = -1;
        }
    }, [showBody, bodyHeight]);

    useEffect(() => {
        if (!hasSummary) {
            summaryHeight.value = -1;
        }
    }, [hasSummary, summaryHeight]);

    useAnimatedReaction(
        () => ({ open: isOpen.value, h: bodyHeight.value }),
        (current, previous) => {
            if (previous === null) return;

            const s = summaryHeight.value > 0 ? summaryHeight.value : 0;

            if (current.open) {
                if (current.h < 0) return;
                const openedNow = !previous.open;
                const measuredWhileOpening =
                    previous.h < 0 && progress.value < 1;
                if (openedNow || measuredWhileOpening) {
                    const delta = Math.abs(current.h - s) || current.h || s;
                    progress.value = withTiming(1, {
                        duration: getAnimationDuration(delta),
                        easing: EASING
                    });
                }
            } else if (previous.open) {
                if (progress.value === 0) {
                    runOnJS(handleCollapseEnd)();
                    return;
                }
                const b = current.h > 0 ? current.h : 0;
                const delta = Math.abs(b - s) || b || s;
                progress.value = withTiming(
                    0,
                    {
                        duration: getAnimationDuration(delta),
                        easing: EASING
                    },
                    (finished) => {
                        if (finished) {
                            runOnJS(handleCollapseEnd)();
                        }
                    }
                );
            }
        }
    );

    const handleBodyLayout = useCallback(
        (e: LayoutChangeEvent) => {
            const measured = e.nativeEvent.layout.height;
            if (measured >= 0) {
                bodyHeight.value = measured;
            }
        },
        [bodyHeight]
    );

    const handleSummaryLayout = useCallback(
        (e: LayoutChangeEvent) => {
            const measured = e.nativeEvent.layout.height;
            if (measured >= 0) {
                summaryHeight.value = measured;
            }
        },
        [summaryHeight]
    );

    const caretStyle = useAnimatedStyle(() => ({
        transform: [{ rotate: `${progress.value * 180}deg` }]
    }));

    const bodyStyle = useAnimatedStyle(() => {
        const h = bodyHeight.value;
        if (h < 0) {
            return { height: 0, opacity: 0 };
        }
        const p = progress.value;
        const opacityRange = summaryHeight.value > 0 ? [0.15, 0.65] : [0, 0.4];
        return {
            height: h * p,
            opacity: interpolate(p, opacityRange, [0, 1], Extrapolation.CLAMP)
        };
    });

    const summaryStyle = useAnimatedStyle(() => {
        const h = summaryHeight.value;
        if (h < 0) {
            return { height: 0, opacity: 0 };
        }
        const p = progress.value;
        return {
            height: h * (1 - p),
            opacity: interpolate(p, [0, 0.35], [1, 0], Extrapolation.CLAMP)
        };
    });

    return (
        <View
            style={{
                ...styles.card,
                backgroundColor: nested
                    ? themeColor('background')
                    : themeColor('secondary'),
                ...style
            }}
        >
            {(title || onInfoPress) && (
                <View style={styles.header}>
                    <TouchableOpacity
                        style={styles.toggle}
                        onPress={onToggle}
                        accessibilityRole="button"
                        accessibilityLabel={title}
                        accessibilityState={{ expanded: open }}
                    >
                        <CardTitle title={title} nested={nested} />
                        <Animated.View style={caretStyle}>
                            <Icon
                                name="expand-more"
                                color={themeColor('secondaryText')}
                                size={26}
                                accessible={false}
                            />
                        </Animated.View>
                    </TouchableOpacity>
                    {onInfoPress && (
                        <InfoButton onPress={onInfoPress} afterToggle />
                    )}
                </View>
            )}
            {hasSummary && (
                <Animated.View
                    style={[styles.animatedSlot, summaryStyle]}
                    pointerEvents={open ? 'none' : 'auto'}
                    accessibilityElementsHidden={open}
                    importantForAccessibility={
                        open ? 'no-hide-descendants' : 'auto'
                    }
                >
                    <View
                        onLayout={handleSummaryLayout}
                        style={styles.innerWrapper}
                    >
                        <TouchableOpacity
                            style={styles.summary}
                            onPress={onToggle}
                            disabled={open}
                            accessibilityRole="button"
                            accessibilityHint={title}
                        >
                            {summary}
                        </TouchableOpacity>
                    </View>
                </Animated.View>
            )}
            {showBody && (
                <Animated.View
                    style={[styles.animatedSlot, bodyStyle]}
                    pointerEvents={open ? 'auto' : 'none'}
                    accessibilityElementsHidden={!open}
                    importantForAccessibility={
                        open ? 'auto' : 'no-hide-descendants'
                    }
                >
                    <View
                        onLayout={handleBodyLayout}
                        style={styles.innerWrapper}
                    >
                        {children}
                    </View>
                </Animated.View>
            )}
        </View>
    );
}

export default function SectionCard(props: SectionCardProps) {
    if (props.onToggle) {
        return <CollapsibleSectionCard {...props} />;
    }

    const { title, onInfoPress, nested, style, children } = props;

    return (
        <View
            style={{
                ...styles.card,
                backgroundColor: nested
                    ? themeColor('background')
                    : themeColor('secondary'),
                ...style
            }}
        >
            {(title || onInfoPress) && (
                <View style={styles.header}>
                    <CardTitle title={title} nested={nested} />
                    {onInfoPress && <InfoButton onPress={onInfoPress} />}
                </View>
            )}
            {children}
        </View>
    );
}

const styles = StyleSheet.create({
    card: {
        borderRadius: 15,
        padding: 20
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between'
    },
    toggle: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center'
    },
    title: {
        flex: 1,
        fontSize: 18,
        fontFamily: 'Roboto-Medium'
    },
    nestedTitle: {
        fontSize: 16
    },
    infoAfterToggle: {
        marginLeft: 10
    },
    animatedSlot: {
        width: '100%',
        overflow: 'hidden'
    },
    innerWrapper: {
        width: '100%',
        position: 'absolute'
    },
    summary: {
        paddingTop: 15
    }
});
