// mobx-react is not mocked here, so the test sees what render() tracks. Its
// entry point requires react-dom, which is not installed
jest.mock(
    'react-dom',
    () => ({
        unstable_batchedUpdates: (fn: any) => fn(),
        findDOMNode: () => null
    }),
    { virtual: true }
);
// observable, so a test can load the fiat rates after rendering; the
// component reads the same objects through its props
jest.mock('../stores/Stores', () => {
    const { observable } = require('mobx');
    return {
        settingsStore: observable({
            settings: { fiat: 'USD', fiatEnabled: true }
        }),
        fiatStore: observable({
            fiatRates: undefined,
            getSymbol: () => ({ symbol: '$', decimalPlaces: 2 }),
            formatAmountForDisplay: (amount: string) => `$${amount}`
        }),
        unitsStore: observable({
            units: 'fiat',
            getNextUnit: () => 'sats'
        })
    };
});
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../NavigationService', () => ({ navigate: jest.fn() }));
jest.mock('./Amount', () => 'Amount');
jest.mock('../assets/images/SVG/ExchangeBitcoin.svg', () => 'ExchangeBitcoin');
jest.mock('../assets/images/SVG/ExchangeFiat.svg', () => 'ExchangeFiat');

import * as React from 'react';
import { act, render } from '@testing-library/react-native';
import { runInAction } from 'mobx';

import AmountInput from './AmountInput';
import * as Stores from '../stores/Stores';

const { fiatStore, settingsStore, unitsStore } = Stores as any;

describe('AmountInput with no conversion rows', () => {
    it('reports the sats of fiat digits when the fiat rate loads', async () => {
        const onAmountChange = jest.fn();
        await render(
            <AmountInput
                {...({
                    amount: '50',
                    hideConversion: true,
                    onAmountChange,
                    FiatStore: fiatStore,
                    SettingsStore: settingsStore,
                    UnitsStore: unitsStore
                } as any)}
            />
        );
        expect(onAmountChange).toHaveBeenLastCalledWith('50', '0');

        await act(async () => {
            runInAction(() => {
                fiatStore.fiatRates = [{ code: 'USD', rate: 50_000 }];
            });
        });

        expect(onAmountChange).toHaveBeenLastCalledWith('50', 100000);
    });
});
