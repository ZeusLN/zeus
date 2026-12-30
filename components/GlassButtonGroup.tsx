import React, { useEffect, useRef, useState } from 'react';
import {
    Animated,
    Easing,
    LayoutChangeEvent,
    StyleProp,
    StyleSheet,
    View,
    ViewStyle
} from 'react-native';
import { ButtonGroup, ButtonGroupProps } from '@rneui/themed';
import { observer } from 'mobx-react';

import { LiquidGlassView } from '@callstack/liquid-glass';

import {
    getLiquidGlassColorScheme,
    isGlassEffectEnabled
} from '../utils/LiquidGlassUtils';
import { themeColor } from '../utils/ThemeUtils';

const SLIDE_DURATION_MS = 200;

export const getGlassCapsuleInset = (height: number): number =>
    height >= 50 ? 4 : 3;

export const getGlassSelectedButtonStyle = (
    selectedButtonStyle: StyleProp<ViewStyle>,
    borderRadius: number
): ViewStyle => {
    const flattened = StyleSheet.flatten(selectedButtonStyle) || {};
    return {
        ...flattened,
        // default to the highlight fill: many call sites render custom
        // button elements whose selected text color assumes it
        backgroundColor: flattened.backgroundColor ?? themeColor('highlight'),
        borderRadius
    };
};

const GlassButtonGroupTrack = observer((props: ButtonGroupProps) => {
    const {
        containerStyle,
        selectedButtonStyle,
        selectedTextStyle,
        innerBorderStyle,
        ...rest
    } = props;

    const flattened = StyleSheet.flatten(containerStyle) || {};
    const height = typeof flattened.height === 'number' ? flattened.height : 40;
    const borderRadius = height / 2;
    const capsuleInset = getGlassCapsuleInset(height);
    const capsuleBorderRadius = Math.max(0, borderRadius - capsuleInset);
    const buttonCount = rest.buttons?.length ?? 0;
    const selectedIndex = rest.selectedIndex;
    const useSlidingCapsule = !rest.vertical && !rest.selectMultiple;
    const hasSelection =
        useSlidingCapsule &&
        typeof selectedIndex === 'number' &&
        selectedIndex >= 0 &&
        selectedIndex < buttonCount;

    const [trackWidth, setTrackWidth] = useState(0);
    const hasLayout = trackWidth > 0;
    const slideAnim = useRef(
        new Animated.Value(hasSelection ? selectedIndex : 0)
    ).current;
    const wasSelectedRef = useRef(hasSelection);
    const prevIndexRef = useRef(hasSelection ? selectedIndex : -1);

    useEffect(() => {
        if (!hasSelection) {
            wasSelectedRef.current = false;
            prevIndexRef.current = -1;
            return;
        }
        if (!wasSelectedRef.current || !hasLayout) {
            slideAnim.setValue(selectedIndex);
            wasSelectedRef.current = true;
            prevIndexRef.current = selectedIndex;
            return;
        }
        if (prevIndexRef.current !== selectedIndex) {
            prevIndexRef.current = selectedIndex;
            const animation = Animated.timing(slideAnim, {
                toValue: selectedIndex,
                duration: SLIDE_DURATION_MS,
                easing: Easing.out(Easing.cubic),
                useNativeDriver: true
            });
            animation.start();
            return () => animation.stop();
        }
    }, [hasSelection, selectedIndex, hasLayout, slideAnim]);

    const handleLayout = (event: LayoutChangeEvent) => {
        const nextWidth = event.nativeEvent.layout.width;
        if (nextWidth > 0 && nextWidth !== trackWidth) {
            setTrackWidth(nextWidth);
        }
    };

    const capsuleStyle = getGlassSelectedButtonStyle(
        selectedButtonStyle,
        capsuleBorderRadius
    );
    const showSlidingCapsule = hasSelection && hasLayout;
    const segmentWidth = buttonCount > 0 ? trackWidth / buttonCount : 0;
    const capsuleWidth = Math.max(0, segmentWidth - capsuleInset * 2);
    const translateX =
        buttonCount > 1
            ? slideAnim.interpolate({
                  inputRange: [0, buttonCount - 1],
                  outputRange: [0, (buttonCount - 1) * segmentWidth]
              })
            : 0;

    // Once the sliding capsule is active, clear the selected button's own fill
    // (RNE otherwise paints theme.colors.primary on selected buttons) while
    // keeping layout props such as alignItems and justifyContent.
    const buttonGroupSelectedStyle: ViewStyle = showSlidingCapsule
        ? {
              ...capsuleStyle,
              backgroundColor: 'transparent'
          }
        : {
              ...capsuleStyle,
              margin: capsuleInset
          };

    return (
        <View
            testID="glass-button-group-track"
            onLayout={handleLayout}
            style={[
                // preserve RNE ButtonGroup's default margins when callers do
                // not override them, since the inner ButtonGroup zeroes them
                ...(flattened.margin === undefined
                    ? [styles.trackDefaults]
                    : []),
                flattened,
                {
                    // solid secondary backing keeps the track visible when an
                    // opacity-0 ancestor (fade-in form step, collapsed
                    // Accordion) prevents UIKit from drawing UIGlassEffect
                    backgroundColor: themeColor('secondary'),
                    borderWidth: 0,
                    borderRadius,
                    overflow: 'hidden'
                }
            ]}
        >
            <LiquidGlassView
                pointerEvents="none"
                effect="regular"
                colorScheme={getLiquidGlassColorScheme()}
                style={[StyleSheet.absoluteFill, { borderRadius }]}
            />
            {showSlidingCapsule && (
                <Animated.View
                    pointerEvents="none"
                    testID="glass-button-group-capsule"
                    style={[
                        styles.capsule,
                        {
                            top: capsuleInset,
                            bottom: capsuleInset,
                            left: capsuleInset,
                            width: capsuleWidth,
                            borderRadius: capsuleStyle.borderRadius,
                            backgroundColor: capsuleStyle.backgroundColor,
                            ...(capsuleStyle.opacity !== undefined && {
                                opacity: capsuleStyle.opacity
                            }),
                            transform: [{ translateX }]
                        }
                    ]}
                />
            )}
            <ButtonGroup
                {...rest}
                containerStyle={{
                    backgroundColor: 'transparent',
                    borderWidth: 0,
                    margin: 0,
                    marginHorizontal: 0,
                    marginVertical: 0,
                    borderRadius,
                    height
                }}
                selectedButtonStyle={buttonGroupSelectedStyle}
                selectedTextStyle={
                    selectedTextStyle || { color: themeColor('background') }
                }
                innerBorderStyle={{ width: 0, ...innerBorderStyle }}
            />
        </View>
    );
});

// Drop-in replacement for @rneui/themed's ButtonGroup that renders the
// group on a Liquid Glass track with a sliding capsule selection on iOS 26+,
// matching the app's tab bars, unless the user turned Liquid Glass off.
// Elsewhere it passes through unchanged.
const GlassButtonGroup = observer((props: ButtonGroupProps) => {
    if (!isGlassEffectEnabled()) {
        return <ButtonGroup {...props} />;
    }

    return <GlassButtonGroupTrack {...props} />;
});

const styles = StyleSheet.create({
    trackDefaults: {
        marginHorizontal: 10,
        marginVertical: 5
    },
    capsule: {
        position: 'absolute'
    }
});

export default GlassButtonGroup;
