import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Dimensions } from 'react-native';
import Lottie from 'lottie-react-native';

export interface PaymentStatusAnimationProps {
    source: React.ComponentProps<typeof Lottie>['source'];
    FallbackIcon: React.ComponentType<{ width: number; height: number }>;
    loop: boolean;
    size?: number;
}

function PaymentStatusAnimation({
    source,
    FallbackIcon,
    loop,
    size
}: PaymentStatusAnimationProps) {
    const windowSize = Dimensions.get('window');
    const dimension =
        size ?? Math.min(windowSize.width * 0.4, windowSize.height * 0.2);
    const animationRef = useRef<Lottie>(null);
    const [reduceMotion, setReduceMotion] = useState(false);

    useEffect(() => {
        let mounted = true;
        let receivedChange = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const clearTimer = () => {
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
        };

        const start = () => {
            clearTimer();
            // Start the animation only when desired
            timer = setTimeout(() => {
                animationRef.current?.play();
            }, 1);
        };

        const subscription = AccessibilityInfo.addEventListener?.(
            'reduceMotionChanged',
            (enabled) => {
                if (!mounted) return;
                receivedChange = true;
                clearTimer();
                setReduceMotion(enabled);
                if (!enabled) start();
            }
        );

        const check = AccessibilityInfo.isReduceMotionEnabled?.();
        if (check) {
            check
                .then((enabled) => {
                    if (!mounted || receivedChange) return;
                    if (enabled) {
                        setReduceMotion(true);
                    } else {
                        start();
                    }
                })
                .catch(() => {
                    if (mounted && !receivedChange) start();
                });
        } else if (!receivedChange) {
            start();
        }

        return () => {
            mounted = false;
            clearTimer();
            subscription?.remove();
        };
    }, []);

    if (reduceMotion) {
        return <FallbackIcon width={dimension} height={dimension} />;
    }

    return (
        <Lottie
            ref={animationRef}
            source={source}
            autoPlay={false}
            loop={loop}
            resizeMode="contain"
            style={{
                width: dimension,
                height: dimension
            }}
        />
    );
}

export default PaymentStatusAnimation;
