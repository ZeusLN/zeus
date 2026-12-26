import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleProp, TextStyle } from 'react-native';

const TRANSITION_MS = 180;
const TRANSLATE_OFFSET_RATIO = 0.125;

interface AnimatedDigitProps {
    value: string;
    style?: StyleProp<TextStyle>;
    color: Animated.AnimatedInterpolation<string> | string;
    lineHeight: number;
    variant?: 'enter' | 'exit';
    onExitComplete?: () => void;
}

export default function AnimatedDigit({
    value,
    style,
    color,
    lineHeight,
    variant = 'enter',
    onExitComplete
}: AnimatedDigitProps) {
    const isExit = variant === 'exit';
    const onExitCompleteRef = useRef(onExitComplete);
    onExitCompleteRef.current = onExitComplete;

    const [{ progress, translateY }] = useState(() => {
        const visibility = new Animated.Value(isExit ? 1 : 0);
        return {
            progress: visibility,
            translateY: visibility.interpolate({
                inputRange: [0, 1],
                outputRange: [lineHeight * TRANSLATE_OFFSET_RATIO, 0]
            })
        };
    });

    useEffect(() => {
        // Every key press re-renders all digits, often mid-animation. The JS
        // driver keeps React the only writer of these styles; since RN 0.89
        // natively driven values can be left out of sync with React's.
        const animation = Animated.timing(progress, {
            toValue: isExit ? 0 : 1,
            duration: TRANSITION_MS,
            useNativeDriver: false
        });
        animation.start(({ finished }) => {
            if (finished && isExit) onExitCompleteRef.current?.();
        });
        return () => animation.stop();
    }, [isExit, progress]);

    return (
        <Animated.View
            style={{
                height: lineHeight,
                overflow: 'hidden',
                justifyContent: 'flex-end',
                opacity: progress,
                transform: [{ translateY }]
            }}
        >
            <Animated.Text style={[style, { color }]}>{value}</Animated.Text>
        </Animated.View>
    );
}
