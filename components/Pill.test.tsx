import React from 'react';
import { render, screen } from '@testing-library/react-native';

jest.mock('react-native-gesture-handler', () => ({
    ScrollView: ({ children }: any) => children
}));
jest.mock('../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));

import Pill from './Pill';

describe('Pill', () => {
    it('shrinks a title to one line only when asked to', async () => {
        const { rerender } = await render(<Pill title="1,000,000 sats" />);
        const title = () => screen.getByText('1,000,000 sats').props;
        expect(title().numberOfLines).toBeUndefined();
        expect(title().adjustsFontSizeToFit).toBeUndefined();

        await rerender(<Pill title="1,000,000 sats" shrinkToFit />);
        expect(title().numberOfLines).toBe(1);
        expect(title().adjustsFontSizeToFit).toBe(true);
    });
});
