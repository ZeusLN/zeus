import {
    LIGHTNING_BOLT_LAYOUTS,
    LIGHTNING_CANVAS_ASPECT_RATIO,
    LIGHTNING_CANVAS_HEIGHT,
    LIGHTNING_CANVAS_WIDTH,
    getPaidIndicatorDimensions,
    getSuccessAnimationSize,
    getSuccessWordmarkHeight,
    getSuccessWordmarkTopSpacing
} from './PaymentSuccessLayoutUtils';

const lightning1 = require('../assets/images/Lottie/lightning1.json');
const lightning2 = require('../assets/images/Lottie/lightning2.json');
const lightning3 = require('../assets/images/Lottie/lightning3.json');

type Point = [number, number];

function collectTransformedPoints(
    items: any[],
    transform: (pt: Point) => Point
): Point[] {
    const tr = items.find((item) => item.ty === 'tr');
    const p: number[] = tr?.p?.k ?? [0, 0];
    const a: number[] = tr?.a?.k ?? [0, 0];
    const s: number[] = tr?.s?.k ?? [100, 100];

    const apply = (pt: Point): Point =>
        transform([
            (pt[0] - a[0]) * (s[0] / 100) + p[0],
            (pt[1] - a[1]) * (s[1] / 100) + p[1]
        ]);

    const points: Point[] = [];
    for (const item of items) {
        if (item.ty === 'gr') {
            points.push(...collectTransformedPoints(item.it ?? [], apply));
        } else if (item.ty === 'sh') {
            const verts: number[][] = item.ks?.k?.v ?? [];
            for (const v of verts) {
                points.push(apply([v[0], v[1]]));
            }
        }
    }
    return points;
}

function measureLottieCenter(asset: any): { cx: number; cy: number } {
    const allPoints: Point[] = [];
    for (const layer of asset.layers) {
        const lp: number[] = layer.ks?.p?.k ?? [0, 0];
        const la: number[] = layer.ks?.a?.k ?? [0, 0];
        const ls: number[] = layer.ks?.s?.k ?? [100, 100];
        const layerTransform = (pt: Point): Point => [
            (pt[0] - la[0]) * (ls[0] / 100) + lp[0],
            (pt[1] - la[1]) * (ls[1] / 100) + lp[1]
        ];
        allPoints.push(
            ...collectTransformedPoints(layer.shapes ?? [], layerTransform)
        );
    }

    const xs = allPoints.map((pt) => pt[0]);
    const ys = allPoints.map((pt) => pt[1]);
    return {
        cx: (Math.min(...xs) + Math.max(...xs)) / 2,
        cy: (Math.min(...ys) + Math.max(...ys)) / 2
    };
}

describe('PaymentSuccessLayoutUtils', () => {
    it.each([
        ['lightning1.json', lightning1, 0],
        ['lightning2.json', lightning2, 1],
        ['lightning3.json', lightning3, 2]
    ])(
        '%s centering offsets match the asset visual bounding box',
        (_name, asset, index) => {
            expect(asset.w).toBe(LIGHTNING_CANVAS_WIDTH);
            expect(asset.h).toBe(LIGHTNING_CANVAS_HEIGHT);

            const { cx, cy } = measureLottieCenter(asset);
            const expectedOffsetX = (asset.w / 2 - cx) / asset.w;
            const expectedOffsetY = (asset.h / 2 - cy) / asset.h;

            expect(LIGHTNING_BOLT_LAYOUTS[index].offsetX).toBeCloseTo(
                expectedOffsetX,
                2
            );
            expect(LIGHTNING_BOLT_LAYOUTS[index].offsetY).toBeCloseTo(
                expectedOffsetY,
                2
            );
        }
    );

    it('caps wordmark height and top spacing on tall screens while scaling down on compact screens', () => {
        expect(
            getSuccessWordmarkHeight({ width: 375, height: 667 })
        ).toBeCloseTo(67.5);
        expect(
            getSuccessWordmarkHeight({ width: 390, height: 844 })
        ).toBeCloseTo(70.2);
        expect(getSuccessWordmarkHeight({ width: 430, height: 932 })).toBe(72);

        expect(
            getSuccessWordmarkTopSpacing({ width: 375, height: 667 }, false)
        ).toBeCloseTo(26.68);
        expect(
            getSuccessWordmarkTopSpacing({ width: 390, height: 844 }, false)
        ).toBe(32);
        expect(
            getSuccessWordmarkTopSpacing({ width: 390, height: 844 }, true)
        ).toBe(20);
        expect(
            getSuccessWordmarkTopSpacing({ width: 375, height: 667 }, true)
        ).toBeCloseTo(16.675);
    });

    it('scales success animation and paid indicator proportionally with native aspect ratio', () => {
        const standard = { width: 390, height: 844 };
        const compact = { width: 375, height: 667 };

        const standardSa = getSuccessAnimationSize(standard);
        const compactSa = getSuccessAnimationSize(compact);
        expect(standardSa).toBeCloseTo(148.2);
        expect(compactSa).toBeCloseTo(133.4);

        const bolt1 = getPaidIndicatorDimensions(standard, 0);
        const bolt2 = getPaidIndicatorDimensions(standard, 1);

        expect(bolt1.height / bolt1.width).toBeCloseTo(
            LIGHTNING_CANVAS_ASPECT_RATIO,
            5
        );
        expect(bolt2.width).toBeGreaterThan(bolt1.width);
        // lightning2 draws in the lower half of its canvas, so translateY shifts it upward
        expect(bolt2.translateY).toBeLessThan(0);
        expect(bolt2.translateX).toBeGreaterThan(0);
    });

    it('falls back to the first bolt layout for out-of-range indices', () => {
        const windowSize = { width: 390, height: 844 };
        expect(getPaidIndicatorDimensions(windowSize, 99)).toEqual(
            getPaidIndicatorDimensions(windowSize, 0)
        );
    });
});
