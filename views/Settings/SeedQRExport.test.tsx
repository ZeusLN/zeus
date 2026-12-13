jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => {
    const { View } = require('react-native');
    const Tab: any = ({ children }: any) => <View>{children}</View>;
    Tab.Item = () => null;
    return { Tab };
});
// The derivation itself is not under test: each key names its BIP32 version
jest.mock('bip32', () => () => ({
    fromSeed: (_seed: Buffer, network: any) => ({
        toBase58: () =>
            network.bip32.private === 0x049d7878 ? 'yprv-key' : 'zprv-key'
    })
}));
jest.mock('../../zeus_modules/noble_ecc', () => ({}));
jest.mock('../../utils/AezeedUtils', () => ({
    decodeAezeedEntropy: jest.fn(async () => Buffer.alloc(16, 1))
}));
jest.mock('../../storage', () => ({
    __esModule: true,
    default: { removeItem: jest.fn(async () => true) }
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/CollapsedQR', () => 'CollapsedQR');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage',
    WarningMessage: 'WarningMessage'
}));

import * as React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import SeedQRExport from './SeedQRExport';

const qrCodes = () =>
    screen.container.queryAll((n: any) => n.type === 'CollapsedQR');

describe('SeedQRExport', () => {
    // A copy of a root extended private key must not stay on the clipboard
    it('marks both extended private keys sensitive for the copy button', async () => {
        const view: any = React.createRef();
        await render(
            <SeedQRExport
                {...({
                    ref: view,
                    navigation: { popTo: jest.fn() },
                    route: { params: { seedPhrase: ['abandon'] } },
                    SettingsStore: { getSettings: jest.fn(async () => ({})) },
                    NodeInfoStore: { nodeInfo: { isTestNet: false } }
                } as any)}
            />
        );

        expect(qrCodes()).toHaveLength(1);
        expect(qrCodes()[0].props).toMatchObject({
            value: 'yprv-key',
            sensitive: true
        });

        await act(async () => view.current.setState({ tab: 1 }));

        expect(qrCodes()).toHaveLength(1);
        expect(qrCodes()[0].props).toMatchObject({
            value: 'zprv-key',
            sensitive: true
        });
    });
});
