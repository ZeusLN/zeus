jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../NavigationService', () => ({
    getRouteStack: () => []
}));
jest.mock('../components/Button', () => 'Button');
jest.mock('../components/CopyBox', () => 'CopyBox');
jest.mock('../components/ErrorAnimation', () => 'ErrorAnimation');
jest.mock('../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../components/PendingAnimation', () => 'PendingAnimation');
jest.mock('../components/Screen', () => 'Screen');
jest.mock('../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../stores/NodeInfoStore', () => ({}));
jest.mock('../stores/TransactionsStore', () => ({}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../utils/UrlUtils', () => ({ __esModule: true, default: {} }));
jest.mock('../storage', () => ({}));
jest.mock('../assets/images/SVG/wordmark-black.svg', () => 'Wordmark');

import * as React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import SendingOnChain from './SendingOnChain';

const childrenOf = (element: any): any[] =>
    React.Children.toArray(element?.props?.children);

const findAll = (node: any, predicate: (node: any) => boolean): any[] => {
    if (!React.isValidElement(node)) return [];
    const matches = predicate(node) ? [node] : [];
    return matches.concat(
        ...childrenOf(node).map((child) => findAll(child, predicate))
    );
};

const buttonTitles = (tree: any): string[] =>
    findAll(tree, (node) => node.type === 'Button').map(
        (button) => button.props.title
    );

const makeView = (transactionsState: Record<string, any>) => {
    const TransactionsStore = {
        loading: false,
        crafting: false,
        publishSuccess: false,
        error: false,
        error_msg: null,
        sendOutcomeUnknown: false,
        txid: null,
        funded_psbt: '',
        ...transactionsState
    };
    const navigation = {
        goBack: jest.fn(),
        popTo: jest.fn(),
        navigate: jest.fn()
    };
    const view = new SendingOnChain({
        navigation,
        NodeInfoStore: { testnet: false },
        TransactionsStore
    } as unknown as React.ComponentProps<typeof SendingOnChain>);
    return { view, navigation };
};

describe('SendingOnChain retry', () => {
    it('offers Try Again after a failed send', () => {
        const { view, navigation } = makeView({
            error: true,
            error_msg: 'insufficient funds available to construct transaction'
        });

        const tryAgain = findAll(
            view.render(),
            (node) =>
                node.type === 'Button' &&
                node.props.title === 'views.SendingLightning.tryAgain'
        );

        expect(tryAgain).toHaveLength(1);
        tryAgain[0].props.onPress();
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
    });

    it('does not offer Try Again when the send may have gone out', () => {
        const { view } = makeView({
            error: true,
            error_msg: 'stores.TransactionsStore.sendOutcomeUnknown',
            sendOutcomeUnknown: true
        });

        const tree = view.render();

        expect(buttonTitles(tree)).not.toContain(
            'views.SendingLightning.tryAgain'
        );
        expect(buttonTitles(tree)).toContain(
            'views.SendingLightning.goToWallet'
        );
        expect(
            findAll(
                tree,
                (node) =>
                    node.props?.children ===
                    'stores.TransactionsStore.sendOutcomeUnknown'
            )
        ).toHaveLength(1);
    });
});

describe('SendingOnChain pending confirmation', () => {
    it('shows the pending animation and confirmation message after broadcasting', () => {
        const { view } = makeView({
            publishSuccess: true,
            txid: '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b'
        });

        const tree = view.render();

        expect(
            findAll(tree, (node) => node.type === 'PendingAnimation')
        ).toHaveLength(1);
        expect(
            findAll(
                tree,
                (node) =>
                    node.props?.children ===
                    'views.SendingOnChain.pendingConfirmation'
            )
        ).toHaveLength(1);
    });

    it('keeps a consistent body font size for confirmation guidance across pixel densities', () => {
        const dimensionsSpy = jest.spyOn(Dimensions, 'get');
        try {
            for (const scale of [1, 2, 3]) {
                dimensionsSpy.mockReturnValue({
                    width: 360,
                    height: 640,
                    scale,
                    fontScale: 1
                });

                const { view } = makeView({
                    publishSuccess: true,
                    txid: '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b'
                });

                const guidanceNodes = findAll(
                    view.render(),
                    (node) =>
                        node.props?.children ===
                        'views.SendingOnChain.pendingConfirmation'
                );

                expect(guidanceNodes).toHaveLength(1);
                expect(
                    StyleSheet.flatten(guidanceNodes[0].props.style)
                ).toEqual(expect.objectContaining({ fontSize: 14 }));
                expect(guidanceNodes[0].props.allowFontScaling).not.toBe(false);
            }
        } finally {
            dimensionsSpy.mockRestore();
        }
    });

    it('shows the error animation on failure', () => {
        const { view } = makeView({
            error: true,
            error_msg: 'insufficient funds'
        });

        const tree = view.render();

        expect(
            findAll(tree, (node) => node.type === 'ErrorAnimation')
        ).toHaveLength(1);
    });
});

describe('SendingOnChain back button', () => {
    const pressBack = (view: any) => (view as any).handleBackPress();

    it('returns to the wallet after a successful send', () => {
        const { view, navigation } = makeView({ publishSuccess: true });

        expect(pressBack(view)).toBe(true);
        expect(navigation.popTo).toHaveBeenCalledWith('Wallet');
    });

    it('returns to the wallet when the send may have gone out', () => {
        const { view, navigation } = makeView({
            error: true,
            sendOutcomeUnknown: true
        });

        expect(pressBack(view)).toBe(true);
        expect(navigation.popTo).toHaveBeenCalledWith('Wallet');
    });

    it('returns to the wallet while the send is still running', () => {
        const { view, navigation } = makeView({ loading: true });

        expect(pressBack(view)).toBe(true);
        expect(navigation.popTo).toHaveBeenCalledWith('Wallet');
        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('goes back to Send after a failed send', () => {
        const { view, navigation } = makeView({ error: true });

        expect(pressBack(view)).toBe(false);
        expect(navigation.popTo).not.toHaveBeenCalled();
    });
});
