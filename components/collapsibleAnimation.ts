import { Easing } from 'react-native-reanimated';

export const COLLAPSE_MIN_DURATION_MS = 200;
export const COLLAPSE_MAX_DURATION_MS = 400;
export const COLLAPSE_EASING = Easing.bezier(0.4, 0, 0.2, 1);

export function getCollapseAnimationDuration(contentHeight: number): number {
    'worklet';
    return Math.round(
        Math.min(
            COLLAPSE_MAX_DURATION_MS,
            Math.max(COLLAPSE_MIN_DURATION_MS, contentHeight * 0.5 + 160)
        )
    );
}
