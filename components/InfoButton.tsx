import * as React from 'react';
import {
    Dimensions,
    StyleProp,
    TouchableOpacity,
    TouchableOpacityProps,
    ViewStyle
} from 'react-native';

import Info from '../assets/images/SVG/Info.svg';
import { themeColor } from '../utils/ThemeUtils';

const DEFAULT_HIT_SLOP = { top: 8, bottom: 8, left: 8, right: 8 };

export function fontScaledSize(baseSize: number): number {
    return Math.round(baseSize * (Dimensions.get('window').fontScale || 1));
}

export interface InfoButtonProps {
    onPress: () => void;
    accessibilityLabel: string;
    size?: number;
    color?: string;
    style?: StyleProp<ViewStyle>;
    hitSlop?: TouchableOpacityProps['hitSlop'];
    testID?: string;
}

export default function InfoButton({
    onPress,
    accessibilityLabel,
    size = 24,
    color,
    style,
    hitSlop = DEFAULT_HIT_SLOP,
    testID
}: InfoButtonProps) {
    return (
        <TouchableOpacity
            testID={testID}
            onPress={onPress}
            style={style}
            hitSlop={hitSlop}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
        >
            <Info
                width={size}
                height={size}
                color={color ?? themeColor('text')}
            />
        </TouchableOpacity>
    );
}
