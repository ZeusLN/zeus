jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`,
    isLightTheme: () => false
}));
jest.mock('../utils/ActivityNavigationUtils', () => ({
    navigateToActivityItem: jest.fn()
}));
jest.mock('../views/Activity/ActivityListItem', () => {
    const { Pressable, Text } = require('react-native');
    return ({ item, onItemPress }: any) => (
        <Pressable role="button" onPress={() => onItemPress(item)}>
            <Text>{item.label}</Text>
        </Pressable>
    );
});
jest.mock('./Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress }: any) => (
        <Pressable role="button" onPress={onPress}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('./LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../assets/images/SVG/Caret Right.svg', () => 'CaretRight');

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import RecentActivityPreview from './RecentActivityPreview';
import { navigateToActivityItem } from '../utils/ActivityNavigationUtils';

beforeEach(() => {
    jest.clearAllMocks();
});

const renderPreview = ({
    recentActivity = [],
    recentActivityLoading = false,
    recentActivityError = false,
    lightningBalance = 50_000,
    totalBlockchainBalance = 80_000
}: {
    recentActivity?: any[];
    recentActivityLoading?: boolean;
    recentActivityError?: boolean;
    lightningBalance?: number;
    totalBlockchainBalance?: number;
} = {}) => {
    const navigation = { navigate: jest.fn() };
    const onRefresh = jest.fn();
    const getRecentActivity = jest.fn();
    return render(
        <RecentActivityPreview
            {...({
                navigation,
                onRefresh,
                ActivityStore: {
                    recentActivity,
                    recentActivityLoading,
                    recentActivityError,
                    getRecentActivity
                },
                BalanceStore: {
                    lightningBalance,
                    totalBlockchainBalance
                },
                ChannelsStore: { enrichedChannels: [] },
                NodeInfoStore: { testnet: false },
                SettingsStore: { settings: { locale: 'en' } },
                SwapStore: {},
                SpliceStore: {}
            } as any)}
        />
    ).then(() => ({ navigation, onRefresh, getRecentActivity }));
};

describe('RecentActivityPreview', () => {
    it('renders recent activity rows and navigates on item or View all press', async () => {
        const items = [
            { label: 'Payment 1' },
            { label: 'Invoice 2' },
            { label: 'Tx 3' }
        ];
        const { navigation } = await renderPreview({ recentActivity: items });

        expect(screen.getByText('Payment 1')).toBeOnTheScreen();
        expect(screen.getByText('Invoice 2')).toBeOnTheScreen();
        expect(screen.getByText('Tx 3')).toBeOnTheScreen();

        await fireEvent.press(screen.getByText('Payment 1'));
        expect(navigateToActivityItem).toHaveBeenCalledWith(items[0], {
            navigation,
            channels: [],
            testnet: false
        });

        await fireEvent.press(
            screen.getByText('components.RecentActivityPreview.viewAll')
        );
        expect(navigation.navigate).toHaveBeenCalledWith('Activity', {
            animation: 'slide_from_bottom'
        });
    });

    it('shows a loading indicator while initial recent activity is loading', async () => {
        await renderPreview({ recentActivityLoading: true });

        expect(
            screen.container.queryAll((n) => n.type === 'LoadingIndicator')
        ).toHaveLength(1);
    });

    it('shows an empty state when there is no recent activity', async () => {
        await renderPreview();

        expect(screen.getByText('views.Activity.noActivity')).toBeOnTheScreen();
    });

    it('shows an error message with retry when loading failed with no items', async () => {
        const { getRecentActivity } = await renderPreview({
            recentActivityError: true
        });

        expect(
            screen.getByText('components.RecentActivityPreview.error')
        ).toBeOnTheScreen();

        await fireEvent.press(screen.getByText('general.retry'));
        expect(getRecentActivity).toHaveBeenCalledWith('en');
    });

    it('offers to move on-chain funds to Lightning when Lightning balance is 0', async () => {
        const { navigation } = await renderPreview({
            lightningBalance: 0,
            totalBlockchainBalance: 50_000
        });

        await fireEvent.press(
            screen.getByText('components.LayerBalances.moveFundsToLn')
        );
        expect(navigation.navigate).toHaveBeenCalledWith('OpenChannel');
    });
});
