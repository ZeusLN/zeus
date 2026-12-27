jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        supportsOnchainReceiving: jest.fn(),
        supportsCashuWallet: jest.fn()
    }
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`,
    isLightTheme: () => false
}));
jest.mock('../assets/images/SVG/Caret Right.svg', () => 'CaretRight');
jest.mock('./SVG/EcashSvg', () => 'EcashSvg');
jest.mock('./SVG/LightningSvg', () => 'LightningSvg');
jest.mock('./SVG/MatiSvg', () => 'MatiSvg');
jest.mock('./SVG/OnChainSvg', () => 'OnChainSvg');

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import BalanceLayerPill, { getActiveBalanceLayers } from './BalanceLayerPill';
import BackendUtils from '../utils/BackendUtils';

beforeEach(() => {
    jest.clearAllMocks();
    (BackendUtils.supportsOnchainReceiving as jest.Mock).mockReturnValue(true);
    (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(true);
});

describe('getActiveBalanceLayers', () => {
    it('returns only layers with non-zero balances', () => {
        expect(
            getActiveBalanceLayers({
                lightningBalance: 50_000,
                settledBlockchainBalance: 0,
                ecashBalance: 1_200,
                enableCashu: true
            })
        ).toEqual(['lightning', 'ecash']);
    });

    it('includes on-chain and watch-only when external accounts hold funds', () => {
        expect(
            getActiveBalanceLayers({
                lightningBalance: 0,
                settledBlockchainBalance: 0,
                ecashBalance: 0,
                enableCashu: false,
                accounts: [
                    { balance: 10_000, watch_only: false },
                    { balance: 20_000, watch_only: true },
                    { balance: 5_000, watch_only: true, hidden: true }
                ]
            })
        ).toEqual(['onchain', 'watchOnly']);
    });

    it('omits ecash when Cashu is disabled', () => {
        expect(
            getActiveBalanceLayers({
                lightningBalance: 100,
                settledBlockchainBalance: 200,
                ecashBalance: 500,
                enableCashu: false
            })
        ).toEqual(['lightning', 'onchain']);
    });
});

describe('BalanceLayerPill', () => {
    it('shows icons for funded layers and navigates to Accounts on press', async () => {
        const navigation = { navigate: jest.fn() };
        await render(
            <BalanceLayerPill
                {...({
                    navigation,
                    BalanceStore: {
                        lightningBalance: 10_000,
                        settledBlockchainBalance: 50_000
                    },
                    CashuStore: { totalBalanceSats: 2_000 },
                    SettingsStore: {
                        settings: { ecash: { enableCashu: true } }
                    },
                    UTXOsStore: { accounts: [] }
                } as any)}
            />
        );

        expect(
            screen.container.queryAll((n) => n.type === 'LightningSvg')
        ).toHaveLength(1);
        expect(
            screen.container.queryAll((n) => n.type === 'OnChainSvg')
        ).toHaveLength(1);
        expect(
            screen.container.queryAll((n) => n.type === 'EcashSvg')
        ).toHaveLength(1);

        await fireEvent.press(screen.getByTestId('balance-layer-pill'));
        expect(navigation.navigate).toHaveBeenCalledWith('Accounts');
    });

    it('renders a muted Accounts pill with no layer icons when all balances are 0', async () => {
        const navigation = { navigate: jest.fn() };
        await render(
            <BalanceLayerPill
                {...({
                    navigation,
                    BalanceStore: {
                        lightningBalance: 0,
                        settledBlockchainBalance: 0
                    },
                    CashuStore: { totalBalanceSats: 0 },
                    SettingsStore: {
                        settings: { ecash: { enableCashu: true } }
                    },
                    UTXOsStore: { accounts: [] }
                } as any)}
            />
        );

        expect(
            screen.container.queryAll((n) => n.type === 'LightningSvg')
        ).toHaveLength(0);
        expect(
            screen.container.queryAll((n) => n.type === 'OnChainSvg')
        ).toHaveLength(0);
        expect(screen.getByText('views.Accounts.title')).toBeOnTheScreen();

        await fireEvent.press(screen.getByTestId('balance-layer-pill'));
        expect(navigation.navigate).toHaveBeenCalledWith('Accounts');
    });
});
