import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import CoinControl from './CoinControl';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../utils/BackendUtils', () => ({
    supportsAccounts: () => false
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => key
}));
jest.mock('../../storage', () => ({}));
jest.mock('../../components/AccountFilter', () => 'AccountFilter');
jest.mock('../../components/Amount', () => 'Amount');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => require('react-native').View);
jest.mock('@rneui/themed', () => {
    const { Pressable, Text, View } = require('react-native');
    return {
        ListItem: Object.assign((props: any) => <Pressable {...props} />, {
            Content: View,
            Subtitle: Text
        })
    };
});

const renderView = async (exposures: string[], loadingSpendHistory = false) => {
    const utxos = exposures.map((exposure, i) => ({
        getOutpoint: `tx:${i}`,
        address: `address-${i}`,
        exposure
    }));
    const props = {
        navigation: { addListener: jest.fn(), navigate: jest.fn() },
        route: { params: {} },
        UTXOsStore: {
            loading: false,
            loadingSpendHistory,
            utxos,
            loadCoins: jest.fn(),
            getKeyExposure: (utxo: any) => utxo.exposure
        }
    };
    await render(<CoinControl {...(props as any)} />);
    return props;
};

const NOTICE = 'views.UTXOs.CoinControl.exposureUnavailable';

it('loads the spend history, tags each coin and opens the one pressed', async () => {
    const { UTXOsStore, navigation } = await renderView([
        'visible',
        'spent',
        'none'
    ]);
    expect(UTXOsStore.loadCoins).toHaveBeenCalledTimes(1);
    const exposed = screen.getAllByText('views.UTXOs.keyExposure.exposed');
    expect(exposed).toHaveLength(2);
    expect(screen.getAllByText('views.UTXOs.keyExposure.none')).toHaveLength(1);
    expect(screen.queryByText(NOTICE)).toBeNull();
    await fireEvent.press(exposed[1]);
    expect(navigation.navigate).toHaveBeenCalledWith('Utxo', {
        utxo: UTXOsStore.utxos[1]
    });
});

it('refreshes the coins and their history together', async () => {
    const { UTXOsStore } = await renderView(['none']);
    UTXOsStore.loadCoins.mockClear();
    await act(() =>
        screen.container.queryAll((n) => n.props.onRefresh)[0].props.onRefresh()
    );
    expect(UTXOsStore.loadCoins).toHaveBeenCalledWith('default');
});

it('says once that some coins could not be checked', async () => {
    await renderView(['visible', 'unknown', 'unknown']);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(screen.queryByText('views.UTXOs.keyExposure.unknown')).toBeNull();
});

it('does not say so while the history still loads', async () => {
    await renderView(['unknown'], true);
    expect(screen.queryByText(NOTICE)).toBeNull();
});
