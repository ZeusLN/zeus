import React, { useEffect, useRef, useState } from 'react';
import {
    Animated,
    Easing,
    LayoutChangeEvent,
    StyleSheet,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import { BottomTabBarProps } from '@react-navigation/bottom-tabs';

import { LiquidGlassView } from '@callstack/liquid-glass';

import { getLiquidGlassColorScheme } from '../../utils/LiquidGlassUtils';
import { themeColor } from '../../utils/ThemeUtils';

const SLIDE_DURATION_MS = 200;
const BAR_HEIGHT = 50;
const BAR_RADIUS = BAR_HEIGHT / 2;
const CAPSULE_INSET = 5;
const CAPSULE_RADIUS = BAR_RADIUS - CAPSULE_INSET;

interface GlassChannelsTabBarProps extends BottomTabBarProps {
    visible: boolean;
}

// Floating Liquid Glass sub-tab bar for ChannelsPane (Open/Pending/Closed)
// with a sliding selection capsule behind the tabs to match ToggleButton
// and the 'shift' content transition.
const GlassChannelsTabBar = ({
    state,
    descriptors,
    navigation,
    visible
}: GlassChannelsTabBarProps) => {
    const routeCount = state.routes.length;
    const activeIndex = state.index;

    const [barWidth, setBarWidth] = useState(0);
    const hasLayout = barWidth > 0;
    const slideAnim = useRef(new Animated.Value(activeIndex)).current;
    const prevIndexRef = useRef(activeIndex);

    useEffect(() => {
        if (!hasLayout) {
            slideAnim.setValue(activeIndex);
            prevIndexRef.current = activeIndex;
            return;
        }
        if (prevIndexRef.current !== activeIndex) {
            prevIndexRef.current = activeIndex;
            const animation = Animated.timing(slideAnim, {
                toValue: activeIndex,
                duration: SLIDE_DURATION_MS,
                easing: Easing.out(Easing.cubic),
                useNativeDriver: true
            });
            animation.start();
            return () => animation.stop();
        }
    }, [activeIndex, hasLayout, slideAnim]);

    const handleLayout = (event: LayoutChangeEvent) => {
        const nextWidth = event.nativeEvent.layout.width;
        if (nextWidth > 0 && nextWidth !== barWidth) {
            setBarWidth(nextWidth);
        }
    };

    const segmentWidth = routeCount > 0 ? barWidth / routeCount : 0;
    const capsuleWidth = Math.max(0, segmentWidth - CAPSULE_INSET * 2);
    const translateX =
        routeCount > 1
            ? slideAnim.interpolate({
                  inputRange: [0, routeCount - 1],
                  outputRange: [0, (routeCount - 1) * segmentWidth]
              })
            : 0;
    const capsuleColor = themeColor('secondary');

    return (
        <View
            testID="glass-channels-tab-bar"
            style={styles.container}
            onLayout={handleLayout}
            accessibilityRole="tablist"
        >
            {/* The glass effect stops drawing once the hidden container
                (opacity 0) is shown again, so mount a fresh glass view
                each time Channels is shown. */}
            {visible && (
                <LiquidGlassView
                    pointerEvents="none"
                    style={[StyleSheet.absoluteFill, styles.glassBackground]}
                    effect="regular"
                    colorScheme={getLiquidGlassColorScheme()}
                />
            )}
            {hasLayout && routeCount > 0 && (
                <Animated.View
                    pointerEvents="none"
                    testID="glass-channels-tab-capsule"
                    style={[
                        styles.capsule,
                        {
                            width: capsuleWidth,
                            backgroundColor: capsuleColor,
                            transform: [{ translateX }]
                        }
                    ]}
                />
            )}
            <View style={styles.tabRow}>
                {state.routes.map((route, index) => {
                    const focused = index === activeIndex;
                    const { options } = descriptors[route.key];
                    const color = focused
                        ? options.tabBarActiveTintColor ?? themeColor('text')
                        : options.tabBarInactiveTintColor ?? 'gray';
                    const fallbackLabel =
                        typeof options.tabBarLabel === 'string'
                            ? options.tabBarLabel
                            : options.title ?? route.name;
                    const accessibilityLabel =
                        options.tabBarAccessibilityLabel ?? fallbackLabel;

                    const onPress = () => {
                        const event = navigation.emit({
                            type: 'tabPress',
                            target: route.key,
                            canPreventDefault: true
                        });
                        if (!focused && !event.defaultPrevented) {
                            navigation.navigate(route.name, route.params);
                        }
                    };

                    const onLongPress = () => {
                        navigation.emit({
                            type: 'tabLongPress',
                            target: route.key
                        });
                    };

                    const labelContent =
                        typeof options.tabBarLabel === 'function' ? (
                            options.tabBarLabel({
                                focused,
                                color,
                                position: 'below-icon',
                                children: fallbackLabel
                            })
                        ) : (
                            <Text
                                style={[
                                    styles.fallbackLabel,
                                    {
                                        fontFamily: focused
                                            ? 'Roboto-Medium'
                                            : 'Roboto-Regular',
                                        color
                                    }
                                ]}
                            >
                                {fallbackLabel}
                            </Text>
                        );

                    return (
                        <TouchableOpacity
                            key={route.key}
                            accessibilityRole="tab"
                            accessibilityState={{ selected: focused }}
                            accessibilityLabel={accessibilityLabel}
                            testID={options.tabBarButtonTestID}
                            activeOpacity={0.8}
                            onPress={onPress}
                            onLongPress={onLongPress}
                            style={[
                                styles.tabButton,
                                !hasLayout &&
                                    focused && [
                                        styles.preLayoutActiveTab,
                                        { backgroundColor: capsuleColor }
                                    ]
                            ]}
                        >
                            {labelContent}
                        </TouchableOpacity>
                    );
                })}
            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    container: {
        // match the native tab bar platter's horizontal margins
        marginHorizontal: 21,
        marginBottom: 0,
        height: BAR_HEIGHT,
        borderRadius: BAR_RADIUS,
        overflow: 'hidden',
        backgroundColor: 'transparent'
    },
    glassBackground: {
        borderRadius: BAR_RADIUS
    },
    capsule: {
        position: 'absolute',
        top: CAPSULE_INSET,
        bottom: CAPSULE_INSET,
        left: CAPSULE_INSET,
        borderRadius: CAPSULE_RADIUS
    },
    tabRow: {
        flex: 1,
        flexDirection: 'row'
    },
    tabButton: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center'
    },
    preLayoutActiveTab: {
        margin: CAPSULE_INSET,
        borderRadius: CAPSULE_RADIUS
    },
    fallbackLabel: {
        fontSize: 16
    }
});

export default GlassChannelsTabBar;
