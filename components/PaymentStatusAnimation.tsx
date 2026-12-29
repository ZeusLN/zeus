import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, useWindowDimensions } from 'react-native';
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
    const windowSize = useWindowDimensions();
    const dimension =
        size ?? Math.min(windowSize.width * 0.4, windowSize.height * 0.2);
    const animationRef = useRef<Lottie>(null);
    const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);

    useEffect(() => {
        let mounted = true;
        let receivedChange = false;

        const subscription = AccessibilityInfo.addEventListener?.(
            'reduceMotionChanged',
            (enabled) => {
                if (!mounted) return;
                receivedChange = true;
                setReduceMotion(enabled);
            }
        );

        const check = AccessibilityInfo.isReduceMotionEnabled?.();
        if (check) {
            check
                .then((enabled) => {
                    if (!mounted || receivedChange) return;
                    setReduceMotion(enabled);
                })
                .catch(() => {
                    if (mounted && !receivedChange) setReduceMotion(false);
                });
        } else if (!receivedChange) {
            setReduceMotion(false);
        }

        return () => {
            mounted = false;
            subscription?.remove();
        };
    }, []);

    useEffect(() => {
        if (reduceMotion !== false) return;
        // Start the animation only after the Lottie view has mounted
        const timer = setTimeout(() => {
            animationRef.current?.play();
        }, 1);
        return () => clearTimeout(timer);
    }, [reduceMotion]);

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
