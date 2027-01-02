import { blendHexColors, themeColor } from '../../utils/ThemeUtils';

export type LayerAccent = 'lightning' | 'onchain' | 'ecash' | 'account';

export interface LayerCardPalette {
    headerColors: string[];
    headerText: string;
    headerSecondaryText: string;
    cardSurface: string;
    cardBorder: string;
    sectionExpandedBg: string;
    sectionHeaderText: string;
    sectionMetaText: string;
    rowTitleText: string;
    rowMetaText: string;
    divider: string;
    quickActionBg: string;
    quickActionBorder: string;
    quickActionText: string;
    quickActionIcon: string;
    footerBg: string;
    footerText: string;
    accentColor: string;
    statusActive: string;
    statusPending: string;
    statusClosing: string;
    statusInactive: string;
    isLight: boolean;
}

const NAMED_HEX: Record<string, string> = {
    white: '#FFFFFF',
    black: '#000000',
    orange: '#FFA500',
    gray: '#808080',
    grey: '#808080',
    lightgray: '#D3D3D3'
};

export function normalizeHex(color: unknown): string | undefined {
    if (typeof color !== 'string') return undefined;
    const trimmed = color.trim();
    const named = NAMED_HEX[trimmed.toLowerCase()];
    if (named) return named;

    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
        return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
    }
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
        return trimmed;
    }
    return undefined;
}

export function safeBlend(
    base: unknown,
    target: unknown,
    ratio: number,
    fallback: string
): string {
    const hexBase = normalizeHex(base);
    const hexTarget = normalizeHex(target);
    if (!hexBase || !hexTarget) return fallback;
    return blendHexColors(hexBase, hexTarget, ratio);
}

function safeIsLightTheme(): boolean {
    try {
        return themeColor('generalStyle') === 'light';
    } catch {
        return false;
    }
}

function getAccentColor(
    color: (key: string) => any,
    accent: LayerAccent
): string {
    switch (accent) {
        case 'ecash':
            return color('success') || '#46BE43';
        case 'lightning':
            return color('outbound') || color('highlight') || '#FFA900';
        case 'onchain':
        case 'account':
        default:
            return color('bitcoin') || color('highlight') || '#FFB040';
    }
}

export function getLayerCardPaletteFor(
    color: (key: string) => any,
    isLight: boolean,
    accent: LayerAccent,
    customHeaderColors?: string[] | false
): LayerCardPalette {
    const bg = color('background');
    const secondary = color('secondary');
    const modalBg = color('modalBackground') || secondary;
    const text = color('text') || (isLight ? '#111111' : '#FFFFFF');
    const secondaryText =
        color('secondaryText') || (isLight ? '#6B7280' : '#A7A9AC');
    const buttonGradient = color('buttonGradient');
    const buttonBackground = color('buttonBackground');
    const buttonText = color('buttonText');
    const buttonTextSecondary = color('buttonTextSecondary');
    const accentColor = getAccentColor(color, accent);
    const hasAccentButton = Boolean(buttonGradient || buttonBackground);

    let headerColors: string[];
    let headerText: string;
    let headerSecondaryText: string;

    if (customHeaderColors && customHeaderColors.length > 0) {
        headerColors = customHeaderColors;
        headerText = buttonText || text;
        headerSecondaryText = buttonTextSecondary || headerText;
    } else if (buttonGradient) {
        headerColors = buttonGradient;
        headerText = buttonText || text;
        headerSecondaryText = buttonTextSecondary || secondaryText;
    } else if (buttonBackground) {
        headerColors = [buttonBackground, buttonBackground];
        headerText = buttonText || text;
        headerSecondaryText = buttonTextSecondary || secondaryText;
    } else if (isLight) {
        // High-contrast dark header bar on light themes
        headerColors = ['#141414', '#1D1F23'];
        headerText = '#FFFFFF';
        headerSecondaryText = '#A1A1AA';
    } else {
        const topTint = safeBlend(secondary, '#FFFFFF', 0.05, secondary);
        headerColors = [topTint, secondary];
        headerText = buttonText || text;
        headerSecondaryText = buttonTextSecondary || secondaryText;
    }

    if (isLight && !hasAccentButton) {
        const cardSurface = '#FFFFFF';
        return {
            headerColors,
            headerText,
            headerSecondaryText,
            cardSurface,
            cardBorder: 'rgba(17, 24, 39, 0.12)',
            sectionExpandedBg: safeBlend(
                cardSurface,
                accentColor,
                0.11,
                '#F0FDF4'
            ),
            sectionHeaderText: '#111827',
            sectionMetaText: '#6B7280',
            rowTitleText: '#111827',
            rowMetaText: '#6B7280',
            divider: 'rgba(17, 24, 39, 0.08)',
            quickActionBg: '#F9FAFB',
            quickActionBorder: 'rgba(17, 24, 39, 0.08)',
            quickActionText: '#111827',
            quickActionIcon: '#111827',
            footerBg: '#F4F4F5',
            footerText: '#52525B',
            accentColor,
            statusActive: color('success') || '#22C55E',
            statusPending: color('bitcoin') || '#F59E0B',
            statusClosing: color('warning') || '#E14C4C',
            statusInactive: '#9CA3AF',
            isLight: true
        };
    }

    const cardSurface = hasAccentButton
        ? modalBg
        : safeBlend(secondary, bg, 0.55, modalBg);
    const sectionExpandedBg = safeBlend(
        cardSurface,
        accentColor,
        0.13,
        cardSurface
    );
    const footerBg = safeBlend(cardSurface, '#FFFFFF', 0.05, secondary);
    const quickActionBg = safeBlend(cardSurface, '#FFFFFF', 0.06, secondary);

    return {
        headerColors,
        headerText,
        headerSecondaryText,
        cardSurface,
        cardBorder: 'rgba(255, 255, 255, 0.12)',
        sectionExpandedBg,
        sectionHeaderText: text,
        sectionMetaText: secondaryText,
        rowTitleText: text,
        rowMetaText: secondaryText,
        divider: 'rgba(255, 255, 255, 0.08)',
        quickActionBg,
        quickActionBorder: 'rgba(255, 255, 255, 0.09)',
        quickActionText: text,
        quickActionIcon: color('action') || color('highlight') || text,
        footerBg,
        footerText: secondaryText,
        accentColor,
        statusActive: color('success') || '#46BE43',
        statusPending: color('bitcoin') || '#FFB040',
        statusClosing: color('warning') || '#E14C4C',
        statusInactive: color('disabled') || '#767577',
        isLight: false
    };
}

export function getLayerCardPalette(
    accent: LayerAccent,
    customHeaderColors?: string[] | false
): LayerCardPalette {
    return getLayerCardPaletteFor(
        themeColor,
        safeIsLightTheme(),
        accent,
        customHeaderColors
    );
}
