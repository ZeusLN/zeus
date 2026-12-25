import { Platform } from 'react-native';
import { isLiquidGlassSupported } from '@callstack/liquid-glass';

import { settingsStore } from '../stores/Stores';
import { themeColor } from './ThemeUtils';

// iOS only: the native tab bar and Liquid Glass styling, on unless the user
// turned it off in Display settings. Blobs saved before the setting existed
// have no value, which counts as on.
export const isLiquidGlassEnabled = (): boolean =>
    Platform.OS === 'ios' &&
    settingsStore.settings?.display?.liquidGlass !== false;

// Glass effect views additionally need iOS 26 and an Xcode 26 build
export const isGlassEffectEnabled = (): boolean =>
    isLiquidGlassSupported && isLiquidGlassEnabled();

// Glass surface color scheme derived from the active theme's general style
// rather than background luminance alone, so bright-background themes with
// white text (Popsicle, Orange Cream Soda) still pair with dark glass.
export const getLiquidGlassColorScheme = (): 'light' | 'dark' =>
    themeColor('generalStyle') === 'light' ? 'light' : 'dark';
