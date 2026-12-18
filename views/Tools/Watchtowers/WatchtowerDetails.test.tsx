import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Header', () => () => null);
jest.mock('../../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable
            role="button"
            onPress={onPress}
            disabled={disabled}
            accessibilityState={{ disabled: !!disabled }}
        >
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../../components/KeyValue', () => {
    const { Text } = require('react-native');
    return ({ keyValue, value }: any) => <Text>{`${keyValue}: ${value}`}</Text>;
});
jest.mock('../../../components/LoadingIndicator', () => () => null);
jest.mock('../../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: any) => <Text>{`error: ${message}`}</Text>
    };
});
// Confirm every prompt straight away
jest.mock('../../../utils/ActionUtils', () => ({
    confirmAction: (_title: string, _message: string, action: any) =>
        action.onPress()
}));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/BackendUtils', () => ({
    getWatchtowerInfo: jest.fn(),
    addWatchtower: jest.fn(),
    deactivateWatchtower: jest.fn(),
    removeWatchtower: jest.fn()
}));

import BackendUtils from '../../../utils/BackendUtils';
import Base64Utils from '../../../utils/Base64Utils';
import WatchtowerDetails from './WatchtowerDetails';

const backend = BackendUtils as unknown as Record<string, jest.Mock>;

const PUBKEY_HEX =
    '03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f';
const PUBKEY = Base64Utils.hexToBase64(PUBKEY_HEX);

const LIST_TOWER = {
    pubkey: PUBKEY,
    addresses: ['old.example.com:9911'],
    active_session_candidate: false,
    num_sessions: 0
};

const deferred = () => {
    let resolve: (value: any) => void = () => undefined;
    const promise = new Promise((res) => {
        resolve = res;
    });
    return { promise, resolve };
};

const renderDetails = async (info: any, listTower: any = LIST_TOWER) => {
    backend.getWatchtowerInfo.mockResolvedValueOnce(info);
    const navigation: any = {
        goBack: jest.fn(),
        isFocused: jest.fn(() => true)
    };
    navigation.view = await render(
        <WatchtowerDetails
            navigation={navigation as any}
            route={{ params: { watchtower: listTower } } as any}
        />
    );
    await act(async () => undefined);
    return navigation;
};

const button = (name: string) => screen.getByRole('button', { name });

// The scroll view's pull-to-refresh control
const refreshControl = () =>
    screen.container.queryAll(
        (node: any) =>
            typeof node.props?.refreshControl?.props?.onRefresh === 'function'
    )[0]?.props.refreshControl;

describe('WatchtowerDetails', () => {
    beforeEach(() => {
        Object.values(backend).forEach((mock) => mock.mockReset());
    });

    it('totals per-policy sessions and shows the breakdown', async () => {
        await renderDetails({
            ...LIST_TOWER,
            num_sessions: 0,
            session_info: [
                {
                    policy_type: 'LEGACY',
                    num_sessions: 1,
                    active_session_candidate: true
                },
                {
                    policy_type: 'ANCHOR',
                    num_sessions: 1,
                    active_session_candidate: true
                }
            ]
        });

        expect(
            screen.getByText('views.Tools.watchtowers.sessions: 2')
        ).toBeTruthy();
        expect(
            screen.getByText('views.Tools.watchtowers.policyType: LEGACY')
        ).toBeTruthy();
        expect(
            screen.getByText('views.Tools.watchtowers.policyType: ANCHOR')
        ).toBeTruthy();
    });

    it('shows a mixed state and offers both tower-wide actions', async () => {
        await renderDetails({
            ...LIST_TOWER,
            active_session_candidate: false,
            session_info: [
                { policy_type: 'LEGACY', active_session_candidate: false },
                { policy_type: 'ANCHOR', active_session_candidate: true }
            ]
        });

        expect(
            screen.getByText(
                'general.status: views.Tools.watchtowers.status.mixed'
            )
        ).toBeTruthy();
        expect(button('general.deactivate')).toBeTruthy();
        expect(button('general.activate')).toBeTruthy();
    });

    it('offers only deactivate when every policy is active', async () => {
        await renderDetails({
            ...LIST_TOWER,
            active_session_candidate: false,
            session_info: [
                { policy_type: 'ANCHOR', active_session_candidate: true }
            ]
        });

        expect(button('general.deactivate')).toBeTruthy();
        expect(
            screen.queryByRole('button', { name: 'general.activate' })
        ).toBeNull();
    });

    it('labels numeric policy types from embedded LND', async () => {
        await renderDetails({
            ...LIST_TOWER,
            session_info: [
                { policy_type: 0, num_sessions: 1 },
                { policy_type: 2, num_sessions: 0 }
            ]
        });

        expect(
            screen.getByText('views.Tools.watchtowers.policyType: LEGACY')
        ).toBeTruthy();
        expect(
            screen.getByText('views.Tools.watchtowers.policyType: TAPROOT')
        ).toBeTruthy();
    });

    it('reactivates with the address from the refreshed details', async () => {
        backend.addWatchtower.mockResolvedValueOnce({});
        const navigation = await renderDetails({
            ...LIST_TOWER,
            addresses: ['new.example.com:9911']
        });

        await fireEvent.press(button('general.activate'));

        expect(backend.addWatchtower).toHaveBeenCalledWith({
            pubkey: PUBKEY_HEX,
            address: 'new.example.com:9911'
        });
        expect(navigation.goBack).toHaveBeenCalled();
    });

    it('renders without addresses and disables reactivation', async () => {
        const { addresses: _addresses, ...withoutAddresses } = LIST_TOWER;
        await renderDetails(withoutAddresses, withoutAddresses);

        expect(
            screen.getByText(
                'views.Tools.watchtowers.addresses: views.Tools.watchtowers.noAddress'
            )
        ).toBeTruthy();
        expect(button('general.activate')).toBeDisabled();
        expect(backend.addWatchtower).not.toHaveBeenCalled();
    });

    it('shows a failure when the backend cannot reactivate', async () => {
        backend.addWatchtower.mockReturnValueOnce(false);
        const navigation = await renderDetails(LIST_TOWER);

        await fireEvent.press(button('general.activate'));

        expect(
            screen.getByText(
                'error: views.Tools.watchtowers.operationUnsupported'
            )
        ).toBeTruthy();
        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('shows a failure when the backend cannot deactivate', async () => {
        backend.deactivateWatchtower.mockReturnValueOnce(false);
        const navigation = await renderDetails({
            ...LIST_TOWER,
            active_session_candidate: true
        });

        await fireEvent.press(button('general.deactivate'));

        expect(
            screen.getByText(
                'error: views.Tools.watchtowers.operationUnsupported'
            )
        ).toBeTruthy();
        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('keeps the list data and shows a plain-text load error', async () => {
        backend.getWatchtowerInfo.mockReset();
        backend.getWatchtowerInfo.mockRejectedValueOnce('tower lookup failed');
        await render(
            <WatchtowerDetails
                navigation={{ goBack: jest.fn(), isFocused: () => true } as any}
                route={{ params: { watchtower: LIST_TOWER } } as any}
            />
        );
        await act(async () => undefined);

        expect(screen.getByText('error: tower lookup failed')).toBeTruthy();
        expect(
            screen.getByText(
                'views.Tools.watchtowers.addresses: old.example.com:9911'
            )
        ).toBeTruthy();
    });

    it('does not navigate when an action succeeds after leaving', async () => {
        const pending = deferred();
        backend.deactivateWatchtower.mockReturnValueOnce(pending.promise);
        const navigation: any = await renderDetails({
            ...LIST_TOWER,
            active_session_candidate: true
        });

        await fireEvent.press(button('general.deactivate'));
        await navigation.view.unmount();
        await act(async () => pending.resolve({}));

        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('refreshes instead of navigating when the screen lost focus', async () => {
        const pending = deferred();
        backend.deactivateWatchtower.mockReturnValueOnce(pending.promise);
        const navigation: any = await renderDetails({
            ...LIST_TOWER,
            active_session_candidate: true
        });

        await fireEvent.press(button('general.deactivate'));
        navigation.isFocused.mockReturnValue(false);
        backend.getWatchtowerInfo.mockResolvedValueOnce(LIST_TOWER);
        await act(async () => pending.resolve({}));

        expect(navigation.goBack).not.toHaveBeenCalled();
        expect(backend.getWatchtowerInfo).toHaveBeenCalledTimes(2);
    });

    it('reloads the tower on pull-to-refresh and shows the new details', async () => {
        await renderDetails({ ...LIST_TOWER, num_sessions: 1 });
        const control = () =>
            screen.container.queryAll(
                (node: any) =>
                    typeof node.props?.refreshControl?.props?.onRefresh ===
                    'function'
            )[0]?.props;

        expect(control().showsVerticalScrollIndicator).toBe(false);
        expect(control().refreshControl.props.refreshing).toBe(false);

        backend.getWatchtowerInfo.mockResolvedValueOnce({
            ...LIST_TOWER,
            addresses: ['fresh.example.com:9911']
        });
        await act(async () => control().refreshControl.props.onRefresh());

        expect(backend.getWatchtowerInfo).toHaveBeenCalledTimes(2);
        expect(control().refreshControl.props.refreshing).toBe(false);
        expect(screen.getByText(/fresh\.example\.com:9911/)).toBeTruthy();
    });

    it('ignores pull-to-refresh while an action runs', async () => {
        const pending = deferred();
        backend.deactivateWatchtower.mockReturnValueOnce(pending.promise);
        const navigation: any = await renderDetails({
            ...LIST_TOWER,
            active_session_candidate: true
        });

        await fireEvent.press(button('general.deactivate'));
        await act(async () => refreshControl().props.onRefresh());

        expect(backend.getWatchtowerInfo).toHaveBeenCalledTimes(1);
        expect(refreshControl().props.enabled).toBe(false);
        expect(button('general.delete')).toBeDisabled();
        expect(button('general.deactivate')).toBeDisabled();

        await act(async () => pending.resolve({}));
        expect(navigation.goBack).toHaveBeenCalled();
    });

    it('disables actions while a refresh is in flight', async () => {
        await renderDetails({ ...LIST_TOWER, active_session_candidate: true });

        const pending = deferred();
        backend.getWatchtowerInfo.mockReturnValueOnce(pending.promise);
        await act(async () => refreshControl().props.onRefresh());

        expect(button('general.delete')).toBeDisabled();
        expect(button('general.deactivate')).toBeDisabled();

        await act(async () =>
            pending.resolve({ ...LIST_TOWER, active_session_candidate: true })
        );
        expect(button('general.delete')).not.toBeDisabled();
    });

    it('ignores an older details load that resolves last', async () => {
        const first = deferred();
        const second = deferred();
        backend.getWatchtowerInfo
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);
        await render(
            <WatchtowerDetails
                navigation={{ goBack: jest.fn(), isFocused: () => true } as any}
                route={{ params: { watchtower: LIST_TOWER } } as any}
            />
        );

        await act(async () => refreshControl().props.onRefresh());
        await act(async () =>
            second.resolve({
                ...LIST_TOWER,
                addresses: ['new.example.com:9911']
            })
        );
        await act(async () =>
            first.resolve({
                ...LIST_TOWER,
                addresses: ['stale.example.com:9911']
            })
        );

        expect(screen.getByText(/new\.example\.com:9911/)).toBeTruthy();
        expect(screen.queryByText(/stale\.example\.com:9911/)).toBeNull();
        expect(refreshControl().props.refreshing).toBe(false);
    });
});
