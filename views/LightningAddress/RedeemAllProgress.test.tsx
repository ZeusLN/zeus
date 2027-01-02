jest.mock('mobx-react', () => {
    const ReactLib = require('react');
    return {
        inject: (...names: string[]) => {
            return (Component: any) => (props: any) => {
                const stores = require('../../stores/Stores');
                const map: Record<string, any> = {
                    FiatStore: stores.fiatStore,
                    UnitsStore: stores.unitsStore,
                    SettingsStore: stores.settingsStore
                };
                const injected: Record<string, any> = {};
                for (const name of names) {
                    if (name in map && props[name] === undefined) {
                        injected[name] = map[name];
                    }
                }
                const merged = { ...injected, ...props };
                return ReactLib.createElement(Component, merged);
            };
        },
        observer: (component: any) => component
    };
});
jest.mock('../../stores/Stores', () => ({
    settingsStore: { settings: {} },
    fiatStore: {},
    unitsStore: {}
}));
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../assets/images/SVG/Clock.svg', () => 'ClockIcon');
jest.mock('../../components/Text', () => {
    const { Text } = require('react-native');
    return ({ children, style }: any) => <Text style={style}>{children}</Text>;
});
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string, substitutions?: any) =>
        substitutions ? `${key} ${JSON.stringify(substitutions)}` : key,
    formatInlineNoun: (value: string) => value
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));

import * as React from 'react';
import { act, render, screen } from '@testing-library/react-native';

import * as Stores from '../../stores/Stores';
import RedeemAllProgress, { COUNT_UP_DURATION_MS } from './RedeemAllProgress';

const { fiatStore, settingsStore, unitsStore } = Stores as any;

const amountText = () => {
    const first = screen.container.queryAll((n) => n.type === 'Text')[0];
    return [first.props.children].flat().join('');
};

const amount = () => Number(amountText().replace(/,/g, ''));

describe('RedeemAllProgress', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        Object.assign(settingsStore, {
            settings: {
                fiat: 'USD',
                display: { showMillisatoshiAmounts: true },
                privacy: { lurkerMode: false }
            },
            lurkerExposed: false,
            toggleLurker: jest.fn()
        });
        Object.assign(fiatStore, {
            fiatRates: [],
            loading: false,
            getSymbol: () => ({
                symbol: '$',
                space: false,
                rtl: false,
                separatorSwap: false,
                decimalPlaces: 2
            })
        });
        Object.assign(unitsStore, { units: 'sats', changeUnits: jest.fn() });
    });

    afterEach(() => jest.useRealTimers());

    it('shows how many of the payments have been redeemed', async () => {
        await render(
            <RedeemAllProgress redeemed={3} total={7} amountMsat={0} />
        );

        expect(
            screen.getByText(
                'views.Settings.LightningAddress.redeemAllProgress {"redeemed":3,"total":7}'
            )
        ).toBeTruthy();
        const liveRegion = screen.getByLabelText(
            'views.Settings.LightningAddress.redeemAllProgress {"redeemed":3,"total":7}'
        );
        expect(liveRegion.props.accessibilityLiveRegion).toBe('polite');
    });

    it('starts at the amount it is given', async () => {
        await render(
            <RedeemAllProgress redeemed={1} total={2} amountMsat={21000} />
        );

        expect(amount()).toBe(21);
    });

    it('counts up to a new amount in whole sats', async () => {
        const { rerender } = await render(
            <RedeemAllProgress redeemed={0} total={2} amountMsat={0} />
        );

        await rerender(
            <RedeemAllProgress redeemed={1} total={2} amountMsat={100000} />
        );
        await act(async () => {
            jest.advanceTimersByTime(COUNT_UP_DURATION_MS / 4);
        });
        const partway = amount();
        expect(partway).toBeGreaterThan(0);
        expect(partway).toBeLessThan(100);
        expect(Number.isInteger(partway)).toBe(true);

        await act(async () => {
            jest.advanceTimersByTime(COUNT_UP_DURATION_MS);
        });
        expect(amount()).toBe(100);
    });

    it('lands on the exact amount, including millisats', async () => {
        const { rerender } = await render(
            <RedeemAllProgress redeemed={0} total={2} amountMsat={0} />
        );

        await rerender(
            <RedeemAllProgress redeemed={1} total={2} amountMsat={1500} />
        );
        await act(async () => {
            jest.advanceTimersByTime(COUNT_UP_DURATION_MS * 2);
        });

        expect(amount()).toBe(1.5);
    });

    it('counts up from the previous total, not from zero', async () => {
        const { rerender } = await render(
            <RedeemAllProgress redeemed={1} total={3} amountMsat={50000} />
        );

        await rerender(
            <RedeemAllProgress redeemed={2} total={3} amountMsat={60000} />
        );
        await act(async () => {
            jest.advanceTimersByTime(COUNT_UP_DURATION_MS / 4);
        });
        expect(amount()).toBeGreaterThanOrEqual(50);
        expect(amount()).toBeLessThan(60);

        await act(async () => {
            jest.advanceTimersByTime(COUNT_UP_DURATION_MS);
        });
        expect(amount()).toBe(60);
    });

    it('masks the cumulative amount in lurker mode, including during the hold', async () => {
        settingsStore.settings.privacy = { lurkerMode: true };

        const { rerender } = await render(
            <RedeemAllProgress redeemed={1} total={2} amountMsat={21000} />
        );

        expect(screen.queryByText('21')).toBeNull();
        expect(amountText()).not.toMatch(/\d/);

        await rerender(
            <RedeemAllProgress redeemed={2} total={2} amountMsat={100000} />
        );
        await act(async () => {
            jest.advanceTimersByTime(COUNT_UP_DURATION_MS * 2);
        });

        expect(screen.queryByText('100')).toBeNull();
        expect(amountText()).not.toMatch(/\d/);
    });
});
