export interface WindowDimensions {
    width: number;
    height: number;
}

export const LIGHTNING_CANVAS_WIDTH = 386;
export const LIGHTNING_CANVAS_HEIGHT = 362;
export const LIGHTNING_CANVAS_ASPECT_RATIO =
    LIGHTNING_CANVAS_HEIGHT / LIGHTNING_CANVAS_WIDTH;

export interface LightningBoltLayout {
    // Fraction of rendered width/height to translate the Lottie view so each
    // bolt's visual bounding box centers on the success animation.
    offsetX: number;
    offsetY: number;
    scale: number;
}

// Measured from layer shape bounds in assets/images/Lottie/lightning{1,2,3}.json
export const LIGHTNING_BOLT_LAYOUTS: readonly LightningBoltLayout[] = [
    // lightning1: x=[42.2, 291.6] (cx=166.9/386), y=[11.2, 347.6] (cy=179.4/362)
    { offsetX: 0.068, offsetY: 0.004, scale: 1 },
    // lightning2: x=[37.8, 258.9] (cx=148.4/386), y=[184.9, 331.5] (cy=258.2/362)
    { offsetX: 0.116, offsetY: -0.213, scale: 1.15 },
    // lightning3: x=[20.7, 360.4] (cx=190.6/386), y=[22.8, 312.5] (cy=167.7/362)
    { offsetX: 0.006, offsetY: 0.037, scale: 1 }
];

export const SUCCESS_PAID_INDICATOR_SCALE = 1.85;
export const SUCCESS_HERO_PADDING_TOP = 12;
export const SUCCESS_LABEL_PADDING_TOP = 24;

export function getSuccessWordmarkHeight({ width }: WindowDimensions): number {
    return Math.min(width * 0.18, 72);
}

export function getSuccessWordmarkTopSpacing(
    { height }: WindowDimensions,
    hasHeader = false
): number {
    return hasHeader
        ? Math.min(height * 0.025, 20)
        : Math.min(height * 0.04, 32);
}

export function getSuccessAnimationSize({
    width,
    height
}: WindowDimensions): number {
    return Math.min(width * 0.38, height * 0.2);
}

export function getPaidIndicatorDimensions(
    windowSize: WindowDimensions,
    boltIndex: number
): {
    width: number;
    height: number;
    translateX: number;
    translateY: number;
} {
    const layout =
        LIGHTNING_BOLT_LAYOUTS[boltIndex] ?? LIGHTNING_BOLT_LAYOUTS[0];
    const width =
        getSuccessAnimationSize(windowSize) *
        SUCCESS_PAID_INDICATOR_SCALE *
        layout.scale;
    const height = width * LIGHTNING_CANVAS_ASPECT_RATIO;

    return {
        width,
        height,
        translateX: layout.offsetX * width,
        translateY: layout.offsetY * height
    };
}
