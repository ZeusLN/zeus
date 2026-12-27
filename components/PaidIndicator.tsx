import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState
} from 'react';
import { Dimensions, Vibration } from 'react-native';
import Lottie from 'lottie-react-native';
import { getPaidIndicatorDimensions } from '../utils/PaymentSuccessLayoutUtils';
import { themeColor } from '../utils/ThemeUtils';

interface LightningAnimation {
    layers: Array<{ nm: string }>;
}

const lightning1: LightningAnimation = require('../assets/images/Lottie/lightning1.json');
const lightning2: LightningAnimation = require('../assets/images/Lottie/lightning2.json');
const lightning3: LightningAnimation = require('../assets/images/Lottie/lightning3.json');

const lightning = [lightning1, lightning2, lightning3];

function PaidIndicator() {
    // Use useState to ensure the random selection persists across re-renders
    const [randomIndex] = useState(() =>
        Math.floor(Math.random() * lightning.length)
    );
    const [finished, setFinished] = useState(false);
    const { width, height, translateX, translateY } =
        getPaidIndicatorDimensions(Dimensions.get('window'), randomIndex);

    const animationRef = useRef<Lottie>(null);
    const hasPlayedRef = useRef(false);

    const source = lightning[randomIndex];
    const color = themeColor('text');
    const colorFilters = useMemo(
        () =>
            source.layers.map((layer) => ({
                keypath: layer.nm,
                color
            })),
        [source, color]
    );

    const playOnce = useCallback(() => {
        if (hasPlayedRef.current || !animationRef.current) {
            return;
        }
        hasPlayedRef.current = true;
        animationRef.current.play();
    }, []);

    useEffect(() => {
        // vibrate upon payment completion
        Vibration.vibrate([250, 250, 1000]);

        // Fallback for iOS Fabric where synchronous JSON loads emit
        // onAnimationLoaded before the native event emitter is attached.
        const timer = setTimeout(playOnce, 1);
        return () => clearTimeout(timer);
    }, [playOnce]);

    const handleAnimationFinish = useCallback((isCancelled: boolean) => {
        if (!isCancelled) {
            setFinished(true);
        }
    }, []);

    if (finished) {
        return null;
    }

    return (
        <Lottie
            ref={animationRef}
            source={source as React.ComponentProps<typeof Lottie>['source']}
            autoPlay={false}
            loop={false}
            onAnimationLoaded={playOnce}
            onAnimationFinish={handleAnimationFinish}
            resizeMode="contain"
            colorFilters={colorFilters}
            style={{
                position: 'absolute',
                zIndex: 1000,
                width,
                height,
                pointerEvents: 'none',
                transform: [{ translateX }, { translateY }]
            }}
        />
    );
}

export default PaidIndicator;
