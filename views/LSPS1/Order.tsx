import React from 'react';
import { View, ScrollView } from 'react-native';
import { reaction } from 'mobx';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Screen from '../../components/Screen';
import Header from '../../components/Header';
import { WarningMessage } from '../../components/SuccessErrorMessage';
import LoadingIndicator from '../../components/LoadingIndicator';

import { themeColor } from '../../utils/ThemeUtils';
import BackendUtils from '../../utils/BackendUtils';
import { localeString } from '../../utils/LocaleUtils';

import Storage from '../../storage';

import LSPStore, { LSPS_ORDERS_KEY } from '../../stores/LSPStore';
import SettingsStore from '../../stores/SettingsStore';
import InvoicesStore from '../../stores/InvoicesStore';
import NodeInfoStore from '../../stores/NodeInfoStore';
import LSPS1OrderResponse from './OrderResponse';

import { isResponseForOrder, LSPOrderState } from '../../models/LSP';

interface OrderProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: Route<'LSPS1Order', { orderId: string; orderShouldUpdate: boolean }>;
    LSPStore: LSPStore;
    SettingsStore: SettingsStore;
    InvoicesStore: InvoicesStore;
    NodeInfoStore: NodeInfoStore;
}

interface OrdersState {
    loading: boolean;
    order: any;
    fetchOldOrder: boolean;
    oldOrderReason: string;
}

@inject('LSPStore', 'SettingsStore', 'InvoicesStore', 'NodeInfoStore')
@observer
export default class LSPS1Order extends React.Component<
    OrderProps,
    OrdersState
> {
    private isUnmounted = false;
    private replyReceived = false;
    private replyDisposer: (() => void) | null = null;

    constructor(props: OrderProps) {
        super(props);
        this.state = {
            loading: true,
            order: null,
            fetchOldOrder: false,
            oldOrderReason: ''
        };
    }

    async componentDidMount() {
        const { LSPStore, route } = this.props;
        let temporaryOrder: any;
        const id = route.params?.orderId;

        console.log('Looking for order in storage...');
        Storage.getItem(LSPS_ORDERS_KEY)
            .then((responseArrayString) => {
                if (this.isUnmounted) return;
                if (responseArrayString) {
                    const responseArray = JSON.parse(responseArrayString);
                    const order = responseArray.find((response: any) => {
                        const decodedResponse = JSON.parse(response);
                        const result =
                            decodedResponse?.order?.result ||
                            decodedResponse?.order;
                        return result?.order_id === id;
                    });
                    if (order) {
                        const parsedOrder = JSON.parse(order);
                        temporaryOrder = parsedOrder;
                        console.log('Order found in storage->', temporaryOrder);

                        this.setState({
                            loading: false,
                            order: temporaryOrder?.order
                        });

                        // an error left by an earlier request is not this
                        // order's, and hardware back skips onBack
                        LSPStore.error = false;
                        LSPStore.error_msg = '';

                        this.watchForReply();

                        let request: Promise<any> | undefined;
                        if (temporaryOrder?.native) {
                            // Native LSPS1 order
                            request = LSPStore.lsps1GetOrderNative(id);
                        } else if (BackendUtils.supportsLSPS1rest()) {
                            request = LSPStore.lsps1GetOrderREST(
                                id,
                                temporaryOrder?.endpoint
                            );
                        } else if (BackendUtils.supportsLSPScustomMessage()) {
                            request = LSPStore.lsps1GetOrderCustomMessage(
                                id,
                                temporaryOrder?.peer
                            );
                        }

                        const returnsReply =
                            temporaryOrder?.native ||
                            BackendUtils.supportsLSPS1rest();
                        request?.then(
                            (reply: any) =>
                                this.handleRequestSettled(
                                    false,
                                    reply,
                                    returnsReply
                                ),
                            () => this.handleRequestSettled(true)
                        );
                    } else {
                        console.log('Order not found in encrypted storage.');
                    }
                } else {
                    console.log(
                        'No saved responses found in encrypted storage.'
                    );
                }
            })
            .catch((error) => {
                console.error(
                    'Error retrieving saved responses from encrypted storage:',
                    error
                );
            });
    }

    componentWillUnmount() {
        this.isUnmounted = true;
        this.replyDisposer?.();
    }

    // Shows this order's reply, and stores it once the order is finished.
    // Returns false for anything else.
    private applyReply = (orderData: any): boolean => {
        const { LSPStore, route } = this.props;
        // every get_order caller writes to the shared slot, so it can hold
        // another order's reply
        if (!isResponseForOrder(orderData, route.params?.orderId)) return false;
        const result = orderData?.result || orderData;
        this.replyReceived = true;
        this.setState({ order: orderData, fetchOldOrder: false });
        console.log('Latest Order state fetched!');
        if (
            (result.order_state === LSPOrderState.COMPLETED ||
                result.order_state === LSPOrderState.FAILED) &&
            !route.params?.orderShouldUpdate
        ) {
            LSPStore.updateOrderInStorage(orderData);
        }
        return true;
    };

    // Applies this order's reply whenever the store receives it, including
    // one that lands after the request timed out.
    private watchForReply = () => {
        const { LSPStore } = this.props;
        this.replyDisposer = reaction(
            () => LSPStore.getOrderResponse,
            (orderData) => this.applyReply(orderData)
        );
    };

    // The stored order stays on screen when the request failed or rejected
    private handleRequestSettled = (
        rejected = false,
        reply?: any,
        returnsReply = false
    ) => {
        const { LSPStore } = this.props;
        if (this.isUnmounted || this.replyReceived) return;
        // the REST and LDK Node requests resolve with their own reply, which
        // a newer get_order keeps out of the slot
        if (this.applyReply(reply)) return;
        // a REST or native request resolves without a reply only when it
        // failed, and a newer get_order keeps that error out of the store
        const failed = returnsReply && !reply;
        if (rejected || failed || LSPStore.error) {
            // a rejection ran no store error path, so error_msg is not its
            // own, and an error reply can come without a message
            this.setState({
                fetchOldOrder: true,
                oldOrderReason:
                    (!rejected && LSPStore.error_msg) ||
                    localeString('general.error')
            });
            console.log('Old Order state fetched!');
        }
    };

    render() {
        const { navigation, LSPStore } = this.props;
        const { loading, order, fetchOldOrder, oldOrderReason } = this.state;
        const result = order?.result || order;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.LSPS1.type'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        <View
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center'
                            }}
                        >
                            {LSPStore.loadingLSPS1 && (
                                <LoadingIndicator size={30} />
                            )}
                        </View>
                    }
                    onBack={() => {
                        LSPStore.getOrderResponse = {};
                        LSPStore.error = false;
                        LSPStore.error_msg = '';
                        this.setState({ fetchOldOrder: false });
                    }}
                    navigation={navigation}
                />
                {loading ? (
                    <LoadingIndicator />
                ) : (
                    <ScrollView>
                        {fetchOldOrder && (
                            <View style={{ paddingHorizontal: 20 }}>
                                <WarningMessage
                                    message={`${oldOrderReason}: ${localeString(
                                        'views.LSPS1.showingPreviousState'
                                    )}`}
                                />
                            </View>
                        )}
                        {order && Object.keys(order).length > 0 ? (
                            <LSPS1OrderResponse
                                orderResponse={result}
                                orderView={true}
                                navigation={navigation}
                            />
                        ) : (
                            <></>
                        )}
                    </ScrollView>
                )}
            </Screen>
        );
    }
}
