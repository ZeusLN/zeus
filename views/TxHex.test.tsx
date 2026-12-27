import React from 'react';
import { Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import * as bitcoin from 'bitcoinjs-lib';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({
    ButtonGroup: ({ buttons, onPress }: any) => {
        const {
            Pressable: MockPressable,
            View: MockView
        } = require('react-native');
        return (
            <MockView>
                {buttons.map((b: any, i: number) => (
                    <MockPressable
                        key={i}
                        role="button"
                        onPress={() => onPress(i)}
                    >
                        {b.element()}
                    </MockPressable>
                ))}
            </MockView>
        );
    }
}));
jest.mock('../components/Amount', () => {
    const { Text: MockText } = require('react-native');
    return ({ sats }: any) => <MockText>{`${sats} sats`}</MockText>;
});
jest.mock('../components/AnimatedQRDisplay', () => () => null);
jest.mock('../components/Button', () => {
    const {
        Pressable: MockPressable,
        Text: MockText
    } = require('react-native');
    return ({ title, onPress }: any) => (
        <MockPressable role="button" onPress={onPress}>
            <MockText>{title}</MockText>
        </MockPressable>
    );
});
jest.mock('../components/Header', () => () => null);
jest.mock('../components/KeyValue', () => {
    const { Text: MockText, View: MockView } = require('react-native');
    return ({ keyValue, value }: any) => (
        <MockView>
            <MockText>{keyValue}</MockText>
            {typeof value === 'string' || typeof value === 'number' ? (
                <MockText>{String(value)}</MockText>
            ) : (
                value || null
            )}
        </MockView>
    );
});
jest.mock('../components/LoadingIndicator', () => () => null);
jest.mock('../components/Screen', () => {
    const { View: MockView } = require('react-native');
    return ({ children }: any) => <MockView>{children}</MockView>;
});
jest.mock('../components/SuccessErrorMessage', () => ({
    WarningMessage: ({ message }: any) => {
        const { Text: MockText } = require('react-native');
        return <MockText>{message}</MockText>;
    }
}));
jest.mock('../stores/ChannelsStore', () => ({}));
jest.mock('../stores/NodeInfoStore', () => ({}));
jest.mock('../stores/SettingsStore', () => ({}));
jest.mock('../stores/TransactionsStore', () => ({}));
jest.mock('../utils/Base64Utils', () => ({
    __esModule: true,
    default: { base64ToHex: (value: string) => value }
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

import TxHex from './TxHex';

// valid secp256k1 point (2G)
const pubkey = Buffer.from(
    '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
    'hex'
);

const findRawTextOutsideTextElement = (
    node: any,
    insideText = false
): string[] => {
    if (node === null || node === undefined || typeof node === 'boolean') {
        return [];
    }
    if (typeof node === 'string' || typeof node === 'number') {
        return insideText ? [] : [String(node)];
    }
    const isText = node.type === 'Text' || node.type === Text;
    const children = node.children || [];
    return children.flatMap((child: any) =>
        findRawTextOutsideTextElement(child, insideText || isText)
    );
};

describe('TxHex Transaction Info', () => {
    it('derives regtest addresses and renders 0-sat OP_RETURN outputs without bare text nodes', async () => {
        const network = bitcoin.networks.regtest;
        const p2wpkh = bitcoin.payments.p2wpkh({ pubkey, network });
        const opReturn = bitcoin.payments.embed({
            data: [Buffer.from('zeus-test')]
        });

        const tx = new bitcoin.Transaction();
        tx.version = 2;
        tx.addInput(Buffer.alloc(32, 1), 0);
        tx.addOutput(p2wpkh.output!, 250000);
        tx.addOutput(opReturn.output!, 0);

        await render(
            <TxHex
                navigation={{ navigate: jest.fn(), popTo: jest.fn() } as any}
                ChannelsStore={{ pendingChanIdsFor: jest.fn(() => []) } as any}
                NodeInfoStore={{ testnet: false, regtest: true } as any}
                SettingsStore={{ implementation: 'lnd' } as any}
                TransactionsStore={{ loading: false } as any}
                route={{ params: { txHex: tx.toHex() } } as any}
            />
        );

        await fireEvent.press(
            screen.getByRole('button', { name: 'views.TxHex.TxInfo' })
        );

        expect(screen.getByText(p2wpkh.address!)).toBeTruthy();
        expect(p2wpkh.address!.startsWith('bcrt1')).toBe(true);
        expect(screen.getByText('250000 sats')).toBeTruthy();
        expect(screen.getByText('views.PSBT.script')).toBeTruthy();
        expect(screen.getByText(opReturn.output!.toString('hex'))).toBeTruthy();
        expect(screen.getByText('0 sats')).toBeTruthy();

        // A bare `0` from `{output.value && (...)}` inside <View> triggers
        // React Native's "Text strings must be rendered within a <Text> component."
        expect(findRawTextOutsideTextElement(screen.container)).toEqual([]);
    });
});
