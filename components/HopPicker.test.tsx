import * as React from 'react';
import ChannelPicker from './HopPicker';
import Channel from '../models/Channel';
import BackendUtils from '../utils/BackendUtils';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: { supportsRouteHintUserChannelIds: jest.fn(() => false) }
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../stores/ChannelsStore', () => ({
    ChannelsType: { Open: 0 }
}));
jest.mock('../utils/ThemeUtils', () => ({ themeColor: () => '' }));
jest.mock('../components/Button', () => 'Button');
jest.mock('../components/Modal', () => 'Modal');
jest.mock('./Channels/ChannelItem', () => ({ ChannelItem: 'ChannelItem' }));
jest.mock('./Channels/ChannelsFilter', () => 'ChannelsFilter');
jest.mock('./LoadingIndicator', () => 'LoadingIndicator');

const supportsUserChannelIds =
    BackendUtils.supportsRouteHintUserChannelIds as jest.Mock;

const ldkChannel = (id: string, eligible = true) =>
    new Channel({
        user_channel_id: id,
        channel_id: id,
        is_channel_ready: eligible,
        has_counterparty_forwarding_info: eligible
    } as any);

// Builds a picker whose setState applies updates synchronously, so the
// state can be checked after each call
const makePicker = (props: any = {}) => {
    const picker = new ChannelPicker({
        ChannelsStore: {
            channels: [],
            filteredChannels: [],
            nodes: {},
            loading: false,
            getChannels: () => Promise.resolve()
        },
        onValueChange: jest.fn(),
        selectionMode: 'multiple',
        routeHintsOnly: true,
        ...props
    } as any);
    picker.setState = ((update: any, callback?: () => void) => {
        picker.state = {
            ...picker.state,
            ...(typeof update === 'function'
                ? update(picker.state, picker.props)
                : update)
        };
        callback?.call(picker);
    }) as any;
    return picker;
};

// Finds the first element in a rendered tree with the given prop
const findWithProp = (node: any, prop: string): any => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
        for (const child of node) {
            const found = findWithProp(child, prop);
            if (found) return found;
        }
        return null;
    }
    if (node.props?.[prop] !== undefined) return node;
    return findWithProp(node.props?.children, prop);
};

const emptyText = (picker: ChannelPicker) => {
    const list = findWithProp(picker.render(), 'ListEmptyComponent');
    const empty = list.props.ListEmptyComponent;
    return empty ? React.Children.toArray(empty.props.children)[0] : null;
};

beforeEach(() => {
    supportsUserChannelIds.mockReturnValue(false);
});

describe('HopPicker refresh', () => {
    it('keeps a 0-conf channel selected once it gets a short channel id', async () => {
        const before = new Channel({
            user_channel_id: 'user-1',
            chan_id: '',
            channel_id: 'abc'
        });
        const after = new Channel({
            user_channel_id: 'user-1',
            chan_id: '123x1x0',
            channel_id: 'abc'
        });
        const picker = makePicker({
            ChannelsStore: {
                channels: [after],
                nodes: {},
                getChannels: () => Promise.resolve()
            }
        });
        picker.state = {
            ...picker.state,
            showChannelModal: true,
            selectedChannels: [before],
            confirmedChannels: [before]
        };

        picker.refreshChannels();
        await Promise.resolve();

        expect(picker.state.selectedChannels).toEqual([after]);
        expect(picker.state.confirmedChannels).toEqual([after]);
    });

    it('drops a selected LDK channel that can no longer be a route hint', async () => {
        supportsUserChannelIds.mockReturnValue(true);
        const a = ldkChannel('a');
        const b = ldkChannel('b');
        const c = ldkChannel('c');
        const cLost = ldkChannel('c', false);
        const d = ldkChannel('d');
        const onValueChange = jest.fn();
        const picker = makePicker({
            onValueChange,
            ChannelsStore: {
                channels: [a, b, cLost, d],
                nodes: {},
                getChannels: () => Promise.resolve()
            }
        });
        picker.state = {
            ...picker.state,
            showChannelModal: true,
            selectedChannels: [a, b, c],
            confirmedChannels: [a, b, c],
            valueSet: 'a, b, c'
        };

        picker.refreshChannels();
        await Promise.resolve();

        expect(picker.state.selectedChannels).toEqual([a, b]);
        expect(picker.state.confirmedChannels).toEqual([a, b]);
        expect(onValueChange).toHaveBeenCalledWith([a, b]);

        // the freed slot can be used for another eligible channel
        picker.toggleItem(d);
        expect(picker.state.selectedChannels).toEqual([a, b, d]);
    });

    it('does not notify the caller when nothing was dropped', async () => {
        const a = ldkChannel('a');
        const onValueChange = jest.fn();
        const picker = makePicker({
            onValueChange,
            ChannelsStore: {
                channels: [a],
                nodes: {},
                getChannels: () => Promise.resolve()
            }
        });
        picker.state = {
            ...picker.state,
            showChannelModal: true,
            selectedChannels: [a],
            confirmedChannels: [a]
        };

        picker.refreshChannels();
        await Promise.resolve();

        expect(onValueChange).not.toHaveBeenCalled();
    });
});

describe('HopPicker cancel', () => {
    it('restores the last confirmed selection', () => {
        const a = ldkChannel('a');
        const b = ldkChannel('b');
        const onCancel = jest.fn();
        const picker = makePicker({ onCancel });

        picker.toggleItem(a);
        picker.confirm();
        const confirmed = picker.state.confirmedChannels;

        picker.toggleItem(b);
        picker.cancel();

        expect(picker.state.selectedChannels).toEqual([a]);
        expect(picker.state.showChannelModal).toBe(false);
        expect(onCancel).toHaveBeenCalledTimes(1);
        // toggling did not change the confirmed array in place
        expect(confirmed).toEqual([a]);
    });

    it('restores a deselected channel', () => {
        const a = ldkChannel('a');
        const picker = makePicker();

        picker.toggleItem(a);
        picker.confirm();
        picker.toggleItem(a);
        expect(picker.state.selectedChannels).toEqual([]);

        picker.cancel();
        expect(picker.state.selectedChannels).toEqual([a]);
    });

    it('treats Android Back like Cancel', () => {
        const a = ldkChannel('a');
        const onCancel = jest.fn();
        const picker = makePicker({ onCancel });
        picker.toggleItem(a);

        const modal = findWithProp(picker.render(), 'onRequestClose');
        modal.props.onRequestClose();

        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(picker.state.selectedChannels).toEqual([]);
    });
});

describe('HopPicker empty list', () => {
    it('asks to clear the search when channels exist but none match', () => {
        supportsUserChannelIds.mockReturnValue(true);
        const picker = makePicker({
            ChannelsStore: {
                channels: [ldkChannel('a')],
                filteredChannels: [],
                nodes: {},
                loading: false
            }
        });

        expect(emptyText(picker)).toBe(
            'components.HopPicker.noMatchingChannels'
        );
    });

    it('says no channel is ready when none can be a route hint', () => {
        supportsUserChannelIds.mockReturnValue(true);
        const picker = makePicker({
            ChannelsStore: {
                channels: [ldkChannel('a', false)],
                filteredChannels: [],
                nodes: {},
                loading: false
            }
        });

        expect(emptyText(picker)).toBe(
            'components.HopPicker.noRouteHintChannels'
        );
    });

    it('shows nothing on other backends without channels', () => {
        const picker = makePicker();
        expect(emptyText(picker)).toBeNull();
    });
});

describe('HopPicker refresh finishing after the picker closed', () => {
    const openWithPendingRefresh = () => {
        supportsUserChannelIds.mockReturnValue(true);
        const a = ldkChannel('a');
        const onValueChange = jest.fn();
        let finishRefresh = () => {};
        const picker = makePicker({
            onValueChange,
            ChannelsStore: {
                channels: [ldkChannel('a', false)],
                nodes: {},
                getChannels: () =>
                    new Promise<void>((resolve) => {
                        finishRefresh = resolve;
                    })
            }
        });
        picker.state = {
            ...picker.state,
            selectedChannels: [a],
            confirmedChannels: [a],
            valueSet: 'a'
        };
        picker.openPicker();
        return {
            a,
            picker,
            onValueChange,
            finish: async () => {
                finishRefresh();
                await Promise.resolve();
            }
        };
    };

    it('keeps the confirmed selection after Cancel', async () => {
        const { a, picker, onValueChange, finish } = openWithPendingRefresh();

        picker.cancel();
        await finish();

        expect(onValueChange).not.toHaveBeenCalled();
        expect(picker.state.confirmedChannels).toEqual([a]);
        expect(picker.state.selectedChannels).toEqual([a]);
        expect(picker.state.valueSet).toBe('a');
    });

    it('does not empty the selection that was just confirmed', async () => {
        const { a, picker, onValueChange, finish } = openWithPendingRefresh();

        picker.confirm();
        await finish();

        expect(onValueChange.mock.calls).toEqual([[[a]]]);
        expect(picker.state.confirmedChannels).toEqual([a]);
    });

    it('still drops the channel while the picker is open', async () => {
        const { picker, onValueChange, finish } = openWithPendingRefresh();

        await finish();

        expect(onValueChange).toHaveBeenCalledWith([]);
        expect(picker.state.confirmedChannels).toEqual([]);
    });
});

describe('HopPicker without routeHintsOnly on LDK Node', () => {
    const notHintable = ldkChannel('a', false);

    const makeSplicePicker = (channelsStore: any = {}, props: any = {}) =>
        makePicker({
            routeHintsOnly: undefined,
            selectionMode: 'single',
            ChannelsStore: {
                channels: [notHintable],
                filteredChannels: [notHintable],
                nodes: {},
                loading: false,
                getChannels: () => Promise.resolve(),
                ...channelsStore
            },
            ...props
        });

    beforeEach(() => {
        supportsUserChannelIds.mockReturnValue(true);
    });

    it('lists channels that cannot be route hints', () => {
        const list = findWithProp(
            makeSplicePicker().render(),
            'ListEmptyComponent'
        );
        expect(list.props.data).toEqual([notHintable]);
    });

    it('keeps such a channel selected after a refresh', async () => {
        const onValueChange = jest.fn();
        const picker = makeSplicePicker({}, { onValueChange });
        picker.state = {
            ...picker.state,
            showChannelModal: true,
            selectedChannels: [notHintable],
            confirmedChannels: [notHintable]
        };

        picker.refreshChannels();
        await Promise.resolve();

        expect(picker.state.selectedChannels).toEqual([notHintable]);
        expect(onValueChange).not.toHaveBeenCalled();
    });

    it('does not mention route hints when there are no channels', () => {
        const picker = makeSplicePicker({ channels: [], filteredChannels: [] });
        expect(emptyText(picker)).toBeNull();
    });

    it('asks to clear the search when no channel matches', () => {
        const picker = makeSplicePicker({ filteredChannels: [] });
        expect(emptyText(picker)).toBe(
            'components.HopPicker.noMatchingChannels'
        );
    });
});
