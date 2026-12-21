import React from 'react';
import { View } from 'react-native';
import { observer } from 'mobx-react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { isLiquidGlassEnabled } from '../utils/LiquidGlassUtils';

interface ScreenBottomInsetProps {
    routeName: string;
    children: React.ReactNode;
}

// On iOS the root SafeAreaView skips the bottom edge so the native tab bar
// on Wallet can reach the screen bottom; every other screen, and Wallet with
// the JS tab bar (Liquid Glass off), gets the bottom inset here. Observed
// directly so toggling Liquid Glass updates Wallet's bottom padding without
// waiting on a navigator re-render, and reading live insets so it follows
// changes after launch (iPad multitasking, Stage Manager).
const ScreenBottomInset = observer(
    ({ routeName, children }: ScreenBottomInsetProps) => {
        const { bottom } = useSafeAreaInsets();
        const applyInset = routeName !== 'Wallet' || !isLiquidGlassEnabled();
        return (
            <View style={{ flex: 1, paddingBottom: applyInset ? bottom : 0 }}>
                {children}
            </View>
        );
    }
);

export default ScreenBottomInset;
