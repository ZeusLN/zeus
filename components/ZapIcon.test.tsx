jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#A7A9AC'
}));
jest.mock('../assets/images/SVG/Nostrich.svg', () => 'NostrichIcon');
const mockWindow = { fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
    __esModule: true,
    default: () => ({ width: 400, height: 800, scale: 3, ...mockWindow })
}));

import * as React from 'react';
import { render, screen } from '@testing-library/react-native';

import ZapIcon from './ZapIcon';

const renderWithFontScale = async (fontScale: number) => {
    mockWindow.fontScale = fontScale;
    await render(<ZapIcon />);
    const icon = screen.container.queryAll(
        (n: any) => n.type === 'NostrichIcon'
    )[0];
    return { icon, box: icon.parent };
};

// Jest runs as iOS, where ListItem.Subtitle text is 15 high
describe('ZapIcon', () => {
    it('centers the 14 high icon in a box as tall as the capitals', async () => {
        const { icon, box } = await renderWithFontScale(1);

        expect(icon.props).toMatchObject({ width: 14, height: 14 });
        expect(box?.props.style).toMatchObject({
            width: 14,
            height: 11,
            justifyContent: 'center'
        });
    });

    it('grows the box with the system font scale', async () => {
        const { icon, box } = await renderWithFontScale(1.3);

        expect(icon.props).toMatchObject({ width: 14, height: 14 });
        expect(box?.props.style).toMatchObject({ height: 14 });
    });
});
