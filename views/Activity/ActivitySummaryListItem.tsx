import * as React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Icon, ListItem } from '@rneui/themed';
import { observer } from 'mobx-react';

import Amount from '../../components/Amount';
import ActivityListItem, { Order } from './ActivityListItem';

import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';
import PrivacyUtils from '../../utils/PrivacyUtils';
import {
    ActivitySummaryItem,
    formatDestinationPubkey
} from '../../utils/ActivitySummaryUtils';

import SwapStore from '../../stores/SwapStore';
import SpliceStore from '../../stores/SpliceStore';

export interface ActivitySummaryListItemProps {
    item: ActivitySummaryItem;
    expanded: boolean;
    onToggleExpand: (id: string) => void;
    onItemPress: (item: any) => void;
    selectedPaymentForOrder?: any;
    order?: Order;
    swapStore: SwapStore;
    spliceStore?: SpliceStore;
}

const getSummaryTitle = (item: ActivitySummaryItem): string => {
    const memoText = item.memo
        ? PrivacyUtils.sensitiveValue({
              input: item.memo,
              condenseAtLength: 80
          })?.toString()
        : undefined;
    const destText = item.destination
        ? formatDestinationPubkey(item.destination)
        : undefined;

    if (memoText && destText) return `${memoText} (${destText})`;
    if (memoText) return memoText;
    if (destText) return destText;
    return item.direction === 'sent'
        ? localeString('views.ActivitySummary.sentSummary')
        : localeString('views.ActivitySummary.receivedSummary');
};

const ActivitySummaryListItem = observer(
    ({
        item,
        expanded,
        onToggleExpand,
        onItemPress,
        selectedPaymentForOrder,
        order,
        swapStore,
        spliceStore
    }: ActivitySummaryListItemProps) => {
        const amountColor = item.direction === 'sent' ? 'warning' : 'success';
        const title = getSummaryTitle(item);
        const subtitle =
            item.count === 1
                ? localeString('views.ActivitySummary.subtitleSingle', {
                      interval: item.bucketLabel
                  })
                : localeString('views.ActivitySummary.subtitle', {
                      count: item.count,
                      interval: item.bucketLabel
                  });

        return (
            <View>
                <ListItem
                    containerStyle={{
                        borderBottomWidth: 0,
                        backgroundColor: 'transparent'
                    }}
                    onPress={() => onToggleExpand(item.id)}
                >
                    <ListItem.Content>
                        <View style={styles.row}>
                            <View style={styles.titleContainer}>
                                <Icon
                                    name={
                                        expanded
                                            ? 'chevron-down'
                                            : 'chevron-right'
                                    }
                                    type="feather"
                                    size={16}
                                    color={themeColor('secondaryText')}
                                    style={styles.chevron}
                                />
                                <ListItem.Title
                                    numberOfLines={1}
                                    style={{
                                        ...styles.title,
                                        color: themeColor('text')
                                    }}
                                >
                                    {title}
                                </ListItem.Title>
                            </View>

                            <View style={styles.amountContainer}>
                                <Amount
                                    sats={item.signedAmountSats}
                                    sensitive
                                    color={amountColor}
                                />
                                {item.totalFeeSats > 0 && (
                                    <>
                                        <Text
                                            style={{
                                                color: themeColor('text'),
                                                fontSize: 16
                                            }}
                                        >
                                            +
                                        </Text>
                                        <Amount
                                            sats={item.totalFeeSats}
                                            sensitive
                                            color={amountColor}
                                            fee
                                            roundAmount
                                        />
                                    </>
                                )}
                            </View>
                        </View>

                        <View style={styles.row}>
                            <ListItem.Subtitle
                                style={{
                                    ...styles.subtitle,
                                    color: themeColor('secondaryText')
                                }}
                            >
                                {subtitle}
                            </ListItem.Subtitle>
                        </View>
                    </ListItem.Content>
                </ListItem>

                {expanded && (
                    <View
                        style={{
                            ...styles.expandedContainer,
                            borderLeftColor: themeColor('separator')
                        }}
                    >
                        {item.items.map((child, idx) => (
                            <ActivityListItem
                                key={`${item.id}-${idx}`}
                                item={child}
                                selectedPaymentForOrder={
                                    selectedPaymentForOrder
                                }
                                onItemPress={onItemPress}
                                order={order}
                                swapStore={swapStore}
                                spliceStore={spliceStore}
                            />
                        ))}
                    </View>
                )}
            </View>
        );
    }
);

const styles = StyleSheet.create({
    row: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between'
    },
    titleContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        flex: 1,
        marginRight: 8
    },
    chevron: {
        marginRight: 6
    },
    title: {
        fontWeight: '600',
        fontFamily: 'Roboto-Regular',
        flexShrink: 1
    },
    amountContainer: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: 5,
        justifyContent: 'flex-end'
    },
    subtitle: {
        fontFamily: 'Roboto-Regular',
        marginLeft: 22,
        marginTop: 2
    },
    expandedContainer: {
        marginLeft: 18,
        borderLeftWidth: 2,
        paddingLeft: 4
    }
});

export default ActivitySummaryListItem;
