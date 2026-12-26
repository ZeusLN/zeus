import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Dimensions } from 'react-native';
import Lottie from 'lottie-react-native';

import PendingIcon from '../assets/images/SVG/PendingIcon.svg';

const pendingAnimation = require('../assets/images/Lottie/payment-pending.json');

interface PendingAnimationProps {
    size?: number;
}

function PendingAnimation({ size }: PendingAnimationProps) {
    const windowSize = Dimensions.get('window');
    const dimension = size ?? windowSize.width * 0.4;
    const animationRef = useRef<Lottie>(null);
    const [reduceMotion, setReduceMotion] = useState(false);

    useEffect(() => {
        let mounted = true;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const start = () => {
            // Start the animation only when desired
            timer = setTimeout(() => {
                animationRef.current?.play();
            }, 1);
        };

        const check = AccessibilityInfo.isReduceMotionEnabled?.();
        if (check) {
            check
                .then((enabled) => {
                    if (!mounted) return;
                    if (enabled) {
                        setReduceMotion(true);
                    } else {
                        start();
                    }
                })
                .catch(() => {
                    if (mounted) start();
                });
        } else {
            start();
        }

        const subscription = AccessibilityInfo.addEventListener?.(
            'reduceMotionChanged',
            (enabled) => {
                if (!mounted) return;
                setReduceMotion(enabled);
                if (!enabled) start();
            }
        );

        return () => {
            mounted = false;
            if (timer) clearTimeout(timer);
            subscription?.remove();
        };
    }, []);

    if (reduceMotion) {
        return <PendingIcon width={dimension} height={dimension} />;
    }

    return (
        <Lottie
            ref={animationRef}
            source={pendingAnimation}
            autoPlay={false}
            loop={true}
            resizeMode="contain"
            style={{
                width: dimension,
                height: dimension
            }}
        />
    );
}

export default PendingAnimation;
