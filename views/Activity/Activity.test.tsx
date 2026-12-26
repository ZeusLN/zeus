import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';

// The stores arrive as props and the screen's children are stubbed, so the
// test only looks at the filter icon in the header.
jest.mock('../../utils/BackendUtils', () => ({
    watchActivityUpdates: jest.fn()
}));
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ Button: () => null, Icon: () => null }));
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Header', () => {
    const { View } = require('react-native');
    return ({ rightComponent }: any) => <View>{rightComponent}</View>;
});
jest.mock('../../components/LoadingIndicator', () => () => null);
jest.mock('./ActivityListItem', () => () => null);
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

import isEqual from 'lodash/isEqual';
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
        filtersAreDefault: isEqual(effectiveFilters, DEFAULT_FILTERS),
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
