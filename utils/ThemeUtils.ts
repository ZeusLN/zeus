import { settingsStore } from '../stores/Stores';

const Kyriaki: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#1E2022',
    secondary: '#31363F',
    modalBackground: '#31363F',
    text: 'white',
    secondaryText: '#A7A9AC',
    highlight: '#FFA900',
    error: '#992600',
    separator: '#31363F',
    outbound: '#FFA900',
    inbound: '#FFF0CA',
    outboundReserve: '#B7B7B7',
    inboundReserve: '#636569',
    success: '#46BE43',
    warning: '#E14C4C',
    warningReserve: '#EA8181',
    bitcoin: '#FFB040',
    delete: '#992600',
    bolt: '#FFF',
    chain: '#FFF',
    disabled: '#767577',
    buttonBackground: '#FFA900',
    buttonGradient: ['#FF9000', '#FFA900'],
    buttonText: '#000000',
    buttonTextSecondary: 'gray',
    qr: '#000',
    qrBackground: '#FFA900',
    qrLogoBackground: '#FFA900',
    qrFrame: '#FFD93F',
    action: '#FFF'
};

const Light: { [key: string]: any } = {
    generalStyle: 'light',
    background: '#fff',
    secondary: '#f0f0f0',
    modalBackground: '#ffffff',
    text: 'black',
    secondaryText: '#8a8999',
    buttonText: 'black',
    highlight: 'orange',
    error: '#cc3300',
    separator: '#CED0CE',
    outbound: '#FFD93F',
    inbound: '#FFF0CA',
    outboundReserve: '#B7B7B7',
    inboundReserve: '#636569',
    success: '#46BE43',
    warning: '#E14C4C',
    warningReserve: '#EA8181',
    bitcoin: '#FFB040',
    delete: '#cc3300',
    qrFrame: '#FFD93F',
    bolt: '#FFD93F',
    chain: '#FFD93F',
    disabled: '#767577'
    // TODO: pick outbound and inbound colors for light and junkie themes
    // TODO: success / warning / bitcoin colors for light and junkie (are they just the same?)
};

const Dark: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#1F242D',
    secondary: '#31363F',
    modalBackground: '#31363F',
    text: 'white',
    secondaryText: '#A7A9AC',
    highlight: '#ffd24b',
    error: '#992600',
    separator: '#31363F',
    outbound: '#FFD93F',
    inbound: '#FFF0CA',
    outboundReserve: '#B7B7B7',
    inboundReserve: '#636569',
    success: '#46BE43',
    warning: '#E14C4C',
    warningReserve: '#EA8181',
    bitcoin: '#FFB040',
    delete: '#992600',
    qrFrame: '#FFD93F',
    bolt: '#FFD93F',
    chain: '#FFD93F',
    disabled: '#767577',
    invertQrIcons: false,
    buttonText: '#FFF'
};

const Spooky: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#000',
    gradientBackground: ['#1E2022', '#000000', '#000000', '#000000'],
    secondary: '#31363F',
    modalBackground: '#31363F',
    text: 'white',
    secondaryText: '#A7A9AC',
    highlight: '#eb6123',
    error: '#992600',
    separator: '#31363F',
    outbound: '#eb6123',
    inbound: '#ffc680',
    success: '#46BE43',
    warning: '#E14C4C',
    bitcoin: '#FFB040',
    delete: '#992600',
    qr: '#eb6123',
    qrBackground: '#000',
    qrLogoBackground: '#eb6123',
    invertQrIcons: false,
    qrFrame: '#eb6123',
    bolt: '#FFF',
    chain: '#FFF',
    disabled: '#767577',
    buttonBackground: '#eb6123',
    buttonText: '#000',
    action: '#FFF'
};

const BlackedOut: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#000',
    secondary: '#141414',
    modalBackground: '#141414',
    separator: '#141414'
};

const Monochrome: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#000',
    gradientBackground: ['#141414', '#000000'],
    secondary: '#1F1F1F',
    modalBackground: '#1F1F1F',
    separator: '#1F1F1F',
    highlight: '#FFFFFF',
    outbound: '#FFFFFF',
    inbound: '#8A8A8A',
    bolt: '#FFFFFF',
    chain: '#FFFFFF',
    buttonBackground: '#FFFFFF',
    buttonText: '#000000',
    qr: '#000000',
    qrBackground: '#FFFFFF',
    qrLogoBackground: '#FFFFFF',
    qrFrame: '#FFFFFF',
    action: '#FFFFFF'
};

const Scarlet: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#56042c',
    secondary: '#8A1538',
    modalBackground: '#8A1538',
    separator: '#8A1538',
    highlight: '#ffd24b'
};

const Purple: { [key: string]: any } = {
    generalStyle: 'light',
    background: '#dbd0e1',
    secondary: '#ba9cbf',
    modalBackground: '#dbd0e1',
    text: '#776d86',
    secondaryText: '#6f7286',
    placeholderText: '#948BA3',
    highlight: '#ffd24b',
    error: '#C9592D',
    separator: '##9fa3bf',
    outbound: '#FFD93F',
    inbound: '#FFF0CA',
    success: '#46BE43',
    warning: '#E14C4C',
    bitcoin: '#FFB040'
};

const Blueberry: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#04235A',
    secondary: '#064490',
    modalBackground: '#064490',
    separator: '#064490',
    highlight: '#ffd24b'
};

const DeepPurple: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#0a0612',
    secondary: '#150c25',
    modalBackground: '#150c25',
    separator: '#150c25',
    highlight: '#ffd24b'
};

const Deadpool: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#000',
    secondary: '#D12531',
    modalBackground: '#000',
    text: '#F4F9FF',
    secondaryText: '#F4F9FF',
    placeholderText: '#E8A0A6',
    highlight: '#ffd24b',
    error: '#D12531',
    separator: '#D12531',
    outbound: '#D12531',
    inbound: '#838996',
    success: '#46BE43',
    //warning: '#FFD699',
    //bitcoin: '#D12531'
    delete: '#FFD699',
    qrFrame: '#D12531',
    bolt: '#F4F9FF',
    chain: '#F4F9FF'
};

const Mighty: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#472243',
    secondary: '#006a65',
    modalBackground: '#472243',
    separator: '#006a65',
    highlight: '#fdb827',
    bolt: '#fdb827',
    chain: '#fdb827'
};

const Green: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#00793f',
    text: '#fff',
    secondary: '#204c39',
    modalBackground: '#204c39',
    separator: '#204c39',
    highlight: '#ffd24b',
    bolt: '#fff',
    chain: '#fff'
};

const Pub: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#000',
    gradientBackground: ['#1E2022', '#000000'],
    secondary: '#31363F',
    modalBackground: '#31363F',
    text: 'white',
    secondaryText: '#A7A9AC',
    highlight: '#dccfff',
    error: '#992600',
    separator: '#31363F',
    outbound: '#4C09F4',
    inbound: '#dccfff',
    success: '#46BE43',
    warning: '#E14C4C',
    bitcoin: '#FFB040',
    delete: '#992600',
    qr: '#4C09F4',
    qrBackground: '#FFF',
    qrLogoBackground: '#4C09F4',
    invertQrIcons: true,
    qrFrame: '#FFD93F',
    bolt: '#FFF',
    chain: '#FFF',
    disabled: '#767577',
    buttonBackground: '#4C09F4',
    buttonText: '#FFF',
    action: '#FFF'
};

const Popsicle: { [key: string]: any } = {
    gradientBackground: ['#FF5C98', '#FF9C23'],
    generalStyle: 'dark',
    background: '#FF9C23',
    modalBackground: '#FF9C23',
    separator: '#141414',
    bolt: '#fff',
    chain: '#fff',
    secondaryText: 'lightgray',
    placeholderText: '#A7A9AC'
};

const Nostrich: { [key: string]: any } = {
    gradientBackground: [
        '#000',
        '#1B1B1B',
        '#2A1E36',
        '#3A2152',
        '#49236D',
        '#582688'
    ],
    generalStyle: 'dark',
    background: '#582688',
    secondary: '#141414',
    modalBackground: '#141414',
    separator: '#141414'
};

const OrangeCreamSoda: { [key: string]: any } = {
    gradientBackground: ['#FDB777', '#FDA766', '#FD9346', '#FD7F2C', '#FF6200'],
    generalStyle: 'dark',
    background: '#FF6200',
    secondary: '#141414',
    modalBackground: '#141414',
    separator: '#141414',
    secondaryText: '#E6E6E6',
    placeholderText: '#A7A9AC'
};

const RedMetallic: { [key: string]: any } = {
    gradientBackground: ['#961E1E', '#A72F2F', '#B94A4A'],
    generalStyle: 'dark',
    background: '#B94A4A',
    secondary: '#141414',
    modalBackground: '#141414',
    separator: '#141414'
};

const Radioactive: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#000',
    gradientBackground: ['#191919', '#000000'],
    secondary: '#31363F',
    modalBackground: '#31363F',
    text: 'white',
    secondaryText: '#A7A9AC',
    highlight: '#b8ff0f',
    error: '#992600',
    separator: '#31363F',
    outbound: '#b8ff0f',
    inbound: '#547506',
    success: '#46BE43',
    warning: '#E14C4C',
    bitcoin: '#FFB040',
    delete: '#992600',
    qr: '#b8ff0f',
    qrBackground: '#000',
    qrLogoBackground: '#b8ff0f',
    invertQrIcons: false,
    qrFrame: '#FFD93F',
    bolt: '#FFF',
    chain: '#FFF',
    disabled: '#767577',
    buttonBackground: '#b8ff0f',
    buttonText: '#000',
    action: '#FFF'
};

const Gilded: { [key: string]: any } = {
    generalStyle: 'dark',
    background: '#000',
    // Warm glow anchored at the top-left corner, fading to black
    gradientBackground: ['#4F473C', '#3A342B', '#1C1A16', '#000000'],
    gradientLocations: [0, 0.3, 0.6, 1],
    gradientRadial: { cx: 0, cy: 0, rx: 1.4, ry: 0.8 },
    secondary: '#141414',
    modalBackground: '#141414',
    text: '#FFFFFF',
    secondaryText: '#A3A09A',
    highlight: '#D5BF8D',
    error: '#992600',
    separator: '#262523',
    outbound: '#D5BF8D',
    inbound: '#5E5442',
    outboundReserve: '#B7B7B7',
    inboundReserve: '#636569',
    success: '#46BE43',
    warning: '#E14C4C',
    warningReserve: '#EA8181',
    bitcoin: '#E8D5A8',
    delete: '#992600',
    qr: '#000',
    qrBackground: '#D5BF8D',
    qrLogoBackground: '#D5BF8D',
    invertQrIcons: false,
    qrFrame: '#D5BF8D',
    bolt: '#E8D5A8',
    chain: '#E8D5A8',
    disabled: '#767577',
    buttonBackground: '#D5BF8D',
    buttonText: '#1A1814',
    buttonTextSecondary: '#A3A09A',
    action: '#FFF'
};

const Ember: { [key: string]: any } = {
    ...Gilded,
    // #FFA900 at 30%, 20% and 9% over black
    gradientBackground: ['#4D3300', '#332200', '#170F00', '#000000'],
    // Gilded's surfaces moved 8% toward #FFA900 so rows share the glow's hue
    secondary: '#272012',
    modalBackground: '#272012',
    separator: '#373020',
    highlight: '#FFA900',
    outbound: '#FFA900',
    qrBackground: '#FFA900',
    qrLogoBackground: '#FFA900',
    qrFrame: '#FFA900',
    buttonBackground: '#FFA900',
    bitcoin: '#FFA900',
    bolt: '#FFA900',
    chain: '#FFA900'
};

function activeTheme(): string | undefined {
    const { settings } = settingsStore;
    return settings.display && settings.display.theme;
}

export function themeColor(themeString: string): any {
    return themeColorFor(undefined, themeString);
}

// Looks a color up in the given theme, or in the selected theme when `theme`
// is undefined. The theme picker uses it to draw previews of themes that are
// not applied.
export function themeColorFor(
    theme: string | undefined,
    themeString: string
): any {
    switch (theme ?? activeTheme()) {
        case 'kyriaki':
            return Kyriaki[themeString] || Dark[themeString];
        case 'light':
            return Light[themeString] || Dark[themeString];
        case 'orange':
            return Spooky[themeString] || Light[themeString];
        case 'blacked-out':
            return BlackedOut[themeString] || Dark[themeString];
        case 'monochrome':
            return Monochrome[themeString] || Dark[themeString];
        case 'scarlet':
            return Scarlet[themeString] || Dark[themeString];
        case 'purple':
            return Purple[themeString] || Light[themeString];
        case 'blueberry':
            return Blueberry[themeString] || Dark[themeString];
        case 'deep-purple':
            return DeepPurple[themeString] || Dark[themeString];
        case 'deadpool':
            return Deadpool[themeString] || Dark[themeString];
        case 'mighty':
            return Mighty[themeString] || Dark[themeString];
        case 'green':
            return Green[themeString] || Dark[themeString];
        case 'pub':
            return Pub[themeString] || Dark[themeString];
        case 'popsicle':
            return Popsicle[themeString] || Dark[themeString];
        case 'nostrich':
            return Nostrich[themeString] || Dark[themeString];
        case 'orange-cream-soda':
            return OrangeCreamSoda[themeString] || Dark[themeString];
        case 'red-metallic':
            return RedMetallic[themeString] || Dark[themeString];
        case 'radioactive':
            return Radioactive[themeString] || Dark[themeString];
        case 'gilded':
            return Gilded[themeString] || Dark[themeString];
        case 'ember':
            return Ember[themeString] || Dark[themeString];
        default:
            return Dark[themeString];
    }
}

// Color for placeholder text in inputs and search bars. Some themes use a
// secondaryText that is nearly identical to text, so they define a dedicated
// placeholderText color to keep placeholders distinguishable from user input.
export function placeholderColor(): string {
    return themeColor('placeholderText') || themeColor('secondaryText');
}

// based on https://stackoverflow.com/a/41491220/1836528
export function isLightTheme(theme?: string) {
    return relativeLuminance(themeColorFor(theme, 'background')) > 0.179;
}

function relativeLuminance(backgroundColor: string) {
    if (backgroundColor.startsWith('#') && backgroundColor.length === 4) {
        backgroundColor =
            '#' +
            `${backgroundColor[1]}${backgroundColor[1]}` +
            `${backgroundColor[2]}${backgroundColor[2]}` +
            `${backgroundColor[3]}${backgroundColor[3]}`;
    }
    var color =
        backgroundColor.charAt(0) === '#'
            ? backgroundColor.substring(1, 7)
            : backgroundColor;
    var r = parseInt(color.substring(0, 2), 16); // hexToR
    var g = parseInt(color.substring(2, 4), 16); // hexToG
    var b = parseInt(color.substring(4, 6), 16); // hexToB
    var uicolors = [r / 255, g / 255, b / 255];
    var c = uicolors.map((col) => {
        if (col <= 0.03928) {
            return col / 12.92;
        }
        return Math.pow((col + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

// Two shades for the alternating groups of an address: black or white,
// whichever reads better on the background, and that color faded into the
// background while it keeps a 4.5:1 contrast. Not the theme's text color,
// which can be a name or too faint for an address.
export function addressGroupColors(background: string): [string, string] {
    const luminance = relativeLuminance(background);
    const contrast = (color: string) => {
        const other = relativeLuminance(color);
        return (
            (Math.max(luminance, other) + 0.05) /
            (Math.min(luminance, other) + 0.05)
        );
    };
    const strong = luminance > 0.179 ? '#000000' : '#ffffff';
    for (let step = 7; step > 0; step--) {
        const faded = blendHexColors(strong, background, step / 20);
        if (contrast(faded) >= 4.5) return [strong, faded];
    }
    return [strong, strong];
}

export function blendHexColors(hex1: string, hex2: string, t = 0.5) {
    // Clamp t between 0 and 1
    t = Math.max(0, Math.min(1, t));

    // Remove '#' if present
    hex1 = hex1.replace('#', '');
    hex2 = hex2.replace('#', '');

    // Convert hex to RGB
    const r1 = parseInt(hex1.substring(0, 2), 16);
    const g1 = parseInt(hex1.substring(2, 4), 16);
    const b1 = parseInt(hex1.substring(4, 6), 16);

    const r2 = parseInt(hex2.substring(0, 2), 16);
    const g2 = parseInt(hex2.substring(2, 4), 16);
    const b2 = parseInt(hex2.substring(4, 6), 16);

    // Interpolate based on t
    const r = Math.round(r1 + (r2 - r1) * t);
    const g = Math.round(g1 + (g2 - g1) * t);
    const b = Math.round(b1 + (b2 - b1) * t);

    const toHex = (n: number) => n.toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Returns 0–1 intensity ratio based on ecash balance across upgrade tiers.
 * 10k → 0, 100k → 1.
 */
export function getUpgradeIntensity(balance: number): number {
    if (balance < 10_000) return 0;
    return Math.min((balance - 10_000) / 90_000, 1);
}

/**
 * Blend a base color toward the theme error color based on ecash balance.
 * Follows getUpgradeIntensity so the tint stays in step with the Menu glow:
 * 10k → no tint, 100k → 60% blend.
 * Returns undefined when colors aren't valid hex or balance < 10k.
 */
export function getUpgradeBackgroundColor(
    baseColor: string | undefined,
    balance: number
): string | undefined {
    const errorColor = themeColor('error');
    if (!baseColor || !errorColor) return undefined;

    const hexRegex = /^#?[0-9a-fA-F]{6}$/;
    if (!hexRegex.test(baseColor) || !hexRegex.test(errorColor))
        return undefined;

    if (balance >= 10_000) {
        const ratio = getUpgradeIntensity(balance);
        return blendHexColors(baseColor, errorColor, ratio * 0.6);
    }
    return undefined;
}
