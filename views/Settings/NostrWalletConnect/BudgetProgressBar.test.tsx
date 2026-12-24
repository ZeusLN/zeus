import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';

jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: jest.fn((name: string) => name)
}));
jest.mock('../../../utils/LocaleUtils');

import BudgetProgressBar from './BudgetProgressBar';

const fill = () =>
    StyleSheet.flatten(screen.getByTestId('budget-progress-fill').props.style);

describe('BudgetProgressBar', () => {
    it('shows an empty track for nothing spent', async () => {
        await render(<BudgetProgressBar percentage={0} />);
        expect(screen.queryByTestId('budget-progress-fill')).toBeNull();
        expect(
            screen.getByRole('progressbar').props.accessibilityValue
        ).toEqual({ min: 0, max: 100, now: 0 });
    });

    it('still shows a small spend', async () => {
        await render(<BudgetProgressBar percentage={0.4} />);
        expect(fill().width).toBe('2%');
        expect(fill().backgroundColor).toBe('success');
    });

    it('is green below 60%, orange from 60% and red from 80%', async () => {
        await render(<BudgetProgressBar percentage={59} />);
        expect(fill().backgroundColor).toBe('success');

        await render(<BudgetProgressBar percentage={60} />);
        expect(fill().backgroundColor).toBe('highlight');

        await render(<BudgetProgressBar percentage={80} />);
        expect(fill().backgroundColor).toBe('warning');

        await render(<BudgetProgressBar percentage={120} />);
        expect(fill().width).toBe('100%');
        expect(fill().backgroundColor).toBe('warning');
    });

    it('tells screen readers it is the budget used, without rounding to empty or full', async () => {
        await render(<BudgetProgressBar percentage={0.4} />);
        const bar = screen.getByRole('progressbar');
        expect(bar.props.accessibilityLabel).toBe(
            'views.Settings.NostrWalletConnect.budgetUsedBar'
        );
        expect(bar.props.accessibilityValue.now).toBe(1);

        await render(<BudgetProgressBar percentage={99.6} />);
        expect(
            screen.getByRole('progressbar').props.accessibilityValue.now
        ).toBe(99);
    });
});
