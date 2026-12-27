import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Channel from '../models/Channel';
import { LSPOrderState } from '../models/LSP';
import Splice from '../models/Splice';
import { localeString } from './LocaleUtils';
import UrlUtils from './UrlUtils';

export interface ActivityNavigationContext {
    navigation: NativeStackNavigationProp<any, any>;
    channels?: Channel[];
    testnet?: boolean;
}

export function navigateToActivityItem(
    item: any,
    { navigation, channels = [], testnet = false }: ActivityNavigationContext
): void {
    if (!item) return;

    if (item.model === localeString('views.Swaps.title')) {
        navigation.navigate('SwapDetails', {
            swapData: item,
            keys: item.keys,
            endpoint: item.endpoint,
            invoice: item.invoice
        });
        return;
    }

    if (item instanceof Splice) {
        // LDK names the channel by user_channel_id, Core Lightning by
        // its channel id
        const channel = channels.find((c) =>
            item.userChannelId
                ? c.user_channel_id === item.userChannelId
                : c.chan_id === item.channelId
        );
        if (channel) {
            navigation.navigate('Channel', { channel });
        } else {
            UrlUtils.goToBlockExplorerTXID(item.txid, testnet);
        }
        return;
    }

    if (item.model === 'LSPS1Order') {
        const orderShouldUpdate =
            item.state === LSPOrderState.FAILED ||
            item.state === LSPOrderState.COMPLETED;
        navigation.navigate('LSPS1Order', {
            orderId: item.id,
            orderShouldUpdate
        });
        return;
    }

    if (item.model === 'LSPS7Order') {
        const orderShouldUpdate =
            item.state === LSPOrderState.FAILED ||
            item.state === LSPOrderState.COMPLETED;
        navigation.navigate('LSPS7Order', {
            orderId: item.id,
            orderShouldUpdate
        });
        return;
    }

    if (item.model === localeString('views.Invoice.title')) {
        navigation.navigate('Invoice', { invoice: item });
        return;
    }
    if (item.model === localeString('views.Cashu.CashuInvoice.title')) {
        navigation.navigate('CashuInvoice', { invoice: item });
        return;
    }
    if (item.model === localeString('views.Cashu.CashuPayment.title')) {
        navigation.navigate('CashuPayment', { payment: item });
        return;
    }
    if (item.model === localeString('cashu.token')) {
        navigation.navigate('CashuToken', { decoded: item });
        return;
    }
    if (item.model === localeString('general.transaction')) {
        navigation.navigate('Transaction', { transaction: item });
        return;
    }
    if (item.model === localeString('views.Payment.title')) {
        navigation.navigate('Payment', { payment: item });
    }
}
