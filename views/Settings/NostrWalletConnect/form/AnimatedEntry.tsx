import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing } from 'react-native';

const DURATION_MS = 220;

/** Whether the system asks for less motion. */
export function useReduceMotion(): boolean {
    const [reduceMotion, setReduceMotion] = useState(false);
    useEffect(() => {
        let mounted = true;
        AccessibilityInfo.isReduceMotionEnabled?.()
            .then((enabled) => mounted && setReduceMotion(enabled))
            .catch(() => {});
        const subscription = AccessibilityInfo.addEventListener?.(
            'reduceMotionChanged',
            setReduceMotion
        );
        return () => {
            mounted = false;
            subscription?.remove();
        };
    }, []);
    return reduceMotion;
}

/**
 * Fades its children in, sliding them from fromX / fromY, each time
 * animationKey changes (e.g. the step of the form). The first render is not
 * animated, and nothing is when the system asks for less motion.
 */
export default function AnimatedEntry({
    animationKey,
    fromX = 0,
    fromY = 0,
    animateOnMount = false,
    children
}: {
    animationKey: string;
    fromX?: number;
    fromY?: number;
    animateOnMount?: boolean;
    children: React.ReactNode;
}) {
    const progress = useRef(new Animated.Value(animateOnMount ? 0 : 1)).current;
    const isFirstRender = useRef(true);
    const reduceMotion = useReduceMotion();

    // Before paint, so the new content never shows a frame in place
    useLayoutEffect(() => {
        const skip = isFirstRender.current && !animateOnMount;
        isFirstRender.current = false;
        if (skip) return;
        if (reduceMotion) {
            progress.setValue(1);
            return;
        }
        progress.setValue(0);
        const animation = Animated.timing(progress, {
            toValue: 1,
            duration: DURATION_MS,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true
        });
        animation.start();
        return () => animation.stop();
        // the animation runs when the key changes, not on every render
    }, [animationKey]);

    return (
        <Animated.View
            style={{
                opacity: progress,
                transform: [
                    {
                        translateX: progress.interpolate({
                            inputRange: [0, 1],
                            outputRange: [fromX, 0]
                        })
                    },
                    {
                        translateY: progress.interpolate({
                            inputRange: [0, 1],
                            outputRange: [fromY, 0]
                        })
                    }
                ]
            }}
        >
            {children}
        </Animated.View>
    );
}
