import React from 'react';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor
} from '@testing-library/react-native';

// The stores arrive as props and the screen's children are stubbed, so the
// test only looks at the filter icon in the header.
jest.mock('../../utils/BackendUtils', () => ({
    watchActivityUpdates: jest.fn()
}));
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => {
    const { Text } = require('react-native');
    return {
        Button: ({ title, onPress }: any) => (
            <Text onPress={onPress}>{title}</Text>
        ),
        Icon: () => null
    };
});
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Header', () => {
    const { View } = require('react-native');
    return ({ rightComponent }: any) => <View>{rightComponent}</View>;
});
jest.mock('../../components/LoadingIndicator', () => () => null);
const mockActivityListItem = jest.fn((_props: any) => null);
jest.mock(
    './ActivityListItem',
    () => (props: any) => mockActivityListItem(props)
);
jest.mock('./ActivityToCsv', () => () => null);
// prints the colour the icon is given
jest.mock('../../assets/images/SVG/Filter On.svg', () => {
    const { Text } = require('react-native');
    return ({ fill }: any) => <Text>{`filter:${fill}`}</Text>;
});
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: jest.fn((key: string) => key)
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: jest.fn((key: string) => key)
}));
// ActivityStore is only needed for DEFAULT_FILTERS; its store imports pull in
// native modules
jest.mock('../../stores/SettingsStore', () => ({}));
jest.mock('../../stores/PaymentsStore', () => ({}));
jest.mock('../../stores/InvoicesStore', () => ({}));
jest.mock('../../stores/TransactionsStore', () => ({}));
jest.mock('../../stores/CashuStore', () => ({}));
jest.mock('../../stores/SwapStore', () => ({}));
jest.mock('../../stores/NodeInfoStore', () => ({}));
jest.mock('../../stores/FiatStore', () => ({}));
jest.mock('../../stores/PosStore', () => ({}));
jest.mock('../../stores/LSPStore', () => ({ LSPS_ORDERS_KEY: 'lsps' }));
jest.mock('../../stores/Stores', () => ({}));
jest.mock('../../storage', () => ({}));

import { DEFAULT_FILTERS } from '../../stores/ActivityStore';
import Splice from '../../models/Splice';
import UrlUtils from '../../utils/UrlUtils';
import Activity from './Activity';

const renderActivity = async ({
    filters,
    effectiveFilters
}: {
    filters: any;
    effectiveFilters: any;
}) => {
    const ActivityStore = {
        filters,
        filteredActivity: [],
        getFilters: jest.fn().mockResolvedValue(filters),
        getEffectiveFilters: jest.fn(() => effectiveFilters),
        getActivityAndFilter: jest.fn().mockResolvedValue(undefined)
    };
    await render(
        <Activity
            navigation={
                {
                    addListener: jest.fn(() => jest.fn()),
                    navigate: jest.fn()
                } as any
            }
            ActivityStore={ActivityStore as any}
            FiatStore={{} as any}
            PosStore={{ recordPayment: jest.fn() } as any}
            SettingsStore={
                {
                    implementation: 'ldk-node',
                    settings: { locale: 'en', fiat: 'USD' }
                } as any
            }
            SwapStore={{} as any}
            ChannelsStore={{ enrichedChannels: [] } as any}
            NodeInfoStore={{ testnet: false } as any}
            SpliceStore={{} as any}
            route={{ params: {} } as any}
        />
    );
    // the header shows the icon once the first load is done
    await waitFor(() => expect(screen.queryByText(/^filter:/)).not.toBeNull());
};

describe('Activity filter icon', () => {
    it('is not highlighted when only hidden toggles differ from the defaults', async () => {
        // saved under LND, then opened on a node without circular rebalancing:
        // the saved filters differ, the filters that are applied do not
        await renderActivity({
            filters: { ...DEFAULT_FILTERS, circularRebalance: false },
            effectiveFilters: { ...DEFAULT_FILTERS }
        });

        expect(screen.getByText('filter:text')).toBeTruthy();
    });

    it('is highlighted when a toggle the node shows is off', async () => {
        await renderActivity({
            filters: { ...DEFAULT_FILTERS, keysend: false },
            effectiveFilters: { ...DEFAULT_FILTERS, keysend: false }
        });

        expect(screen.getByText('filter:highlight')).toBeTruthy();
    });
});

describe('Activity pressing a splice', () => {
    const press = (splice: any, enrichedChannels: any[]) => {
        const navigation = { navigate: jest.fn() };
        const activity: any = new (Activity as any)({
            navigation,
            route: { params: {} },
            ChannelsStore: { enrichedChannels },
            NodeInfoStore: { testnet: true }
        });
        activity.handleItemPress(new Splice(splice));
        return navigation;
    };
    const splice = {
        txid: 'splice-txid',
        initiator: 'local',
        direction: 'in',
        amountSats: 50000,
        startedAt: 0,
        status: 'locked'
    };

    beforeEach(() => {
        jest.spyOn(UrlUtils, 'goToBlockExplorerTXID').mockImplementation(
            () => undefined as any
        );
    });

    afterEach(() => jest.restoreAllMocks());

    it("opens an LDK splice's channel, found by user_channel_id", () => {
        const channel = { user_channel_id: 'user-chan', chan_id: 'scid' };

        const navigation = press(
            { ...splice, userChannelId: 'user-chan', channelId: 'other' },
            [{ user_channel_id: 'other', chan_id: 'other' }, channel]
        );

        expect(navigation.navigate).toHaveBeenCalledWith('Channel', {
            channel
        });
    });

    it("opens a Core Lightning splice's channel, found by its channel id", () => {
        const channel = { chan_id: 'cln-chan' };

        const navigation = press(
            { ...splice, userChannelId: '', channelId: 'cln-chan' },
            [{ chan_id: 'other' }, channel]
        );

        expect(navigation.navigate).toHaveBeenCalledWith('Channel', {
            channel
        });
    });

    it('opens the splice transaction in the block explorer when its channel is gone', () => {
        const navigation = press(
            { ...splice, userChannelId: 'user-chan', channelId: 'chan' },
            []
        );

        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(UrlUtils.goToBlockExplorerTXID).toHaveBeenCalledWith(
            'splice-txid',
            true
        );
    });
});

describe('Activity pagination wiring', () => {
    it('wires FlatList onEndReached to loadMoreActivity with a 0.5 threshold', async () => {
        const loadMoreActivity = jest.fn();
        const ActivityStore = {
            filters: DEFAULT_FILTERS,
            filteredActivity: [{ id: '1', model: 'Payment', getTimestamp: 10 }],
            displayedActivity: [
                { id: '1', model: 'Payment', getTimestamp: 10 }
            ],
            hasMore: true,
            loadingMore: false,
            loadMoreError: false,
            getFilters: jest.fn().mockResolvedValue(DEFAULT_FILTERS),
            getEffectiveFilters: jest.fn(() => DEFAULT_FILTERS),
            getActivityAndFilter: jest.fn().mockResolvedValue(undefined),
            loadMoreActivity,
            hasLoadedForFilters: jest.fn(() => true),
            fetchAllFilteredActivityForExport: jest.fn()
        };

        await render(
            <Activity
                navigation={
                    {
                        addListener: jest.fn(() => jest.fn()),
                        navigate: jest.fn()
                    } as any
                }
                ActivityStore={ActivityStore as any}
                FiatStore={{} as any}
                PosStore={{ recordPayment: jest.fn() } as any}
                SettingsStore={
                    {
                        implementation: 'lnd',
                        settings: { locale: 'en', fiat: 'USD' }
                    } as any
                }
                SwapStore={{} as any}
                ChannelsStore={{ enrichedChannels: [] } as any}
                NodeInfoStore={{ testnet: false } as any}
                SpliceStore={{} as any}
                route={{ params: {} } as any}
            />
        );
        await waitFor(() =>
            expect(screen.queryByText(/^filter:/)).not.toBeNull()
        );

        const flatLists = screen.container.queryAll(
            (n: any) => n.props?.onEndReachedThreshold !== undefined
        );
        expect(flatLists.length).toBeGreaterThan(0);
        const flatList = flatLists[0];
        expect(flatList.props.onEndReachedThreshold).toBe(0.5);
        flatList.props.onEndReached();
        expect(loadMoreActivity).toHaveBeenCalledWith('en');
    });

    const makePaginationStore = (overrides: Record<string, any> = {}) => ({
        filters: DEFAULT_FILTERS,
        filteredActivity: [{ id: '1', model: 'Payment', getTimestamp: 10 }],
        displayedActivity: [{ id: '1', model: 'Payment', getTimestamp: 10 }],
        hasMore: true,
        loadingMore: false,
        loadMoreError: false,
        getFilters: jest.fn().mockResolvedValue(DEFAULT_FILTERS),
        getEffectiveFilters: jest.fn(() => DEFAULT_FILTERS),
        getActivityAndFilter: jest.fn().mockResolvedValue(undefined),
        refreshActivityHead: jest.fn().mockResolvedValue(undefined),
        loadMoreActivity: jest.fn(),
        hasLoadedForFilters: jest.fn(() => true),
        fetchAllFilteredActivityForExport: jest.fn(),
        ...overrides
    });

    const paginationBaseProps = () => ({
        navigation: {
            addListener: jest.fn(() => jest.fn()),
            navigate: jest.fn()
        } as any,
        FiatStore: {} as any,
        PosStore: { recordPayment: jest.fn() } as any,
        SettingsStore: {
            implementation: 'lnd',
            settings: { locale: 'en', fiat: 'USD' }
        } as any,
        SwapStore: {} as any,
        ChannelsStore: { enrichedChannels: [] } as any,
        NodeInfoStore: { testnet: false } as any,
        SpliceStore: {} as any,
        route: { params: {} } as any
    });

    it('renders a Load more footer button when hasMore is true without errors', async () => {
        const loadMoreActivity = jest.fn();
        await render(
            <Activity
                {...paginationBaseProps()}
                ActivityStore={makePaginationStore({ loadMoreActivity }) as any}
            />
        );
        await waitFor(() =>
            expect(screen.getByText('views.Activity.loadMore')).toBeTruthy()
        );
        await fireEvent.press(screen.getByText('views.Activity.loadMore'));
        expect(loadMoreActivity).toHaveBeenCalledWith('en');
    });

    it('renders Retry in the footer when loadMoreError is true', async () => {
        await render(
            <Activity
                {...paginationBaseProps()}
                ActivityStore={
                    makePaginationStore({ loadMoreError: true }) as any
                }
            />
        );
        await waitFor(() =>
            expect(screen.getByText('general.retry')).toBeTruthy()
        );
    });

    it('labels the empty-list pagination button Load more when nothing failed', async () => {
        await render(
            <Activity
                {...paginationBaseProps()}
                ActivityStore={
                    makePaginationStore({
                        filteredActivity: [],
                        displayedActivity: [],
                        loadMoreError: false
                    }) as any
                }
            />
        );
        await waitFor(() =>
            expect(screen.getByText('views.Activity.loadMore')).toBeTruthy()
        );
    });

    it('merges a fresh head on focus when filters have not changed and reloads when they have', async () => {
        let onFocus: (() => Promise<void>) | undefined;
        const getActivityAndFilter = jest.fn().mockResolvedValue(undefined);
        const refreshActivityHead = jest.fn().mockResolvedValue(undefined);
        const hasLoadedForFilters = jest.fn(() => true);
        const ActivityStore = {
            filters: DEFAULT_FILTERS,
            filteredActivity: [],
            displayedActivity: [],
            hasMore: false,
            loadingMore: false,
            loadMoreError: false,
            getFilters: jest.fn().mockResolvedValue(DEFAULT_FILTERS),
            getEffectiveFilters: jest.fn(() => DEFAULT_FILTERS),
            getActivityAndFilter,
            refreshActivityHead,
            loadMoreActivity: jest.fn(),
            hasLoadedForFilters,
            fetchAllFilteredActivityForExport: jest.fn()
        };

        await render(
            <Activity
                navigation={
                    {
                        addListener: jest.fn((event, cb) => {
                            if (event === 'focus') onFocus = cb;
                            return jest.fn();
                        }),
                        navigate: jest.fn()
                    } as any
                }
                ActivityStore={ActivityStore as any}
                FiatStore={{} as any}
                PosStore={{ recordPayment: jest.fn() } as any}
                SettingsStore={
                    {
                        implementation: 'lnd',
                        settings: { locale: 'en', fiat: 'USD' }
                    } as any
                }
                SwapStore={{} as any}
                ChannelsStore={{ enrichedChannels: [] } as any}
                NodeInfoStore={{ testnet: false } as any}
                SpliceStore={{} as any}
                route={{ params: {} } as any}
            />
        );
        await waitFor(() =>
            expect(getActivityAndFilter).toHaveBeenCalledTimes(1)
        );

        await act(async () => {
            await onFocus?.();
        });
        expect(getActivityAndFilter).toHaveBeenCalledTimes(1);
        expect(refreshActivityHead).toHaveBeenCalledWith('en');

        hasLoadedForFilters.mockReturnValue(false);
        await act(async () => {
            await onFocus?.();
        });
        expect(getActivityAndFilter).toHaveBeenCalledTimes(2);
    });
});

describe('Activity image cache on focus', () => {
    beforeEach(() => {
        mockActivityListItem.mockClear();
    });

    it('prunes cached misses on focus while keeping cached hits', async () => {
        let onFocus: (() => Promise<void>) | undefined;
        const navigation = {
            addListener: jest.fn((event: string, cb: () => Promise<void>) => {
                if (event === 'focus') onFocus = cb;
                return jest.fn();
            }),
            navigate: jest.fn()
        };
        const makeProps = (displayedActivity: any[]) => ({
            navigation: navigation as any,
            ActivityStore: {
                filters: DEFAULT_FILTERS,
                filteredActivity: displayedActivity,
                displayedActivity,
                getFilters: jest.fn().mockResolvedValue(DEFAULT_FILTERS),
                getEffectiveFilters: jest.fn(() => DEFAULT_FILTERS),
                getActivityAndFilter: jest.fn().mockResolvedValue(undefined)
            } as any,
            FiatStore: {} as any,
            PosStore: { recordPayment: jest.fn() } as any,
            SettingsStore: {
                implementation: 'ldk-node',
                settings: { locale: 'en', fiat: 'USD' }
            } as any,
            SwapStore: {} as any,
            ChannelsStore: { enrichedChannels: [] } as any,
            NodeInfoStore: { testnet: false } as any,
            SpliceStore: {} as any,
            route: { params: {} } as any
        });

        const item = { model: 'Payment' };
        const renderer = await render(<Activity {...makeProps([item])} />);
        await waitFor(() => expect(onFocus).toBeDefined());
        await waitFor(() =>
            expect(screen.queryByText(/^filter:/)).not.toBeNull()
        );

        const initialCache =
            mockActivityListItem.mock.calls[
                mockActivityListItem.mock.calls.length - 1
            ][0].imageCache;
        initialCache.set('hit', {
            status: 'hit',
            promise: Promise.resolve({ ok: true, transaction: {} })
        });
        initialCache.set('miss', {
            status: 'miss',
            promise: Promise.resolve({ ok: true, transaction: undefined })
        });

        await act(async () => {
            await onFocus!();
        });
        await renderer.rerender(<Activity {...makeProps([item])} />);

        const lastCall =
            mockActivityListItem.mock.calls[
                mockActivityListItem.mock.calls.length - 1
            ][0];
        expect(lastCall.imageCache).not.toBe(initialCache);
        expect(lastCall.imageCache.has('hit')).toBe(true);
        expect(lastCall.imageCache.has('miss')).toBe(false);
    });
});
