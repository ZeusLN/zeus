jest.mock('../../stores/Stores', () => ({
    settingsStore: { settings: {} }
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(),
    blendHexColors: jest.requireActual('../../utils/ThemeUtils').blendHexColors
}));

import { themeColor } from '../../utils/ThemeUtils';
import { getLayerCardPalette, normalizeHex, safeBlend } from './layerCardTheme';

const mockTheme = (colors: Record<string, any>) => {
    (themeColor as jest.Mock).mockImplementation((key: string) => colors[key]);
};

beforeEach(() => {
    jest.clearAllMocks();
});

describe('normalizeHex', () => {
    it('expands 3-digit hex, passes 6-digit hex, and maps named colors', () => {
        expect(normalizeHex('#fff')).toBe('#ffffff');
        expect(normalizeHex('#1E2022')).toBe('#1E2022');
        expect(normalizeHex('black')).toBe('#000000');
        expect(normalizeHex('orange')).toBe('#FFA500');
    });

    it('returns undefined for unparseable strings', () => {
        expect(normalizeHex('theme:secondary')).toBeUndefined();
        expect(normalizeHex(undefined)).toBeUndefined();
    });
});

describe('safeBlend', () => {
    it('blends valid colors and falls back when a color is not hex', () => {
        expect(safeBlend('#000000', '#ffffff', 0.5, '#123456')).toBe('#808080');
        expect(safeBlend('theme:secondary', '#ffffff', 0.5, '#123456')).toBe(
            '#123456'
        );
    });
});

describe('getLayerCardPalette', () => {
    it('uses a dark header on white surface with pastel accent tint for Light theme', () => {
        mockTheme({
            generalStyle: 'light',
            background: '#fff',
            secondary: '#f0f0f0',
            modalBackground: '#ffffff',
            text: 'black',
            secondaryText: '#8a8999',
            success: '#46BE43',
            outbound: '#FFD93F',
            bitcoin: '#FFB040'
        });

        const palette = getLayerCardPalette('ecash');
        expect(palette.isLight).toBe(true);
        expect(palette.headerColors).toEqual(['#141414', '#1D1F23']);
        expect(palette.headerText).toBe('#FFFFFF');
        expect(palette.cardSurface).toBe('#FFFFFF');
        expect(palette.sectionExpandedBg).not.toBe('#FFFFFF');
        expect(palette.sectionExpandedBg).toMatch(/^#[0-9a-f]{6}$/i);
    });

    it('keeps dark styling for bright-background themes with generalStyle dark', () => {
        mockTheme({
            generalStyle: 'dark',
            background: '#FF9C23',
            secondary: '#31363F',
            modalBackground: '#FF9C23',
            text: 'white',
            secondaryText: 'lightgray',
            buttonText: '#FFF'
        });

        const palette = getLayerCardPalette('lightning');
        expect(palette.isLight).toBe(false);
        expect(palette.headerColors).not.toEqual(['#141414', '#1D1F23']);
        expect(palette.headerColors[1]).toBe('#31363F');
        expect(palette.cardSurface).not.toBe('#FFFFFF');
    });

    it('uses theme buttonGradient on accent themes like Kyriaki', () => {
        mockTheme({
            generalStyle: 'dark',
            background: '#1E2022',
            secondary: '#31363F',
            modalBackground: '#31363F',
            text: 'white',
            secondaryText: '#A7A9AC',
            buttonGradient: ['#FF9000', '#FFA900'],
            buttonText: '#000000',
            outbound: '#FFA900'
        });

        const palette = getLayerCardPalette('lightning');
        expect(palette.headerColors).toEqual(['#FF9000', '#FFA900']);
        expect(palette.headerText).toBe('#000000');
        expect(palette.cardSurface).toBe('#31363F');
    });

    it('respects custom header gradient overrides such as Ecash high-balance warning', () => {
        mockTheme({
            generalStyle: 'dark',
            background: '#1F242D',
            secondary: '#31363F',
            modalBackground: '#31363F',
            text: 'white',
            secondaryText: '#A7A9AC'
        });

        const palette = getLayerCardPalette('ecash', ['#E14C4C', '#992600']);
        expect(palette.headerColors).toEqual(['#E14C4C', '#992600']);
    });
});
