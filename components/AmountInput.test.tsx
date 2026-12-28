jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
// AmountUtils and the component's own conversion read these module stores;
// the component reads the same objects through its props
jest.mock('../stores/Stores', () => ({
    settingsStore: { settings: {} },
    fiatStore: {},
    unitsStore: {}
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../NavigationService', () => ({ navigate: jest.fn() }));
jest.mock('./Amount', () => 'Amount');
jest.mock('../assets/images/SVG/ExchangeBitcoin.svg', () => 'ExchangeBitcoin');
jest.mock('../assets/images/SVG/ExchangeFiat.svg', () => 'ExchangeFiat');

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import AmountInput from './AmountInput';
import NavigationService from '../NavigationService';
import * as Stores from '../stores/Stores';

// the mocked stores, typed loosely so tests can set partial state
const { fiatStore, settingsStore, unitsStore } = Stores as any;

const NEXT_UNIT: Record<string, string> = {
    sats: 'BTC',
    BTC: 'fiat',
    fiat: 'sats'
};

beforeEach(() => {
    (NavigationService.navigate as jest.Mock).mockClear();
    Object.assign(settingsStore, {
        settings: { fiat: 'USD', fiatEnabled: true }
    });
    Object.assign(fiatStore, {
        fiatRates: [{ code: 'USD', rate: 50_000 }],
        getSymbol: () => ({ symbol: '$', decimalPlaces: 2 }),
        getRate: (sats: boolean) => (sats ? '$50.00 per 1k sats' : '$50,000'),
        formatAmountForDisplay: (amount: string) => `$${amount}`
    });
    Object.assign(unitsStore, {
        units: 'sats',
        getNextUnit: () => NEXT_UNIT[unitsStore.units],
        changeUnits: jest.fn(() => {
            unitsStore.units = NEXT_UNIT[unitsStore.units];
        })
    });
});

const renderInput = (props: Record<string, any> = {}) => {
    const onAmountChange = jest.fn();
    const element = (extra: Record<string, any> = {}) => (
        <AmountInput
            {...({
                onAmountChange,
                FiatStore: fiatStore,
                SettingsStore: settingsStore,
                UnitsStore: unitsStore,
                ...props,
                ...extra
            } as any)}
        />
    );
    return render(element()).then((view) => ({
        onAmountChange,
        rerender: (extra: Record<string, any>) => view.rerender(element(extra))
    }));
};

const hosts = (type: string) =>
    screen.container.queryAll((n) => n.type === type);

// the sats each conversion row under the input is given, by unit
const conversions = () =>
    Object.fromEntries(
        hosts('Amount').map((n) => [n.props.fixedUnits, n.props.sats])
    );

const openKeypad = (shown: string) => fireEvent.press(screen.getByText(shown));

const keypadParams = () => {
    const calls = (NavigationService.navigate as jest.Mock).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('AmountKeypad');
    return calls[0][1];
};

describe('AmountInput display', () => {
    it.each([
        ['sats', '1234', '1,234 sats'],
        ['sats', '1', '1 sat'],
        ['sats', '', '0 sats'],
        ['BTC', '0.5', '₿0.5'],
        ['fiat', '12.5', '$12.5']
    ])('shows a %s amount of %p as %p', async (units, amount, shown) => {
        unitsStore.units = units;
        await renderInput({ amount });

        expect(screen.getByText(shown)).toBeOnTheScreen();
    });

    it('converts a sats prop into the active unit when no amount is given', async () => {
        unitsStore.units = 'BTC';
        await renderInput({ sats: '100000' });

        expect(screen.getByText('₿0.00 1')).toBeOnTheScreen();
    });

    it('converts a sats prop into fiat at the selected rate', async () => {
        await renderInput({ sats: '100000', forceUnit: 'fiat' });

        expect(screen.getByText('$50.00')).toBeOnTheScreen();
    });

    it('shows the forced unit over the active one', async () => {
        unitsStore.units = 'BTC';
        await renderInput({ amount: '2100', forceUnit: 'sats' });

        expect(screen.getByText('2,100 sats')).toBeOnTheScreen();
    });

    it('greys out a zero amount', async () => {
        await renderInput({ amount: '0' });

        expect(screen.getByText('0 sats')).toHaveStyle({
            color: 'theme:secondaryText'
        });
    });

    it('outlines the input on error', async () => {
        await renderInput({ amount: '1', error: true });

        expect(screen.getByText('1 sat').parent).toHaveStyle({
            borderWidth: 1,
            borderColor: 'theme:error'
        });
    });

    it('fills the input with the secondary color by default', async () => {
        await renderInput({ amount: '1' });

        expect(screen.getByText('1 sat').parent).toHaveStyle({
            backgroundColor: 'theme:secondary'
        });
    });

    it('fills the input with the given background color', async () => {
        await renderInput({
            amount: '1',
            inputBackgroundColor: 'theme:background'
        });

        expect(screen.getByText('1 sat').parent).toHaveStyle({
            backgroundColor: 'theme:background'
        });
    });
});

describe('AmountInput conversions', () => {
    it('reports the starting amount in sats', async () => {
        unitsStore.units = 'BTC';
        const { onAmountChange } = await renderInput({ amount: '0.001' });

        expect(onAmountChange).toHaveBeenCalledWith('0.001', '100000');
        expect(conversions()).toEqual({ fiat: '100000', sats: '100000' });
    });

    it('reports zero sats when there is no starting amount', async () => {
        const { onAmountChange } = await renderInput();

        expect(onAmountChange).toHaveBeenCalledWith(undefined, '0');
    });

    it('converts a fiat amount at the selected rate', async () => {
        unitsStore.units = 'fiat';
        await renderInput({ amount: '25' });

        expect(conversions()).toEqual({ BTC: '50000', sats: '50000' });
    });

    it('shows the rate and the other two units under the input', async () => {
        await renderInput({ amount: '1000' });

        expect(screen.getByText('$50.00 per 1k sats')).toBeOnTheScreen();
        expect(conversions()).toEqual({ fiat: '1000', BTC: '1000' });
    });

    it('leaves out fiat when it is disabled', async () => {
        settingsStore.settings.fiatEnabled = false;
        await renderInput({ amount: '1000' });

        expect(screen.queryByText('$50.00 per 1k sats')).not.toBeOnTheScreen();
        expect(conversions()).toEqual({ BTC: '1000' });
    });

    it('shows why fiat is unavailable in place of the rate', async () => {
        await renderInput({ amount: '1000', fiatError: 'No rate for USD' });

        expect(screen.getByText('No rate for USD')).toBeOnTheScreen();
        expect(screen.queryByText('$50.00 per 1k sats')).not.toBeOnTheScreen();
        expect(conversions()).toEqual({ BTC: '1000' });
    });

    it('hides the conversions when asked to', async () => {
        await renderInput({ amount: '1000', hideConversion: true });

        expect(hosts('Amount')).toHaveLength(0);
    });

    it('follows a new amount from the parent', async () => {
        const { rerender } = await renderInput({ amount: '1000' });

        await rerender({ amount: '2500' });

        expect(screen.getByText('2,500 sats')).toBeOnTheScreen();
        expect(conversions()).toEqual({ fiat: 2500, BTC: 2500 });
    });

    it('reports the amount in sats when the parent forces sats', async () => {
        unitsStore.units = 'BTC';
        const { onAmountChange, rerender } = await renderInput({
            amount: '0.001'
        });
        onAmountChange.mockClear();

        // as when a fiat conversion fails and the amount falls back to sats
        await rerender({ amount: '100000', forceUnit: 'sats' });

        expect(onAmountChange).toHaveBeenCalledWith('100000', 100000);
        expect(screen.getByText('100,000 sats')).toBeOnTheScreen();
    });
});

describe('AmountInput keypad', () => {
    it('opens the keypad with the shown amount and its options', async () => {
        await renderInput({
            amount: '21',
            forceUnit: 'sats',
            hideUnitChangeButton: true
        });

        await openKeypad('21 sats');

        expect(keypadParams()).toMatchObject({
            initialAmount: '21',
            forceUnit: 'sats',
            hideUnitChangeButton: true
        });
    });

    it.each([
        ['0.00', '0'],
        ['50.20', '50.2'],
        ['50.25', '50.25']
    ])(
        'strips trailing zeros from %p so the keypad starts at %p',
        async (amount, initialAmount) => {
            unitsStore.units = 'fiat';
            await renderInput({ amount });

            await openKeypad(`$${amount}`);

            expect(keypadParams().initialAmount).toBe(initialAmount);
        }
    );

    it('reports the confirmed amount in sats', async () => {
        unitsStore.units = 'BTC';
        const { onAmountChange } = await renderInput({ amount: '0' });
        await openKeypad('₿0');
        onAmountChange.mockClear();

        await act(() => keypadParams().onConfirm('0.0005'));

        expect(onAmountChange).toHaveBeenCalledWith('0.0005', 50000);
        expect(conversions()).toEqual({ fiat: 50000, sats: 50000 });
    });

    it('reports 0 sats when the unit is changed in the keypad', async () => {
        unitsStore.units = 'fiat';
        const { onAmountChange } = await renderInput({ amount: '25' });
        await openKeypad('$25');
        onAmountChange.mockClear();

        await act(() => keypadParams().onUnitsChange());

        expect(onAmountChange).toHaveBeenCalledWith('0', 0);
        expect(conversions()).toEqual({ BTC: 0, sats: 0 });
    });

    it('does not open when locked', async () => {
        await renderInput({ amount: '21', locked: true });

        await openKeypad('21 sats');

        expect(NavigationService.navigate).not.toHaveBeenCalled();
    });

    it('tells the parent before the keypad screen opens', async () => {
        const order: string[] = [];
        (NavigationService.navigate as jest.Mock).mockImplementationOnce(() =>
            order.push('navigate')
        );
        await renderInput({
            amount: '21',
            onNavigateAway: () => order.push('onNavigateAway')
        });

        await openKeypad('21 sats');

        expect(order).toEqual(['onNavigateAway', 'navigate']);
    });

    it('does not tell the parent when locked', async () => {
        const onNavigateAway = jest.fn();
        await renderInput({ amount: '21', locked: true, onNavigateAway });

        await openKeypad('21 sats');

        expect(onNavigateAway).not.toHaveBeenCalled();
    });
});

describe('AmountInput unit button', () => {
    const unitButton = () =>
        hosts('ExchangeBitcoin')[0] || hosts('ExchangeFiat')[0];

    it('shows the icon for the next unit', async () => {
        await renderInput({ amount: '1' });
        expect(hosts('ExchangeBitcoin')).toHaveLength(1);

        unitsStore.units = 'BTC';
        await renderInput({ amount: '1' });
        expect(hosts('ExchangeFiat')).toHaveLength(1);
    });

    it('reads the typed digits in the next unit', async () => {
        const { onAmountChange } = await renderInput({ amount: '1' });
        onAmountChange.mockClear();

        await fireEvent.press(unitButton());

        expect(unitsStore.changeUnits).toHaveBeenCalledTimes(1);
        expect(onAmountChange).toHaveBeenCalledWith('1', 100_000_000);
        expect(conversions()).toEqual({ fiat: 100_000_000, sats: 100_000_000 });
    });

    it.each([
        ['locked', { locked: true }],
        ['hidden', { hideUnitChangeButton: true }]
    ])('is not shown when %s', async (_label, props) => {
        await renderInput({ amount: '1', ...props });

        expect(unitButton()).toBeUndefined();
    });
});

describe('AmountInput units changed outside of the input', () => {
    // A parent that, like PaymentRequest, feeds the reported amount back in
    // and keeps the reported sats to pay with. `keep` is the amount it keeps
    // of a reported one.
    const renderWithParent = async (
        amount: string,
        keep = (reported: string) => reported,
        forceUnit?: string
    ) => {
        const parent = { amount, satAmount: '' as string | number, forceUnit };
        const onAmountChange = jest.fn(
            (newAmount: string, satAmount: string | number) => {
                parent.amount = keep(newAmount);
                parent.satAmount = satAmount;
            }
        );
        const element = () => (
            <AmountInput
                {...({
                    amount: parent.amount,
                    forceUnit: parent.forceUnit,
                    onAmountChange,
                    FiatStore: fiatStore,
                    SettingsStore: settingsStore,
                    UnitsStore: unitsStore
                } as any)}
            />
        );
        const view = await render(element());
        const rerender = () => view.rerender(element());
        // observer() is mocked, so re-render as a store write would, then
        // again with whatever the parent now holds
        const storeChanged = async (change: () => void) => {
            change();
            await rerender();
            await rerender();
        };
        return { parent, onAmountChange, rerender, storeChanged };
    };

    it('clears the amount when the unit is toggled in the keypad and the keypad is left without confirming', async () => {
        unitsStore.units = 'fiat';
        const { parent, storeChanged } = await renderWithParent('25');
        expect(parent.satAmount).toBe('50000');
        await openKeypad('$25');

        // UnitToggle calls onToggle before it changes the unit
        await storeChanged(() => {
            keypadParams().onUnitsChange();
            unitsStore.units = 'sats';
        });

        expect(parent).toEqual({ amount: '0', satAmount: 0 });
        expect(screen.getByText('0 sats')).toBeOnTheScreen();
        expect(conversions()).toEqual({ fiat: 0, BTC: 0 });
    });

    it('clears the amount when the fiat currency is picked in the keypad and the keypad is left without confirming', async () => {
        unitsStore.units = 'fiat';
        fiatStore.fiatRates = [
            { code: 'USD', rate: 50_000 },
            { code: 'EUR', rate: 40_000 }
        ];
        const { parent, storeChanged } = await renderWithParent('25');
        await openKeypad('$25');

        // the selection is stored before the modal closes and the keypad
        // reports it
        await storeChanged(() => (settingsStore.settings.fiat = 'EUR'));
        await storeChanged(() => keypadParams().onUnitsChange());

        expect(parent).toEqual({ amount: '0', satAmount: 0 });
        expect(screen.getByText('$0')).toBeOnTheScreen();
        expect(conversions()).toEqual({ BTC: 0, sats: 0 });
    });

    it('converts a fiat amount when a toggleable Amount changes the unit to sats', async () => {
        unitsStore.units = 'fiat';
        const { parent, storeChanged } = await renderWithParent('25');
        expect(parent.satAmount).toBe('50000');

        await storeChanged(() => (unitsStore.units = 'sats'));

        expect(parent).toEqual({ amount: '50000', satAmount: 50000 });
        expect(screen.getByText('50,000 sats')).toBeOnTheScreen();
    });

    it('converts the amount when a toggleable Amount changes the unit', async () => {
        const { parent, storeChanged } = await renderWithParent('150000');

        await storeChanged(() => (unitsStore.units = 'BTC'));

        expect(parent).toEqual({ amount: '0.0015', satAmount: 150000 });
        expect(screen.getByText('₿0.00 15')).toBeOnTheScreen();
    });

    it('converts the amount when the fiat currency changes', async () => {
        unitsStore.units = 'fiat';
        fiatStore.fiatRates = [
            { code: 'USD', rate: 50_000 },
            { code: 'EUR', rate: 40_000 }
        ];
        const { parent, storeChanged } = await renderWithParent('25');

        await storeChanged(() => (settingsStore.settings.fiat = 'EUR'));

        expect(parent).toEqual({ amount: '20.00', satAmount: 50000 });
    });

    it('keeps the entered sats when a pass through fiat rounds them to cents', async () => {
        fiatStore.fiatRates = [{ code: 'USD', rate: 47_551.86 }];
        const { parent, storeChanged } = await renderWithParent('100000');

        await storeChanged(() => (unitsStore.units = 'BTC'));
        await storeChanged(() => (unitsStore.units = 'fiat'));
        expect(parent.amount).toBe('47.55');
        await storeChanged(() => (unitsStore.units = 'sats'));

        expect(parent).toEqual({ amount: '100000', satAmount: 100000 });
        expect(screen.getByText('100,000 sats')).toBeOnTheScreen();
    });

    it('converts a new amount from the parent on the next outside unit change', async () => {
        const { parent, storeChanged } = await renderWithParent('100000');

        await storeChanged(() => (parent.amount = '2000'));
        await storeChanged(() => (unitsStore.units = 'BTC'));

        expect(parent).toEqual({ amount: '0.00002', satAmount: 2000 });
    });

    it('takes the converted digits as a new amount when the parent sets them again later', async () => {
        fiatStore.fiatRates = [{ code: 'USD', rate: 47_551.86 }];
        const { parent, storeChanged } = await renderWithParent('100000');
        await storeChanged(() => (unitsStore.units = 'fiat'));
        expect(parent.amount).toBe('47.55');

        await storeChanged(() => (parent.amount = '20'));
        await storeChanged(() => (parent.amount = '47.55'));
        await storeChanged(() => (unitsStore.units = 'sats'));

        expect(parent).toEqual({ amount: '99996', satAmount: 99996 });
    });

    it('keeps the digits and reports their sats when there is no fiat rate', async () => {
        const { parent, storeChanged } = await renderWithParent('1000');

        await storeChanged(() => {
            fiatStore.fiatRates = [];
            unitsStore.units = 'fiat';
        });

        expect(parent).toEqual({ amount: '1000', satAmount: 0 });
    });

    it('converts from the last known sats when the unit changes back after a missing fiat rate', async () => {
        const { parent, storeChanged } = await renderWithParent('1000');

        await storeChanged(() => {
            fiatStore.fiatRates = [];
            unitsStore.units = 'fiat';
        });
        await storeChanged(() => (unitsStore.units = 'sats'));

        expect(parent).toEqual({ amount: '1000', satAmount: 1000 });
        expect(screen.getByText('1,000 sats')).toBeOnTheScreen();
    });

    it('does not bring back old sats after the digits are edited without a fiat rate', async () => {
        const { parent, storeChanged } = await renderWithParent('1000');
        await storeChanged(() => {
            fiatStore.fiatRates = [];
            unitsStore.units = 'fiat';
        });

        // the user types a new fiat amount that cannot be converted
        await openKeypad('$1000');
        await act(() => keypadParams().onConfirm('5'));
        await storeChanged(() => undefined);
        expect(parent).toEqual({ amount: '5', satAmount: 0 });

        await storeChanged(() => (unitsStore.units = 'sats'));

        expect(parent).toEqual({ amount: '0', satAmount: 0 });
    });

    it('takes the converted digits as a new amount after the parent kept another one', async () => {
        // a parent that caps the amount at 0.0005 BTC
        const { parent, storeChanged } = await renderWithParent(
            '100000',
            (reported) => (reported === '0.001' ? '0.0005' : reported)
        );
        await storeChanged(() => (unitsStore.units = 'BTC'));
        expect(parent.amount).toBe('0.0005');

        await storeChanged(() => (parent.amount = '0.001'));
        await storeChanged(() => (unitsStore.units = 'sats'));

        expect(parent).toEqual({ amount: '100000', satAmount: 100000 });
    });

    it('takes the digits of an ignored report as a new amount after a conversion with no fiat rate', async () => {
        let ignoring = true;
        const { parent, storeChanged } = await renderWithParent(
            '100000',
            (reported) => (ignoring ? '100000' : reported)
        );
        await storeChanged(() => (unitsStore.units = 'BTC'));
        await storeChanged(() => {
            fiatStore.fiatRates = undefined;
            unitsStore.units = 'fiat';
        });
        ignoring = false;

        // the digits the parent ignored in BTC, now fiat with no rate
        await storeChanged(() => (parent.amount = '0.001'));
        await storeChanged(() => (unitsStore.units = 'sats'));

        expect(parent).toEqual({ amount: '0', satAmount: 0 });
    });

    it('takes the digits of an ignored report as a new amount after a conversion to the same digits', async () => {
        let ignoring = true;
        const { parent, storeChanged } = await renderWithParent(
            '50000',
            (reported) => (ignoring ? '50000' : reported)
        );
        await storeChanged(() => (unitsStore.units = 'fiat'));
        await storeChanged(() => (unitsStore.units = 'sats'));
        ignoring = false;

        // the digits the parent ignored in fiat, now sats
        await storeChanged(() => (parent.amount = '25.00'));
        await storeChanged(() => (unitsStore.units = 'BTC'));

        expect(Number(parent.satAmount)).toBe(25);
    });

    it('takes the reported digits as a new amount when the forced unit changes with them', async () => {
        unitsStore.units = 'BTC';
        fiatStore.fiatRates = [
            { code: 'USD', rate: 50_000 },
            { code: 'EUR', rate: 40_000 }
        ];
        let release = () => {};
        const { parent, storeChanged } = await renderWithParent(
            '50.00',
            (reported) => {
                if (reported === '40.00') release();
                return reported;
            },
            'fiat'
        );
        // the parent stops forcing fiat as it takes the report, so its
        // digits are BTC
        release = () => (parent.forceUnit = undefined);
        await storeChanged(() => (settingsStore.settings.fiat = 'EUR'));
        expect(parent.amount).toBe('40.00');

        await storeChanged(() => (unitsStore.units = 'sats'));

        expect(parent.amount).toBe('4000000000');
        expect(parent.satAmount).toBe(4_000_000_000);
    });

    it('takes the reported digits as a new amount when the fiat currency changes with them', async () => {
        unitsStore.units = 'fiat';
        fiatStore.fiatRates = [
            { code: 'USD', rate: 50_000 },
            { code: 'EUR', rate: 40_000 },
            { code: 'GBP', rate: 80_000 }
        ];
        const { parent, rerender, storeChanged } = await renderWithParent(
            '50.00'
        );
        settingsStore.settings.fiat = 'EUR';
        await rerender();
        expect(parent.amount).toBe('40.00');
        // the currency changes again as the report comes back
        settingsStore.settings.fiat = 'GBP';
        await rerender();

        await storeChanged(() => (unitsStore.units = 'sats'));

        // 40.00 GBP
        expect(parent).toEqual({ amount: '50000', satAmount: 50000 });
    });

    it('keeps the entered sats when the parent forces the unit already shown', async () => {
        fiatStore.fiatRates = [
            { code: 'USD', rate: 47_551.86 },
            { code: 'EUR', rate: 1_000_000 }
        ];
        let force = () => {};
        const { parent, storeChanged } = await renderWithParent(
            '100000',
            (reported) => {
                if (reported === '47.55') force();
                return reported;
            }
        );
        force = () => (parent.forceUnit = 'fiat');
        await storeChanged(() => (unitsStore.units = 'fiat'));
        expect(parent.amount).toBe('47.55');

        await storeChanged(() => (settingsStore.settings.fiat = 'EUR'));

        // from 100,000 sats, not from the 99,996 sats of 47.55 USD
        expect(parent.amount).toBe('1000.00');
        expect(parent.satAmount).toBe(100000);
    });

    it('does not report the amount when a rate with no currency code loads and no fiat is selected', async () => {
        unitsStore.units = 'fiat';
        settingsStore.settings = { fiatEnabled: true };
        fiatStore.fiatRates = undefined;
        const { onAmountChange, storeChanged } = await renderWithParent('50');
        onAmountChange.mockClear();

        await storeChanged(() => (fiatStore.fiatRates = [{ rate: 50_000 }]));

        expect(onAmountChange).not.toHaveBeenCalled();
    });

    it('reports the sats of fiat digits typed with no rate once the rate loads', async () => {
        unitsStore.units = 'fiat';
        fiatStore.fiatRates = undefined;
        const { parent, onAmountChange, storeChanged } = await renderWithParent(
            '50'
        );
        expect(parent.satAmount).toBe('0');

        await storeChanged(
            () => (fiatStore.fiatRates = [{ code: 'USD', rate: 50_000 }])
        );
        expect(parent).toEqual({ amount: '50', satAmount: 100000 });

        onAmountChange.mockClear();
        await storeChanged(() => undefined);
        expect(onAmountChange).not.toHaveBeenCalled();

        // and an outside unit change converts them, not 0 sats
        await storeChanged(() => (unitsStore.units = 'sats'));
        expect(parent).toEqual({ amount: '100000', satAmount: 100000 });
        expect(screen.getByText('100,000 sats')).toBeOnTheScreen();
    });

    it('converts the kept sats once the missing fiat rate loads', async () => {
        fiatStore.fiatRates = undefined;
        const { parent, onAmountChange, storeChanged } = await renderWithParent(
            '50000'
        );
        await storeChanged(() => (unitsStore.units = 'fiat'));
        expect(parent).toEqual({ amount: '50000', satAmount: 0 });

        onAmountChange.mockClear();
        await storeChanged(() => undefined);
        expect(onAmountChange).not.toHaveBeenCalled();

        await storeChanged(
            () => (fiatStore.fiatRates = [{ code: 'USD', rate: 50_000 }])
        );
        expect(parent).toEqual({ amount: '25.00', satAmount: 50000 });
        expect(screen.getByText('$25.00')).toBeOnTheScreen();
    });

    it('takes digits set before the missing fiat rate loads as the amount', async () => {
        fiatStore.fiatRates = undefined;
        const { parent, storeChanged } = await renderWithParent('50000');
        await storeChanged(() => (unitsStore.units = 'fiat'));

        await storeChanged(() => (parent.amount = '7'));
        await storeChanged(
            () => (fiatStore.fiatRates = [{ code: 'USD', rate: 50_000 }])
        );

        expect(parent).toEqual({ amount: '7', satAmount: 14000 });
    });

    it('takes digits confirmed in the keypad as the amount when the fiat rate loads, even the kept ones', async () => {
        fiatStore.fiatRates = undefined;
        const { parent, storeChanged } = await renderWithParent('50000');
        await storeChanged(() => (unitsStore.units = 'fiat'));

        await openKeypad('$50000');
        await act(() => keypadParams().onConfirm('50000'));
        await storeChanged(
            () => (fiatStore.fiatRates = [{ code: 'USD', rate: 50_000 }])
        );

        expect(parent).toEqual({ amount: '50000', satAmount: 100_000_000 });
    });

    it.each([
        ['sats digits', 'sats', '1000'],
        ['an empty fiat amount', 'fiat', '']
    ])(
        'does not report %s again when a fiat rate loads',
        async (_name, units, amount) => {
            unitsStore.units = units;
            fiatStore.fiatRates = undefined;
            const { onAmountChange, storeChanged } = await renderWithParent(
                amount
            );
            onAmountChange.mockClear();

            await storeChanged(
                () => (fiatStore.fiatRates = [{ code: 'USD', rate: 50_000 }])
            );

            expect(onAmountChange).not.toHaveBeenCalled();
        }
    );

    it('does nothing on a re-render in fiat with the rate already loaded', async () => {
        unitsStore.units = 'fiat';
        const { onAmountChange, storeChanged } = await renderWithParent('25');
        onAmountChange.mockClear();

        await storeChanged(() => undefined);

        expect(onAmountChange).not.toHaveBeenCalled();
    });

    it('does nothing on a re-render without a unit change', async () => {
        const { onAmountChange, storeChanged } = await renderWithParent('1000');
        onAmountChange.mockClear();

        await storeChanged(() => undefined);

        expect(onAmountChange).not.toHaveBeenCalled();
    });

    it('ignores the store unit when a unit is forced', async () => {
        const onAmountChange = jest.fn();
        const view = await render(
            <AmountInput
                {...({
                    amount: '1000',
                    forceUnit: 'sats',
                    onAmountChange,
                    FiatStore: fiatStore,
                    SettingsStore: settingsStore,
                    UnitsStore: unitsStore
                } as any)}
            />
        );
        onAmountChange.mockClear();
        unitsStore.units = 'BTC';
        await view.rerender(
            <AmountInput
                {...({
                    amount: '1000',
                    forceUnit: 'sats',
                    onAmountChange,
                    FiatStore: fiatStore,
                    SettingsStore: settingsStore,
                    UnitsStore: unitsStore
                } as any)}
            />
        );

        expect(onAmountChange).not.toHaveBeenCalled();
        expect(screen.getByText('1,000 sats')).toBeOnTheScreen();
    });
});
