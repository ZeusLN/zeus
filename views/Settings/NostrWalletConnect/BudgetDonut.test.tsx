import React from 'react';
import { render, screen } from '@testing-library/react-native';

// each ring named by its colour, track and value
jest.mock('react-native-circular-progress-indicator', () => {
    const { View } = require('react-native');
    return {
        CircularProgressBase: (props: any) => (
            <View
                testID={`ring:${props.activeStrokeColor}:${
                    props.inActiveStrokeColor
                }:${Math.round(props.value)}`}
            />
        )
    };
});
jest.mock('@rneui/themed', () => ({ Icon: () => null }));
jest.mock('../../../components/Amount', () => {
    const { Text } = require('react-native');
    return ({ sats }: any) => <Text>{`amount:${sats}`}</Text>;
});
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: jest.fn((name: string) => name)
}));
jest.mock('../../../utils/LocaleUtils', () => ({
    localeString: jest.fn((key: string, subs?: Record<string, any>) =>
        subs ? `${key}:${Object.values(subs).join('/')}` : key
    )
}));
// the real renewal timing, without the native modules behind the stores
jest.mock('../../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {}
}));
jest.mock('react-native-notifications', () => ({
    Notifications: { postLocalNotification: jest.fn() }
}));
jest.mock('../../../stores/Stores', () => ({
    settingsStore: { settings: {}, implementation: 'lnd' },
    fiatStore: {},
    unitsStore: { units: 'sats' },
    notesStore: {}
}));
// draw the ring at once
jest.mock('./form/AnimatedEntry', () => ({ useReduceMotion: () => true }));

import { BudgetRenewalType } from '../../../models/NWCConnection';
import BudgetDonut, {
    budgetSegments,
    remainingPercent,
    renewalText
} from './BudgetDonut';

const NWC = 'views.Settings.NostrWalletConnect';
const DAY = 24 * 60 * 60 * 1000;

describe('budgetSegments', () => {
    it('splits the budget into what is left, spent and pending', () => {
        expect(
            budgetSegments({
                limitSats: 100_000,
                spentSats: 30_000,
                pendingSats: 5_000
            })
        ).toEqual([
            { key: 'remaining', sats: 65_000, fraction: 0.65 },
            { key: 'spent', sats: 30_000, fraction: 0.3 },
            { key: 'pending', sats: 5_000, fraction: 0.05 }
        ]);
    });

    it('fills the ring with spending past the limit', () => {
        const [remaining, spent, pending] = budgetSegments({
            limitSats: 1_000,
            spentSats: 1_500,
            pendingSats: 500
        });
        expect(remaining.fraction).toBe(0);
        expect(spent.fraction).toBe(0.75);
        expect(pending.fraction).toBe(0.25);
    });
});

describe('remainingPercent', () => {
    it('rounds, and stays within 0 to 100', () => {
        expect(remainingPercent(65_000, 100_000)).toBe(65);
        expect(remainingPercent(0, 100_000)).toBe(0);
        expect(remainingPercent(10, 0)).toBe(0);
    });

    it('never shows 0% with sats left, or 100% with sats spent', () => {
        expect(remainingPercent(4, 1_000)).toBe(1);
        expect(remainingPercent(996, 1_000)).toBe(99);
        expect(remainingPercent(1_000, 1_000)).toBe(100);
    });
});

describe('renewalText', () => {
    const now = Date.UTC(2026, 11, 14);

    it('says a connection saved without a renewal does not renew', () => {
        expect(
            renewalText(
                undefined as unknown as BudgetRenewalType,
                undefined,
                now
            )
        ).toBe(`${NWC}.budgetDoesNotRenew`);
    });

    it('says a budget that never renews does not', () => {
        expect(renewalText(BudgetRenewalType.Never, undefined, now)).toBe(
            `${NWC}.budgetDoesNotRenew`
        );
    });

    it('counts the whole days left in the period', () => {
        expect(
            renewalText(
                BudgetRenewalType.Monthly,
                new Date(now - 18 * DAY),
                now
            )
        ).toBe(`${NWC}.budgetRenewsIn:12`);
        expect(
            renewalText(BudgetRenewalType.Weekly, new Date(now - 6 * DAY), now)
        ).toBe(`${NWC}.budgetRenewsInOneDay`);
        expect(
            renewalText(
                BudgetRenewalType.Daily,
                new Date(now - 20 * 60 * 60 * 1000),
                now
            )
        ).toBe(`${NWC}.budgetRenewsWithinDay`);
    });
});

describe('BudgetDonut', () => {
    const props = {
        limitSats: 100_000,
        spentSats: 30_000,
        pendingSats: 5_000,
        remainingSats: 65_000,
        renewal: BudgetRenewalType.Monthly
    };

    it('shows the share left, a legend and the total', async () => {
        await render(<BudgetDonut {...props} />);
        expect(screen.getByText(`${NWC}.budgetTitle.monthly`)).toBeTruthy();
        expect(screen.getByText('65%')).toBeTruthy();
        expect(screen.getByText(`${NWC}.budgetPending`)).toBeTruthy();
        expect(screen.getByText('amount:65000')).toBeTruthy();
        expect(screen.getByText('amount:30000')).toBeTruthy();
        expect(screen.getByText('amount:5000')).toBeTruthy();
        expect(screen.getByText('amount:100000')).toBeTruthy();
    });

    it('draws spending over the track, pending a lighter shade', async () => {
        await render(<BudgetDonut {...props} />);
        // what is left is the track itself, not a part of its own
        expect(screen.getByTestId('ring:success:secondary:0')).toBeTruthy();
        expect(screen.getByTestId('ring:success:transparent:30')).toBeTruthy();
        // pending is drawn from where spent ends, under it and lighter
        const pending = screen.getByTestId('budget-pending-ring');
        expect(pending.props.style).toContainEqual({ opacity: 0.45 });
        expect(screen.getByTestId('ring:success:transparent:35')).toBeTruthy();
        expect(screen.getByText('65%').props.style).toContainEqual({
            color: 'text'
        });
    });

    it('hides Pending when nothing is pending', async () => {
        await render(
            <BudgetDonut {...props} pendingSats={0} remainingSats={70_000} />
        );
        expect(screen.queryByText(`${NWC}.budgetPending`)).toBeNull();
        expect(screen.queryByTestId('budget-pending-ring')).toBeNull();
    });

    it('turns the spending orange from 60% used', async () => {
        // half used is still green
        const { rerender } = await render(
            <BudgetDonut {...props} spentSats={45_000} remainingSats={50_000} />
        );
        expect(screen.getByTestId('ring:success:transparent:45')).toBeTruthy();

        await rerender(
            <BudgetDonut {...props} spentSats={55_000} remainingSats={40_000} />
        );
        expect(
            screen.getByTestId('ring:highlight:transparent:55')
        ).toBeTruthy();
        expect(screen.getByText('40%').props.style).toContainEqual({
            color: 'highlight'
        });
    });

    it('turns the spending red from 80% used', async () => {
        await render(
            <BudgetDonut {...props} spentSats={75_000} remainingSats={20_000} />
        );
        expect(screen.getByTestId('ring:warning:transparent:75')).toBeTruthy();
        expect(screen.getByText('20%').props.style).toContainEqual({
            color: 'warning'
        });
    });

    it('stays red once the budget is used up', async () => {
        await render(
            <BudgetDonut
                {...props}
                spentSats={95_000}
                pendingSats={5_000}
                remainingSats={0}
            />
        );
        expect(screen.getByTestId('ring:warning:transparent:95')).toBeTruthy();
        expect(screen.getByText('0%').props.style).toContainEqual({
            color: 'warning'
        });
    });
});
