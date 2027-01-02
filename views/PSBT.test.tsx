import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import * as bitcoin from 'bitcoinjs-lib';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({
    ButtonGroup: ({ buttons, onPress }: any) => {
        const { Pressable, View } = require('react-native');
        return (
            <View>
                {buttons.map((b: any, i: number) => (
                    <Pressable key={i} role="button" onPress={() => onPress(i)}>
                        {b.element()}
                    </Pressable>
                ))}
            </View>
        );
    }
}));
jest.mock('../components/Amount', () => {
    const { Text } = require('react-native');
    return ({ sats }: any) => <Text>{`${sats} sats`}</Text>;
});
jest.mock('../components/AnimatedQRDisplay', () => () => null);
jest.mock('../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress }: any) => (
        <Pressable role="button" onPress={onPress}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../components/Header', () => () => null);
jest.mock('../components/KeyValue', () => {
    const { Text, View } = require('react-native');
    return ({ keyValue, value }: any) => (
        <View>
            <Text>{keyValue}</Text>
            {typeof value === 'string' || typeof value === 'number' ? (
                <Text>{String(value)}</Text>
            ) : (
                value || null
            )}
        </View>
    );
});
jest.mock('../components/LoadingIndicator', () => () => null);
jest.mock('../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../components/SuccessErrorMessage', () => ({
    WarningMessage: ({ message }: any) => {
        const { Text } = require('react-native');
        return <Text>{message}</Text>;
    }
}));
jest.mock('../stores/ChannelsStore', () => ({}));
jest.mock('../stores/NodeInfoStore', () => ({}));
jest.mock('../stores/TransactionsStore', () => ({}));
jest.mock('../utils/Base64Utils', () => ({
    __esModule: true,
    default: {
        base64ToHex: (value: string) => value,
        bytesToHex: (value: Uint8Array) => Buffer.from(value).toString('hex')
    }
}));
jest.mock('../utils/buttonGroupStyles', () => ({
    getButtonGroupStyles: () => ({})
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/PrivacyUtils', () => ({
    __esModule: true,
    default: { sensitiveValue: ({ input }: { input: string }) => input }
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../utils/UrlUtils', () => ({
    __esModule: true,
    default: {
        goToBlockExplorerTXID: jest.fn(),
        goToBlockExplorerAddress: jest.fn()
    }
}));

import PSBT from './PSBT';

// valid secp256k1 point (2G)
const pubkey = Buffer.from(
    '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
    'hex'
);

const prevTxid =
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

const buildPsbt = ({
    includeWitnessUtxo,
    includeOpReturn
}: {
    includeWitnessUtxo: boolean;
    includeOpReturn?: boolean;
}) => {
    const network = bitcoin.networks.regtest;
    const p2wpkh = bitcoin.payments.p2wpkh({ pubkey, network });
    const psbt = new bitcoin.Psbt({ network });
    psbt.addInput({
        hash: prevTxid,
        index: 0,
        ...(includeWitnessUtxo
            ? { witnessUtxo: { script: p2wpkh.output!, value: 100000 } }
            : {})
    });
    psbt.addOutput({ address: p2wpkh.address!, value: 90000 });
    let opReturnHex: string | undefined;
    if (includeOpReturn) {
        const opReturn = bitcoin.payments.embed({
            data: [Buffer.from('zeus-psbt')]
        });
        psbt.addOutput({ script: opReturn.output!, value: 0 });
        opReturnHex = opReturn.output!.toString('hex');
    }
    return {
        psbtBase64: psbt.toBase64(),
        address: p2wpkh.address!,
        opReturnHex
    };
};

describe('PSBT output summary and info tab', () => {
    it('renders outputs, OP_RETURN script, fee, and external warning without stray No data', async () => {
        const { psbtBase64, address, opReturnHex } = buildPsbt({
            includeWitnessUtxo: true,
            includeOpReturn: true
        });

        await render(
            <PSBT
                navigation={{ navigate: jest.fn(), popTo: jest.fn() } as any}
                ChannelsStore={{ pendingChanIdsFor: jest.fn(() => []) } as any}
                NodeInfoStore={{ testnet: false, regtest: true } as any}
                TransactionsStore={{ loading: false } as any}
                route={{ params: { psbt: psbtBase64 } } as any}
            />
        );

        // QR tab summary
        expect(screen.getByText('views.TxHex.channelWarning')).toBeTruthy();
        expect(screen.getByText(address)).toBeTruthy();
        expect(screen.getByText('90000 sats')).toBeTruthy();
        expect(screen.getByText(opReturnHex!)).toBeTruthy();
        expect(screen.getByText('10000 sats')).toBeTruthy();

        // Switch to PSBT Info tab
        await fireEvent.press(
            screen.getByRole('button', { name: 'views.PSBT.psbtInfo' })
        );

        expect(screen.getByText(`${prevTxid}:0`)).toBeTruthy();
        expect(screen.getByText('100000 sats')).toBeTruthy();
        expect(screen.getByText(address)).toBeTruthy();
        expect(screen.getByText('views.PSBT.script')).toBeTruthy();
        expect(screen.getByText(opReturnHex!)).toBeTruthy();
        expect(screen.getByText('10000 sats')).toBeTruthy();
        expect(screen.queryByText('views.PSBT.noData')).toBeNull();
    });

    it('shows unknown fee when input UTXO data is stripped and channel warning when pending', async () => {
        const { psbtBase64 } = buildPsbt({ includeWitnessUtxo: false });

        await render(
            <PSBT
                navigation={{ navigate: jest.fn(), popTo: jest.fn() } as any}
                ChannelsStore={
                    { pendingChanIdsFor: jest.fn(() => ['chan-1']) } as any
                }
                NodeInfoStore={{ testnet: false, regtest: true } as any}
                TransactionsStore={{ loading: false } as any}
                route={{ params: { psbt: psbtBase64 } } as any}
            />
        );

        expect(screen.getByText('views.PSBT.channelWarning')).toBeTruthy();
        expect(screen.queryByText('views.TxHex.channelWarning')).toBeNull();
        expect(screen.getByText('views.PSBT.feeUnknown')).toBeTruthy();
    });
});
