jest.mock('react-native-reanimated', () => ({
    Easing: { bezier: jest.fn(() => () => 0) }
}));

import {
    COLLAPSE_MAX_DURATION_MS,
    COLLAPSE_MIN_DURATION_MS,
    getCollapseAnimationDuration
} from './collapsibleAnimation';

describe('getCollapseAnimationDuration', () => {
    it('clamps short heights to COLLAPSE_MIN_DURATION_MS', () => {
        expect(getCollapseAnimationDuration(0)).toBe(COLLAPSE_MIN_DURATION_MS);
        expect(getCollapseAnimationDuration(50)).toBe(COLLAPSE_MIN_DURATION_MS);
    });

    it('scales linearly and rounds for intermediate heights', () => {
        expect(getCollapseAnimationDuration(104)).toBe(212);
        expect(getCollapseAnimationDuration(105)).toBe(213);
    });

    it('clamps tall heights to COLLAPSE_MAX_DURATION_MS', () => {
        expect(getCollapseAnimationDuration(500)).toBe(
            COLLAPSE_MAX_DURATION_MS
        );
        expect(getCollapseAnimationDuration(2000)).toBe(
            COLLAPSE_MAX_DURATION_MS
        );
    });
});
