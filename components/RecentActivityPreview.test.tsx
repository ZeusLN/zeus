jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../utils/LocaleUtils');
let mockGeneralStyle = 'dark';
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) =>
        key === 'generalStyle' ? mockGeneralStyle : `theme:${key}`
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
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

import RecentActivityPreview from './RecentActivityPreview';
import { navigateToActivityItem } from '../utils/ActivityNavigationUtils';

beforeEach(() => {
    jest.clearAllMocks();
    mockGeneralStyle = 'dark';
});

const renderPreview = ({
    recentActivity = [],
    recentActivityLoading = false,
    recentActivityError = false,
    lightningBalance = 50_000,
    totalBlockchainBalance = 80_000,
    withOnRefresh = true
}: {
    recentActivity?: any[];
    recentActivityLoading?: boolean;
    recentActivityError?: boolean;
    lightningBalance?: number;
    totalBlockchainBalance?: number;
    withOnRefresh?: boolean;
} = {}) => {
    const navigation = { navigate: jest.fn() };
    const onRefresh = withOnRefresh ? jest.fn() : undefined;
    const getRecentActivity = jest.fn().mockResolvedValue([]);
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
    ).then((result) => ({
        ...result,
        navigation,
        onRefresh,
        getRecentActivity
    }));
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

    it('delegates pull-to-refresh to onRefresh without triggering a duplicate getRecentActivity call', async () => {
        const { onRefresh, getRecentActivity } = await renderPreview();
        const scrollView = screen.container.queryAll(
            (n) => n.type === 'RCTScrollView'
        )[0];

        scrollView.props.refreshControl.props.onRefresh();

        expect(onRefresh).toHaveBeenCalledTimes(1);
        expect(getRecentActivity).not.toHaveBeenCalled();
    });

    it('falls back to getRecentActivity on pull-to-refresh when onRefresh is omitted', async () => {
        const { getRecentActivity } = await renderPreview({
            withOnRefresh: false
        });
        const scrollView = screen.container.queryAll(
            (n) => n.type === 'RCTScrollView'
        )[0];

        scrollView.props.refreshControl.props.onRefresh();

        expect(getRecentActivity).toHaveBeenCalledWith('en');
    });

    it('uses light card styling only when generalStyle is light', async () => {
        const cardBackgrounds = () =>
            screen.container
                .queryAll((n) => n.type === 'View')
                .map((n) => StyleSheet.flatten(n.props.style)?.backgroundColor)
                .filter(Boolean);

        mockGeneralStyle = 'dark';
        const { unmount } = await renderPreview();
        expect(cardBackgrounds()).toContain('theme:modalBackground');
        expect(cardBackgrounds()).not.toContain('#FFFFFF');
        await unmount();

        mockGeneralStyle = 'light';
        await renderPreview();
        expect(cardBackgrounds()).toContain('#FFFFFF');
    });
});
