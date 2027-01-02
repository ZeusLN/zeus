import * as React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ListItem } from '@rneui/themed';
import { observer } from 'mobx-react';

import Amount from '../../components/Amount';
import ActivityIcon, { ActivityImageCache } from './ActivityIcon';

import ZapIcon from '../../components/ZapIcon';

import {
    getRightTitleTheme,
    getTransactionSubtitle
} from '../../utils/ActivityUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';
import PrivacyUtils from '../../utils/PrivacyUtils';
import { formatSpliceConfirmations } from '../../utils/SpliceUtils';

import SpliceStore from '../../stores/SpliceStore';
import SwapStore from '../../stores/SwapStore';

import Invoice from '../../models/Invoice';
import CashuInvoice from '../../models/CashuInvoice';
import CashuPayment from '../../models/CashuPayment';
import CashuToken from '../../models/CashuToken';
import Splice from '../../models/Splice';

import { SwapType } from '../../models/Swap';

export interface OrderItem {
    id: string;
    total_money: {
        amount: number;
    };
}

export interface Order {
    item: OrderItem;
}

export interface ActivityListItemProps {
    item: any;
    selectedPaymentForOrder?: any;
    onItemPress: (item: any) => void;
    order?: Order;
    swapStore: SwapStore;
    spliceStore?: SpliceStore;
    imageCache: ActivityImageCache;
}

const ActivityListItem = observer(
    ({
        item,
        selectedPaymentForOrder,
        onItemPress,
        order,
        swapStore,
        spliceStore,
        imageCache
    }: ActivityListItemProps) => {
        const note = item.getNote;
        const amountColor = getRightTitleTheme(item);
        let displayName = item.model;
        let subTitle = item.model;

        if (item instanceof Invoice) {
            displayName = item.isPaid
                ? item.is_amp
                    ? localeString('views.Activity.youReceivedAmp')
                    : localeString('views.Activity.youReceived')
                : item.isExpired
                ? localeString('views.Activity.expiredRequested')
                : item.is_amp
                ? localeString('views.Activity.requestedPaymentAmp')
                : localeString('views.Activity.requestedPayment');
            const keysendMessageOrMemo = item.getKeysendMessageOrMemo;
            subTitle = (
                <Text>
                    {item.isZap && (
                        <>
                            <ZapIcon />{' '}
                        </>
                    )}
                    {item.isZap
                        ? localeString('general.zap')
                        : item.isPaid
                        ? localeString('general.lightning')
                        : localeString('views.PaymentRequest.title')}
                    {keysendMessageOrMemo ? ': ' : ''}
                    {keysendMessageOrMemo ? (
                        <Text style={{ fontStyle: 'italic' }}>
                            {PrivacyUtils.sensitiveValue({
                                input: keysendMessageOrMemo,
                                condenseAtLength: 100
                            })?.toString()}
                        </Text>
                    ) : (
                        ''
                    )}
                </Text>
            );
        } else if (item instanceof CashuToken) {
            displayName = item.pendingClaim
                ? localeString('cashu.offlinePending.title')
                : item.received
                ? localeString('views.Activity.youReceived')
                : item.spent
                ? localeString('views.Activity.youSent')
                : localeString('general.unspent');
            const memo = item.getMemo;
            subTitle = (
                <Text>
                    {localeString('cashu.token')}
                    {memo ? ': ' : ''}
                    {memo ? (
                        <Text style={{ fontStyle: 'italic' }}>
                            {PrivacyUtils.sensitiveValue({
                                input: memo,
                                condenseAtLength: 100
                            })?.toString()}
                        </Text>
                    ) : (
                        ''
                    )}
                </Text>
            );
        } else if (item instanceof CashuInvoice) {
            displayName = item.isPaid
                ? localeString('views.Activity.youReceived')
                : item.isExpired
                ? localeString('views.Activity.expiredRequested')
                : localeString('views.Activity.requestedPayment');
            const memo = item.getMemo;
            subTitle = (
                <Text>
                    {item.isPaid
                        ? localeString('general.cashu')
                        : localeString('views.Cashu.CashuInvoice.title')}
                    {memo ? ': ' : ''}
                    {memo ? (
                        <Text style={{ fontStyle: 'italic' }}>
                            {PrivacyUtils.sensitiveValue({
                                input: memo,
                                condenseAtLength: 100
                            })?.toString()}
                        </Text>
                    ) : (
                        ''
                    )}
                </Text>
            );
        } else if (item instanceof CashuPayment) {
            displayName = item.isFailed
                ? localeString('views.Cashu.CashuPayment.failedPayment')
                : item.isInTransit
                ? localeString('views.Cashu.CashuPayment.inTransitPayment')
                : localeString('views.Activity.youSent');
            const keysendMessageOrMemo = item.getKeysendMessageOrMemo;
            subTitle = (
                <Text>
                    {localeString('general.cashu')}
                    {keysendMessageOrMemo ? ': ' : ''}
                    {keysendMessageOrMemo ? (
                        <Text style={{ fontStyle: 'italic' }}>
                            {PrivacyUtils.sensitiveValue({
                                input: keysendMessageOrMemo,
                                condenseAtLength: 100
                            })?.toString()}
                        </Text>
                    ) : (
                        ''
                    )}
                </Text>
            );
        } else if (item.model === localeString('views.Payment.title')) {
            displayName = item.isFailed
                ? localeString('views.Payment.failedPayment')
                : item.isInTransit
                ? localeString('views.Payment.inTransitPayment')
                : localeString('views.Activity.youSent');
            const keysendMessageOrMemo = item.getKeysendMessageOrMemo;
            subTitle = (
                <Text>
                    {localeString('general.lightning')}
                    {keysendMessageOrMemo ? ': ' : ''}
                    {keysendMessageOrMemo ? (
                        <Text style={{ fontStyle: 'italic' }}>
                            {PrivacyUtils.sensitiveValue({
                                input: keysendMessageOrMemo,
                                condenseAtLength: 100
                            })?.toString()}
                        </Text>
                    ) : (
                        ''
                    )}
                </Text>
            );
        } else if (item.model === localeString('general.transaction')) {
            displayName =
                item.getAmount == 0
                    ? localeString('views.Activity.channelOperation')
                    : !item.getAmount.toString().includes('-')
                    ? localeString('views.Activity.youReceived')
                    : localeString('views.Activity.youSent');
            subTitle = getTransactionSubtitle(item);
        } else if (item.model === localeString('views.Swaps.title')) {
            displayName =
                item.type === SwapType.Submarine
                    ? localeString('views.Swaps.submarine')
                    : localeString('views.Swaps.reverse');
            subTitle = (
                <Text>
                    {item?.imported
                        ? `${localeString('views.Swaps.SwapsPane.imported')}: `
                        : ''}
                    {item.type === SwapType.Submarine
                        ? `${localeString('general.onchain')} → ${localeString(
                              'general.lightning'
                          )}  🔗 → ⚡`
                        : `${localeString(
                              'general.lightning'
                          )} → ${localeString('general.onchain')}  ⚡ → 🔗`}
                    {item?.status && (
                        <>
                            {'\n'}
                            {`${localeString(
                                'general.status'
                            )}: ${swapStore.formatStatus(item.status)}`}
                        </>
                    )}
                </Text>
            );
        } else if (item instanceof Splice) {
            const direction = item.getDirection;
            const confirmations = item.isPending
                ? spliceStore?.getSpliceConfirmations(item)
                : null;
            displayName =
                item.initiator === 'remote'
                    ? localeString('views.Splice.activityPeer')
                    : direction === 'out'
                    ? localeString('views.Splice.activityOut')
                    : localeString('views.Splice.activityIn');
            subTitle = (
                <Text>
                    {direction === 'out'
                        ? `${localeString(
                              'general.lightning'
                          )} → ${localeString('general.onchain')}  ⚡ → 🔗`
                        : direction === 'in'
                        ? `${localeString('general.onchain')} → ${localeString(
                              'general.lightning'
                          )}  🔗 → ⚡`
                        : localeString('general.lightning')}
                    {'\n'}
                    {`${localeString('general.status')}: ${
                        !item.isPending
                            ? localeString('views.Splice.completed')
                            : confirmations
                            ? formatSpliceConfirmations(confirmations)
                            : localeString('views.Splice.waitingToConfirm')
                    }`}
                </Text>
            );
        } else if (item.model === 'LSPS1Order') {
            displayName = localeString('views.LSPS1.type');
            // a stored order can have no order_state, and one stored by an
            // older version can have a non-string one
            subTitle = `${localeString('general.state')}: ${String(
                item.state ?? ''
            )
                .toLowerCase()
                .replace(/^\w/, (c: string) => c.toUpperCase())}`;
        } else if (item.model === 'LSPS7Order') {
            displayName = localeString('views.LSPS7.type');
            subTitle = `${localeString('general.state')}: ${String(
                item.state ?? ''
            )
                .toLowerCase()
                .replace(/^\w/, (c: string) => c.toUpperCase())}`;
        }

        return (
            <ListItem
                containerStyle={{
                    borderBottomWidth: 0,
                    backgroundColor: 'transparent'
                }}
                onPress={() => onItemPress(item)}
            >
                <ActivityIcon
                    item={item}
                    imageCache={imageCache}
                    colorTheme={amountColor}
                />
                <ListItem.Content>
                    <View style={styles.row}>
                        <ListItem.Title
                            style={{
                                ...styles.leftCell,
                                fontWeight: '600',
                                color:
                                    item === selectedPaymentForOrder
                                        ? themeColor('highlight')
                                        : themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }}
                        >
                            {displayName}
                        </ListItem.Title>

                        <View
                            style={{
                                ...styles.rightCell,
                                flexDirection: 'row',
                                flexWrap: 'wrap',
                                columnGap: 5,
                                rowGap: -5,
                                justifyContent: 'flex-end'
                            }}
                        >
                            {/* a peer's splice has no amount until its transaction is read */}
                            {!(item instanceof Splice && !item.getAmount) && (
                                <Amount
                                    sats={
                                        item.isReverseSwap
                                            ? swapStore?.getReverseSwapReceiveAmount(
                                                  item.getAmount,
                                                  item.claimMinerFee
                                              )
                                            : item.getAmount
                                    }
                                    sensitive
                                    color={amountColor}
                                />
                            )}
                            {!!item.getFee && item.getFee != 0 && (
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
                                        sats={item.getFee}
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
                            right
                            style={{
                                ...styles.leftCell,
                                color:
                                    item === selectedPaymentForOrder
                                        ? themeColor('highlight')
                                        : themeColor('secondaryText'),
                                fontFamily: 'Roboto-Regular'
                            }}
                        >
                            {subTitle}
                        </ListItem.Subtitle>

                        <ListItem.Subtitle
                            style={{
                                ...styles.rightCell,
                                color: themeColor('secondaryText'),
                                fontFamily: 'Roboto-Regular'
                            }}
                        >
                            {order
                                ? item.getDisplayTimeOrder
                                : item.getDisplayTimeShort}
                        </ListItem.Subtitle>
                    </View>

                    {!item.invreq_id &&
                        !item.isPaid &&
                        !item.isExpired &&
                        item.formattedTimeUntilExpiry && (
                            <View style={styles.row}>
                                <ListItem.Subtitle
                                    style={{
                                        ...styles.leftCell,
                                        color:
                                            item === selectedPaymentForOrder
                                                ? themeColor('highlight')
                                                : themeColor('secondaryText'),
                                        fontFamily: 'Lato-Regular'
                                    }}
                                >
                                    {localeString('views.Invoice.expiration')}
                                </ListItem.Subtitle>

                                <ListItem.Subtitle
                                    style={{
                                        ...styles.rightCell,
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Lato-Regular'
                                    }}
                                >
                                    <Text textBreakStrategy="highQuality">
                                        {item.formattedTimeUntilExpiry}
                                    </Text>
                                </ListItem.Subtitle>
                            </View>
                        )}
                    {note && (
                        <View style={styles.row}>
                            <ListItem.Subtitle
                                style={{
                                    ...styles.leftCell,
                                    color: themeColor('text'),
                                    fontFamily: 'Lato-Regular',
                                    flexShrink: 0,
                                    flex: 0,
                                    width: 'auto',
                                    overflow: 'hidden'
                                }}
                                numberOfLines={1}
                            >
                                {localeString('general.note')}
                            </ListItem.Subtitle>

                            <ListItem.Subtitle
                                style={{
                                    ...styles.rightCell,
                                    color: themeColor('secondaryText'),
                                    fontFamily: 'Lato-Regular',
                                    flexWrap: 'wrap',
                                    flexShrink: 1
                                }}
                                ellipsizeMode="tail"
                            >
                                {PrivacyUtils.sensitiveValue({
                                    input: note,
                                    condenseAtLength: 100
                                })?.toString()}
                            </ListItem.Subtitle>
                        </View>
                    )}
                </ListItem.Content>
            </ListItem>
        );
    }
);

export default ActivityListItem;

const styles = StyleSheet.create({
    row: {
        flexDirection: 'row',
        width: '100%',
        justifyContent: 'space-between',
        columnGap: 10
    },
    leftCell: {
        flexGrow: 0,
        flexShrink: 1
    },
    rightCell: {
        flexGrow: 0,
        flexShrink: 1,
        textAlign: 'right'
    }
});
