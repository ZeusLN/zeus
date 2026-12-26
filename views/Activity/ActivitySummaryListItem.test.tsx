jest.mock('../../stores/Stores', () => ({
    NotesStore: {
        notes: []
    }
}));

import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';

jest.mock('mobx-react', () => ({
    observer: (component: any) => component
}));

jest.mock('@rneui/themed', () => {
    const { Text, TouchableOpacity, View } = require('react-native');
    const ListItem: any = ({ children, onPress }: any) => (
        <TouchableOpacity testID="summary-row" onPress={onPress}>
            {children}
        </TouchableOpacity>
    );
    ListItem.Content = ({ children }: any) => <View>{children}</View>;
    ListItem.Title = ({ children }: any) => <Text>{children}</Text>;
    ListItem.Subtitle = ({ children }: any) => <Text>{children}</Text>;
    return {
        ListItem,
        Icon: ({ name }: any) => <Text>{name}</Text>
    };
});

jest.mock('../../components/Amount', () => {
    const { Text } = require('react-native');
    return ({ sats, color, fee }: any) => (
        <Text>{fee ? `fee:${sats}:${color}` : `amt:${sats}:${color}`}</Text>
    );
});

jest.mock('./ActivityListItem', () => {
    const { Text, TouchableOpacity } = require('react-native');
    return ({ item, onItemPress }: any) => (
        <TouchableOpacity onPress={() => onItemPress(item)}>
            <Text>{`child:${item.id}`}</Text>
        </TouchableOpacity>
    );
});

jest.mock('../../utils/LocaleUtils', () => ({
    localeString: jest.fn((key: string, params?: Record<string, any>) =>
        params ? `${key}:${JSON.stringify(params)}` : key
    )
}));

jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: jest.fn((key: string) => key)
}));

jest.mock('../../utils/PrivacyUtils', () => ({
    sensitiveValue: ({ input }: any) => input
}));

import ActivitySummaryListItem from './ActivitySummaryListItem';
import { ActivitySummaryItem } from '../../utils/ActivitySummaryUtils';

const sampleSummary: ActivitySummaryItem = {
    model: 'ActivitySummary',
    id: 'sent|day|2026-05-10|m:distributed charge',
    direction: 'sent',
    interval: 'day',
    bucketKey: '2026-05-10',
    bucketStart: 1778371200,
    bucketEnd: 1778457599,
    bucketLabel: '2026-05-10',
    memo: 'Distributed Charge',
    count: 2,
    totalAmountSats: 250,
    signedAmountSats: -250,
    totalFeeSats: 3,
    getTimestamp: 1778420000,
    items: [{ id: 'p1' } as any, { id: 'p2' } as any]
};

describe('ActivitySummaryListItem', () => {
    it('renders signed sent amount, fee, and toggles expansion on press', async () => {
        const onToggleExpand = jest.fn();
        const onItemPress = jest.fn();

        const { getByText, queryByText, getByTestId } = await render(
            <ActivitySummaryListItem
                item={sampleSummary}
                expanded={false}
                onToggleExpand={onToggleExpand}
                onItemPress={onItemPress}
                swapStore={{} as any}
            />
        );

        expect(getByText('Distributed Charge')).toBeTruthy();
        expect(getByText('amt:-250:warning')).toBeTruthy();
        expect(getByText('fee:3:warning')).toBeTruthy();
        expect(queryByText('child:p1')).toBeNull();

        fireEvent.press(getByTestId('summary-row'));
        expect(onToggleExpand).toHaveBeenCalledWith(sampleSummary.id);
    });

    it('renders constituent payments when expanded and forwards item presses', async () => {
        const onItemPress = jest.fn();

        const { getByText } = await render(
            <ActivitySummaryListItem
                item={{
                    ...sampleSummary,
                    direction: 'received',
                    signedAmountSats: 250,
                    totalFeeSats: 0
                }}
                expanded
                onToggleExpand={jest.fn()}
                onItemPress={onItemPress}
                swapStore={{} as any}
            />
        );

        expect(getByText('amt:250:success')).toBeTruthy();
        fireEvent.press(getByText('child:p2'));
        expect(onItemPress).toHaveBeenCalledWith({ id: 'p2' });
    });
});
