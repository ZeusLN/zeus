import React from 'react';
import { act, render, screen } from '@testing-library/react-native';

jest.mock('../components/QRCodeScanner', () => 'QRCodeScanner');
jest.mock('../utils/LocaleUtils');

import NodeQRScanner from './NodeQRScanner';

const PUBKEY =
    '03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f';
const URI = `${PUBKEY}@tower.example.com:9911`;

const scan = async (params: any, data: string) => {
    const navigation = { popTo: jest.fn(), goBack: jest.fn() };
    await render(
        <NodeQRScanner
            navigation={navigation as any}
            route={{ params } as any}
        />
    );
    const scanner = screen.container.queryAll(
        (node: any) => node.type === 'QRCodeScanner'
    )[0];
    await act(async () => scanner.props.handleQRScanned(data));
    return navigation;
};

describe('NodeQRScanner', () => {
    it('returns the raw scan to Add Watchtower in watchtower mode', async () => {
        const navigation = await scan({ mode: 'watchtower' }, URI);

        expect(navigation.popTo).toHaveBeenCalledWith('AddWatchtower', {
            scannedUri: URI
        });
        expect(navigation.popTo).not.toHaveBeenCalledWith(
            'OpenChannel',
            expect.anything()
        );
    });

    it('still opens a channel by default', async () => {
        const navigation = await scan(undefined, URI);

        expect(navigation.popTo).toHaveBeenCalledWith('OpenChannel', {
            node_pubkey_string: PUBKEY,
            host: 'tower.example.com:9911'
        });
    });
});
