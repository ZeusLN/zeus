import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({
    SearchBar: () => null,
    Icon: () => null,
    Divider: () => null
}));
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Header', () => ({ rightComponent }: any) => (
    <>{rightComponent}</>
));
jest.mock('../../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    // Like the real Button, press does not wait for the handler's promise
    return ({ title, onPress, disabled }: any) => (
        <Pressable
            role="button"
            onPress={() => {
                onPress?.();
            }}
            disabled={disabled}
        >
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../../components/LoadingIndicator', () => {
    const { Text } = require('react-native');
    return () => <Text>loading-indicator</Text>;
});
jest.mock('../../../assets/images/SVG/Add.svg', () => 'Add');
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`,
    placeholderColor: () => 'theme:placeholder'
}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/BackendUtils', () => ({
    listWatchtowers: jest.fn()
}));

import BackendUtils from '../../../utils/BackendUtils';
import Base64Utils from '../../../utils/Base64Utils';
import WatchtowerList from './WatchtowerList';

const listWatchtowers = BackendUtils.listWatchtowers as jest.Mock;

const PUBKEY_HEX =
    '03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f';
const TOWER = {
    pubkey: Base64Utils.hexToBase64(PUBKEY_HEX),
    addresses: ['tower.example.com:9911'],
    active_session_candidate: false,
    num_sessions: 0,
    session_info: [
        {
            policy_type: 'ANCHOR',
            num_sessions: 2,
            active_session_candidate: true
        }
    ]
};

const deferred = () => {
    let resolve: (value: any) => void = () => undefined;
    let reject: (error: any) => void = () => undefined;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const makeNavigation = () => {
    const listeners: Record<string, () => void> = {};
    const unsubscribe = jest.fn();
    return {
        listeners,
        unsubscribe,
        navigate: jest.fn(),
        addListener: jest.fn((event: string, callback: () => void) => {
            listeners[event] = callback;
            return unsubscribe;
        })
    };
};

const renderList = async (navigation = makeNavigation()) => {
    const view = await render(
        <WatchtowerList navigation={navigation as any} />
    );
    return { navigation, view };
};

// The list's pull-to-refresh control, read from its scroll view
const refreshControl = () =>
    screen.container.queryAll(
        (node: any) =>
            typeof node.props?.refreshControl?.props?.onRefresh === 'function'
    )[0]?.props.refreshControl;

const flush = () => act(async () => undefined);

describe('WatchtowerList', () => {
    beforeEach(() => {
        listWatchtowers.mockReset();
    });

    it('ignores an older response that resolves after a newer one', async () => {
        const first = deferred();
        const second = deferred();
        listWatchtowers
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);

        const { navigation } = await renderList();
        await act(async () => navigation.listeners.blur());
        await act(async () => navigation.listeners.focus());

        await act(async () => second.resolve({ towers: [TOWER] }));
        await act(async () => first.resolve({ towers: [] }));

        expect(screen.getByText(PUBKEY_HEX)).toBeTruthy();
        expect(
            screen.queryByText('views.Tools.watchtowers.noWatchtowers')
        ).toBeNull();
    });

    it('ignores an older rejection after a successful refresh', async () => {
        const first = deferred();
        const second = deferred();
        listWatchtowers
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);

        const { navigation } = await renderList();
        await act(async () => navigation.listeners.blur());
        await act(async () => navigation.listeners.focus());

        await act(async () => second.resolve({ towers: [TOWER] }));
        await act(async () => first.reject(new Error('stale failure')));

        expect(screen.getByText(PUBKEY_HEX)).toBeTruthy();
        expect(screen.queryByText('stale failure')).toBeNull();
        expect(screen.queryByText('loading-indicator')).toBeNull();
    });

    it('subscribes to focus before loading and cleans up on unmount', async () => {
        const pending = deferred();
        listWatchtowers.mockReturnValue(pending.promise);

        const { navigation, view } = await renderList();
        expect(navigation.addListener).toHaveBeenCalledWith(
            'focus',
            expect.any(Function)
        );
        expect(navigation.addListener).toHaveBeenCalledWith(
            'blur',
            expect.any(Function)
        );

        await view.unmount();
        expect(navigation.unsubscribe).toHaveBeenCalledTimes(2);

        await act(async () => pending.resolve({ towers: [TOWER] }));
        expect(navigation.addListener).toHaveBeenCalledTimes(2);
    });

    it('shows the empty message only after loading finishes', async () => {
        const pending = deferred();
        listWatchtowers.mockReturnValue(pending.promise);

        await renderList();
        expect(
            screen.queryByText('views.Tools.watchtowers.noWatchtowers')
        ).toBeNull();
        expect(screen.getByText('loading-indicator')).toBeTruthy();

        await act(async () => pending.resolve({ towers: [] }));
        expect(
            screen.getByText('views.Tools.watchtowers.noWatchtowers')
        ).toBeTruthy();
    });

    it('keeps the refreshable list mounted when empty or failed', async () => {
        listWatchtowers.mockResolvedValueOnce({ towers: [] });
        await renderList();
        await flush();

        expect(refreshControl()).toBeTruthy();

        listWatchtowers.mockRejectedValueOnce(new Error('offline'));
        await act(async () => refreshControl().props.onRefresh());

        expect(screen.getByText('offline')).toBeTruthy();
        expect(refreshControl()).toBeTruthy();
    });

    it('localizes a plain-text inactive client rejection and retries', async () => {
        listWatchtowers.mockRejectedValueOnce('watchtower client not active');
        await renderList();
        await flush();

        expect(
            screen.getByText('views.Tools.watchtowers.clientNotActive')
        ).toBeTruthy();

        listWatchtowers.mockResolvedValueOnce({ towers: [TOWER] });
        await fireEvent.press(
            screen.getByRole('button', { name: 'general.retry' })
        );
        await flush();

        expect(screen.getByText(PUBKEY_HEX)).toBeTruthy();
    });

    it('reports a backend without the list method as a failure', async () => {
        listWatchtowers.mockReturnValueOnce(false);
        await renderList();
        await flush();

        expect(
            screen.getByText('views.Tools.watchtowers.operationUnsupported')
        ).toBeTruthy();
    });

    it('passes per-policy session info to the details screen', async () => {
        listWatchtowers.mockResolvedValueOnce({ towers: [TOWER] });
        const { navigation } = await renderList();
        await flush();

        await fireEvent.press(screen.getByText(PUBKEY_HEX));

        expect(navigation.navigate).toHaveBeenCalledWith('WatchtowerDetails', {
            watchtower: expect.objectContaining({
                pubkey: TOWER.pubkey,
                session_info: TOWER.session_info
            })
        });
    });

    it('labels each tower with its status as text', async () => {
        listWatchtowers.mockResolvedValueOnce({
            towers: [
                TOWER,
                {
                    ...TOWER,
                    pubkey: Base64Utils.hexToBase64(
                        PUBKEY_HEX.replace('03', '02')
                    ),
                    session_info: [
                        {
                            policy_type: 'LEGACY',
                            active_session_candidate: false
                        },
                        {
                            policy_type: 'ANCHOR',
                            active_session_candidate: true
                        }
                    ]
                }
            ]
        });
        await renderList();
        await flush();

        expect(screen.getByText('general.active')).toBeTruthy();
        expect(
            screen.getByText('views.Tools.watchtowers.status.mixed')
        ).toBeTruthy();
    });

    it('loads once on mount and again only after the screen was left', async () => {
        listWatchtowers.mockResolvedValue({ towers: [TOWER] });
        const { navigation } = await renderList();
        await flush();

        // React Navigation emits focus on mount as well
        await act(async () => navigation.listeners.focus());
        expect(listWatchtowers).toHaveBeenCalledTimes(1);

        await act(async () => navigation.listeners.blur());
        await act(async () => navigation.listeners.focus());
        expect(listWatchtowers).toHaveBeenCalledTimes(2);
    });

    it('keeps the error while a retry is in flight', async () => {
        listWatchtowers.mockRejectedValueOnce(new Error('offline'));
        await renderList();
        await flush();

        const pending = deferred();
        listWatchtowers.mockReturnValueOnce(pending.promise);
        await fireEvent.press(
            screen.getByRole('button', { name: 'general.retry' })
        );

        expect(screen.getByText('offline')).toBeTruthy();
        expect(
            screen.queryByText('views.Tools.watchtowers.noWatchtowers')
        ).toBeNull();

        await act(async () => pending.resolve({ towers: [TOWER] }));
        expect(screen.queryByText('offline')).toBeNull();
        expect(screen.getByText(PUBKEY_HEX)).toBeTruthy();
    });

    it('keeps Add hidden while refreshing from an error', async () => {
        listWatchtowers.mockRejectedValueOnce(new Error('offline'));
        await renderList();
        await flush();
        expect(screen.queryByLabelText('general.add')).toBeNull();

        const pending = deferred();
        listWatchtowers.mockReturnValueOnce(pending.promise);
        await act(async () => {
            refreshControl().props.onRefresh();
        });

        expect(screen.queryByLabelText('general.add')).toBeNull();
        expect(
            screen.queryByText('views.Tools.watchtowers.noWatchtowers')
        ).toBeNull();

        await act(async () => pending.resolve({ towers: [] }));
        expect(screen.getByLabelText('general.add')).toBeTruthy();
    });
});
