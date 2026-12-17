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
jest.mock('@rneui/themed', () => {
    const { Text, View } = require('react-native');
    const ListItem: any = ({ children }: any) => <View>{children}</View>;
    ListItem.Content = View;
    ListItem.Title = Text;
    ListItem.Subtitle = Text;
    return { Button: 'Button', Icon: 'Icon', ListItem };
});
jest.mock('../../stores/CashuStore', () => ({}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../components/Amount', () => {
    const { Text } = require('react-native');
    return ({ sats }: any) => <Text>{`${sats} sats`}</Text>;
});
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});

import * as React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { observable, runInAction } from 'mobx';
import UnspentTokens from './UnspentTokens';

const token = (encodedToken: string, getAmount: number) => ({
    encodedToken,
    getAmount,
    getDisplayTimeShort: 'now',
    spent: false
});

const setup = async (sentTokens: any[]) => {
    const unsubscribe = jest.fn();
    const CashuStore = observable({
        sentTokens,
        checkSentTokensSpentStatus: jest.fn().mockResolvedValue(false)
    });
    const view = await render(
        <UnspentTokens
            {...({
                navigation: {
                    addListener: jest.fn(() => unsubscribe),
                    navigate: jest.fn()
                },
                route: { params: {} },
                CashuStore
            } as any)}
        />
    );
    return { CashuStore, unsubscribe, view };
};

describe('UnspentTokens', () => {
    it('drops a token the store marks spent while the screen is open', async () => {
        const { CashuStore } = await setup([token('a', 100), token('b', 250)]);
        expect(await screen.findByText('100 sats')).toBeTruthy();
        expect(screen.getByText('250 sats')).toBeTruthy();

        // The idle sweep, or the token screen's poll, found it claimed
        await act(async () => {
            runInAction(() => {
                CashuStore.sentTokens = [
                    { ...token('a', 100), spent: true },
                    token('b', 250)
                ];
            });
        });

        expect(screen.queryByText('100 sats')).toBeNull();
        expect(screen.getByText('250 sats')).toBeTruthy();
    });

    it('checks the tokens with the mint when it loads', async () => {
        const { CashuStore } = await setup([token('a', 100)]);
        await screen.findByText('100 sats');
        expect(CashuStore.checkSentTokensSpentStatus).toHaveBeenCalled();
    });

    it('stops listening for focus when it unmounts', async () => {
        const { unsubscribe, view } = await setup([token('a', 100)]);
        await screen.findByText('100 sats');
        await view.unmount();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });
});
