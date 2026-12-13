jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../../utils/FontUtils', () => ({ font: () => 'Font' }));
jest.mock('../../../assets/images/SVG/Alert.svg', () => 'AlertIcon');
jest.mock('../../../components/Button', () => 'Button');
jest.mock('../../../components/CollapsedQR', () => 'CollapsedQR');
jest.mock('../../../components/Header', () => 'Header');
jest.mock('../../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../../components/ModalBox', () => 'ModalBox');
jest.mock('../../../components/SuccessAnimation', () => 'SuccessAnimation');
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});

import * as React from 'react';
import { render, screen } from '@testing-library/react-native';
import NWCConnectionQR from './NWCConnectionQR';

const NOSTR_URL =
    'nostr+walletconnect://abcd?relay=wss%3A%2F%2Frelay.example&secret=0123';

describe('NWCConnectionQR', () => {
    // The connection URI carries the secret a client signs requests with
    it('marks the connection URI sensitive for the copy button', async () => {
        await render(
            <NWCConnectionQR
                {...({
                    navigation: { goBack: jest.fn(), navigate: jest.fn() },
                    // opened from a saved connection: the URL is loaded
                    route: { params: { connectionId: 'c1' } },
                    NostrWalletConnectStore: {
                        getConnectionUrl: jest.fn(async () => NOSTR_URL),
                        waitingForConnection: false,
                        connectionJustSucceeded: false,
                        cancelWaitingForConnection: jest.fn()
                    }
                } as any)}
            />
        );

        const qrCodes = screen.container.queryAll(
            (n: any) => n.type === 'CollapsedQR'
        );
        expect(qrCodes).toHaveLength(1);
        expect(qrCodes[0].props).toMatchObject({
            value: NOSTR_URL,
            sensitive: true
        });
    });
});
