import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing } from 'react-native';

const DURATION_MS = 220;

/**
 * Whether the system asks for less motion; undefined until it has answered,
 * just after the first render.
 */
export function useReduceMotion(): boolean | undefined {
    const [reduceMotion, setReduceMotion] = useState<boolean>();
    useEffect(() => {
        let mounted = true;
        AccessibilityInfo.isReduceMotionEnabled?.()
            .then((enabled) => mounted && setReduceMotion(enabled))
            .catch(() => mounted && setReduceMotion(false));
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
 * Fades its children in, sliding them across from fromX, each time
 * animationKey changes (e.g. the step of the form). The first render is not
 * animated, and nothing is when the system asks for less motion.
 */
export default function AnimatedEntry({
    animationKey,
    fromX = 0,
    children
}: {
    animationKey: string;
    fromX?: number;
    children: React.ReactNode;
}) {
    const progress = useRef(new Animated.Value(1)).current;
    const isFirstRender = useRef(true);
    const reduceMotion = useReduceMotion();

    // Before paint, so the new content never shows a frame in place
    useLayoutEffect(() => {
        if (isFirstRender.current) {
            isFirstRender.current = false;
            return;
        }
        if (reduceMotion) {
            progress.setValue(1);
            return;
        }
        progress.setValue(0);
        const animation = Animated.timing(progress, {
            toValue: 1,
            duration: DURATION_MS,
            easing: Easing.out(Easing.cubic),
            // on the native thread the content was once left invisible after
            // the animation, with nothing to bring it back
            useNativeDriver: false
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
                    }
                ]
            }}
        >
            {children}
        </Animated.View>
    );
}
