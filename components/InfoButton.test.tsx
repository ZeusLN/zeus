jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../assets/images/SVG/Info.svg', () => 'InfoIcon');

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import InfoButton from './InfoButton';

describe('InfoButton', () => {
    it('renders Info SVG with default size, theme color, hitSlop, and required accessibilityLabel', async () => {
        const onPress = jest.fn();
        await render(
            <InfoButton accessibilityLabel="Export info" onPress={onPress} />
        );

        const button = screen.getByRole('button', { name: 'Export info' });
        expect(button.props.hitSlop).toEqual({
            top: 8,
            bottom: 8,
            left: 8,
            right: 8
        });

        const icons = screen.container.queryAll(
            (n: any) => n.type === 'InfoIcon'
        );
        expect(icons).toHaveLength(1);
        expect(icons[0].props).toMatchObject({
            width: 24,
            height: 24,
            color: 'theme:text'
        });

        await fireEvent.press(button);
        expect(onPress).toHaveBeenCalledTimes(1);
    });

    it('forwards custom size, color, hitSlop, style, and testID', async () => {
        await render(
            <InfoButton
                testID="custom-info"
                accessibilityLabel="Custom info"
                size={16}
                color="theme:secondaryText"
                hitSlop={10}
                style={{ marginLeft: 6 }}
                onPress={jest.fn()}
            />
        );

        const button = screen.getByTestId('custom-info');
        expect(button.props.accessibilityRole).toBe('button');
        expect(button.props.accessibilityLabel).toBe('Custom info');
        expect(button.props.hitSlop).toBe(10);
        expect(button.props.style).toMatchObject({ marginLeft: 6 });

        const icon = screen.container.queryAll(
            (n: any) => n.type === 'InfoIcon'
        )[0];
        expect(icon.props).toMatchObject({
            width: 16,
            height: 16,
            color: 'theme:secondaryText'
        });
    });
});
