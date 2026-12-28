import * as React from 'react';
import { render, screen } from '@testing-library/react-native';
import UTXO from './UTXO';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => key
}));
jest.mock('../../utils/UrlUtils', () => ({}));
jest.mock('../../storage', () => ({ getItem: jest.fn(async () => false) }));
jest.mock('../../components/Amount', () => 'Amount');
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/KeyValue', () => {
    const { Text } = require('react-native');
    return ({ value }: any) =>
        typeof value === 'string' ? <Text>{value}</Text> : null;
});
jest.mock('../../components/Screen', () => require('react-native').View);

const ADVICE = /keyExposure\.exposed\.advice/;

it.each([
    ['visible', 'exposed', true],
    ['spent', 'exposed', true],
    ['none', 'none', false],
    ['unknown', 'unknown', false]
])('explains %s key exposure', async (exposure, label, advice) => {
    const utxo = { getOutpoint: 'tx:0', getAmount: 1, txid: 'tx' };
    await render(
        <UTXO
            {...({
                navigation: { addListener: jest.fn() },
                route: { params: { utxo } },
                NodeInfoStore: {},
                UTXOsStore: { getKeyExposure: () => exposure }
            } as any)}
        />
    );
    screen.getByText(`views.UTXOs.keyExposure.${label}`);
    screen.getByText(new RegExp(`keyExposure\\.${exposure}\\.info`));
    expect(!!screen.queryByText(ADVICE)).toBe(advice);
});
