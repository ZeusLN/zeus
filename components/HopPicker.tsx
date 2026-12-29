import * as React from 'react';
import {
    Alert,
    FlatList,
    Platform,
    StyleSheet,
    View,
    Text,
    TouchableOpacity,
    TouchableHighlight,
    ViewStyle
} from 'react-native';
import { SafeAreaView, SafeAreaProvider } from 'react-native-safe-area-context';
import { inject, observer } from 'mobx-react';

import { themeColor } from '../utils/ThemeUtils';
import { localeString } from '../utils/LocaleUtils';
import backendUtils from '../utils/BackendUtils';
import { maxRouteHints, routeHintChannels } from '../utils/RouteHintUtils';

import Button from '../components/Button';
import Modal from '../components/Modal';
import { ChannelItem } from './Channels/ChannelItem';
import ChannelsFilter from './Channels/ChannelsFilter';
import LoadingIndicator from './LoadingIndicator';

import CaretRight from '../assets/images/SVG/Caret Right.svg';

import Channel from '../models/Channel';
import { Status } from '../models/Status';

import ChannelsStore, { ChannelsType } from '../stores/ChannelsStore';
import UnitsStore from '../stores/UnitsStore';

interface ChannelPickerProps {
    title?: string;
    hideTitle?: boolean;
    displayValue?: string;
    onValueChange: (channels: Channel[]) => void;
    onCancel?: () => void;
    ChannelsStore: ChannelsStore;
    UnitsStore: UnitsStore;
    containerStyle?: ViewStyle;
    clearOnTap?: boolean;
    selectionMode?: 'single' | 'multiple';
    selectedChannels?: Channel[];
    onChannelValidation?: (channel: Channel) => boolean; // Optional validation callback
    // Only offer channels the backend can use as invoice route hints
    routeHintsOnly?: boolean;
}

interface ChannelPickerState {
    selectedChannels: Channel[];
    // the selection as of the last confirm, restored on cancel
    confirmedChannels: Channel[];
    valueSet: string;
    showChannelModal: boolean;
}

const DEFAULT_TITLE = localeString('components.HopPicker.defaultTitle');

@inject('ChannelsStore', 'UnitsStore')
@observer
export default class ChannelPicker extends React.Component<
    ChannelPickerProps,
    ChannelPickerState
> {
    state: ChannelPickerState = {
        selectedChannels: [],
        confirmedChannels: [],
        valueSet: '',
        showChannelModal: false
    };

    componentDidMount(): void {
        if (this.props.selectedChannels != null) {
            this.setState(
                {
                    selectedChannels: this.props.selectedChannels,
                    confirmedChannels: this.props.selectedChannels
                },
                this.updateValueSet
            );
        }
    }

    availableChannels(channels: Channel[]): Channel[] {
        return this.props.routeHintsOnly
            ? routeHintChannels(channels)
            : channels;
    }

    refreshChannels(): void {
        const { ChannelsStore } = this.props;
        ChannelsStore.getChannels().then(() => {
            // A refresh that finishes after the picker closed must not
            // change the selection the caller was left with
            if (!this.state.showChannelModal) return;

            // Only keep channels the picker can still show, so a channel
            // that is no longer eligible can't take up the selection limit
            const available = this.availableChannels(ChannelsStore.channels);
            const reconcile = (channels: Channel[]) =>
                channels
                    .map((c1) =>
                        // channelId changes once a 0-conf channel gets its
                        // short channel id; the user channel id does not
                        available.find((c2) =>
                            c1.user_channel_id
                                ? c2.user_channel_id === c1.user_channel_id
                                : c2.channelId === c1.channelId
                        )
                    )
                    .filter((chan) => chan != null) as Channel[];

            const confirmedChannels = reconcile(this.state.confirmedChannels);
            const confirmedChanged =
                confirmedChannels.length !==
                this.state.confirmedChannels.length;

            this.setState({
                selectedChannels: reconcile(this.state.selectedChannels),
                confirmedChannels,
                valueSet: confirmedChanged
                    ? this.displayNames(confirmedChannels)
                    : this.state.valueSet
            });

            // Don't leave the caller holding a channel that was dropped
            if (confirmedChanged) {
                this.props.onValueChange(confirmedChannels);
            }
        });
    }

    // Shared by the Cancel button and Android Back: drops the changes made
    // since the last confirm
    cancel(): void {
        this.setState({
            selectedChannels: this.state.confirmedChannels,
            showChannelModal: false
        });
        this.props.onCancel?.();
    }

    confirm(): void {
        const { selectedChannels } = this.state;
        this.setState(
            { confirmedChannels: selectedChannels },
            this.updateValueSet
        );
        this.props.onValueChange(selectedChannels);
    }

    displayNames(channels: Channel[]): string {
        const nodes = this.props.ChannelsStore.nodes;
        return channels
            .map(
                (chan) =>
                    chan.alias ||
                    (nodes[chan.remote_pubkey] &&
                        nodes[chan.remote_pubkey].alias) ||
                    (chan && chan.remote_pubkey) ||
                    (chan && chan.channelId)
            )
            .join(', ');
    }

    updateValueSet(): void {
        this.setState({
            showChannelModal: false,
            valueSet: this.displayNames(this.state.selectedChannels)
        });
    }

    openPicker() {
        this.setState({
            showChannelModal: true
        });
        this.refreshChannels();
    }

    clearSelection() {
        const selectedChannels: Channel[] = [];
        this.setState({
            selectedChannels,
            confirmedChannels: selectedChannels,
            valueSet: ''
        });
        this.props.onValueChange(selectedChannels);
    }

    toggleItem(item: Channel) {
        if (
            this.props.onChannelValidation &&
            !this.props.onChannelValidation(item)
        ) {
            return;
        }

        if (this.props.selectionMode === 'multiple') {
            const { selectedChannels } = this.state;
            if (selectedChannels.includes(item)) {
                this.setState({
                    selectedChannels: selectedChannels.filter(
                        (chan) => chan !== item
                    )
                });
            } else {
                const maxHints = maxRouteHints();
                if (selectedChannels.length >= maxHints) {
                    Alert.alert(
                        localeString('general.limitexceed'),
                        localeString(
                            'components.HopPicker.routeHintsLimitReached',
                            { count: maxHints }
                        )
                    );
                    return;
                }
                this.setState({
                    selectedChannels: [...selectedChannels, item]
                });
            }
        } else {
            this.setState({ selectedChannels: [item] });
        }
    }

    renderItem = ({ item }: { item: Channel }) => {
        const { ChannelsStore } = this.props;
        const { selectedChannels } = this.state;
        const { largestChannelSats, channelsType } = ChannelsStore;

        const selected = selectedChannels.includes(item);

        const getStatus = () => {
            if (item.isActive) {
                return Status.Online;
            } else if (item.pendingOpen) {
                return Status.Opening;
            } else if (item.pendingClose || item.forceClose || item.closing) {
                return Status.Closing;
            } else {
                return Status.Offline;
            }
        };

        if (channelsType === ChannelsType.Open) {
            return (
                <TouchableHighlight onPress={() => this.toggleItem(item)}>
                    <ChannelItem
                        title={item.displayName}
                        status={getStatus()}
                        localBalance={item.localBalance}
                        remoteBalance={item.remoteBalance}
                        sendingCapacity={item.sendingCapacity}
                        receivingCapacity={item.receivingCapacity}
                        outboundReserve={item.localReserveBalance}
                        inboundReserve={item.remoteReserveBalance}
                        isBelowReserve={item.isBelowReserve}
                        largestTotal={largestChannelSats}
                        selected={selected}
                    />
                </TouchableHighlight>
            );
        }

        return (
            <TouchableHighlight onPress={() => this.toggleItem(item)}>
                <ChannelItem
                    title={item.displayName}
                    status={getStatus()}
                    localBalance={item.localBalance}
                    remoteBalance={item.remoteBalance}
                    sendingCapacity={item.sendingCapacity}
                    receivingCapacity={item.receivingCapacity}
                    outboundReserve={item.localReserveBalance}
                    inboundReserve={item.remoteReserveBalance}
                    isBelowReserve={item.isBelowReserve}
                    selected={selected}
                />
            </TouchableHighlight>
        );
    };

    render() {
        const {
            title,
            hideTitle,
            ChannelsStore,
            containerStyle,
            selectionMode
        } = this.props;
        const clearOnTap = this.props.clearOnTap ?? true;
        const { showChannelModal, valueSet, selectedChannels } = this.state;
        const { filteredChannels, loading } = ChannelsStore;

        const channels = this.availableChannels(filteredChannels);
        // Tell "nothing matches the search or filters" apart from "no
        // channel can be used at all"
        const hasAvailableChannels =
            this.availableChannels(ChannelsStore.channels).length > 0;

        return (
            <React.Fragment>
                <Modal
                    animationType="slide"
                    transparent={true}
                    visible={showChannelModal}
                    onRequestClose={() => this.cancel()}
                >
                    <SafeAreaProvider>
                        <SafeAreaView style={styles.centeredView}>
                            <View style={styles.modalBackground}>
                                <View
                                    style={[
                                        styles.modal,
                                        {
                                            backgroundColor:
                                                themeColor('modalBackground')
                                        }
                                    ]}
                                >
                                    <View
                                        style={[
                                            styles.handleBar,
                                            {
                                                backgroundColor:
                                                    themeColor('secondaryText')
                                            }
                                        ]}
                                    />

                                    <Text
                                        style={[
                                            styles.modalTitle,
                                            { color: themeColor('text') }
                                        ]}
                                    >
                                        {selectionMode === 'multiple'
                                            ? localeString(
                                                  'components.ChannelPicker.modal.title.multiple'
                                              )
                                            : localeString(
                                                  'components.ChannelPicker.modal.title'
                                              )}
                                    </Text>

                                    <View style={styles.filterContainer}>
                                        <ChannelsFilter />
                                    </View>

                                    {loading && (
                                        <View style={styles.loadingContainer}>
                                            <LoadingIndicator />
                                        </View>
                                    )}

                                    {!loading && (
                                        <FlatList
                                            data={channels}
                                            renderItem={(item) =>
                                                this.renderItem(item)
                                            }
                                            style={styles.list}
                                            contentContainerStyle={
                                                styles.listContent
                                            }
                                            ListEmptyComponent={
                                                hasAvailableChannels ? (
                                                    <Text
                                                        style={[
                                                            styles.text,
                                                            styles.emptyText,
                                                            {
                                                                color: themeColor(
                                                                    'secondaryText'
                                                                )
                                                            }
                                                        ]}
                                                    >
                                                        {localeString(
                                                            'components.HopPicker.noMatchingChannels'
                                                        )}
                                                    </Text>
                                                ) : this.props.routeHintsOnly &&
                                                  backendUtils.supportsRouteHintUserChannelIds() ? (
                                                    <Text
                                                        style={[
                                                            styles.text,
                                                            styles.emptyText,
                                                            {
                                                                color: themeColor(
                                                                    'secondaryText'
                                                                )
                                                            }
                                                        ]}
                                                    >
                                                        {localeString(
                                                            'components.HopPicker.noRouteHintChannels'
                                                        )}
                                                    </Text>
                                                ) : null
                                            }
                                            onEndReachedThreshold={50}
                                            refreshing={loading}
                                            onRefresh={() =>
                                                this.refreshChannels()
                                            }
                                        />
                                    )}

                                    <View style={styles.buttonRow}>
                                        <Button
                                            title={localeString(
                                                'general.cancel'
                                            )}
                                            onPress={() => this.cancel()}
                                            containerStyle={styles.flexButton}
                                            secondary
                                        />
                                        <Button
                                            title={localeString(
                                                'general.confirm'
                                            )}
                                            disabled={
                                                selectedChannels.length === 0 ||
                                                (selectionMode === 'multiple' &&
                                                    selectedChannels.length >
                                                        maxRouteHints())
                                            }
                                            onPress={() => this.confirm()}
                                            containerStyle={styles.flexButton}
                                        />
                                    </View>
                                </View>
                            </View>
                        </SafeAreaView>
                    </SafeAreaProvider>
                </Modal>

                <View style={{ ...containerStyle, ...styles.field }}>
                    {!hideTitle && (
                        <Text
                            style={{
                                ...styles.text,
                                color: themeColor('text'),
                                marginLeft: 8
                            }}
                        >
                            {title || DEFAULT_TITLE}
                        </Text>
                    )}
                    {valueSet ? (
                        <TouchableOpacity
                            onPress={() => {
                                if (clearOnTap) {
                                    this.clearSelection();
                                } else {
                                    this.openPicker();
                                }
                            }}
                        >
                            <Text
                                style={{
                                    ...styles.text,
                                    color: themeColor('text'),
                                    padding: 10,
                                    fontSize: 16
                                }}
                            >
                                {valueSet}
                            </Text>
                        </TouchableOpacity>
                    ) : (
                        <TouchableOpacity
                            onPress={() => this.openPicker()}
                            style={{
                                ...styles.selectorText,
                                backgroundColor: themeColor('secondary'),
                                borderRadius: 10,
                                flexDirection: 'row',
                                alignItems: 'center'
                            }}
                        >
                            <Text
                                style={{
                                    ...styles.text,
                                    color: themeColor('text'),
                                    padding: 10,
                                    fontSize: 16,
                                    flex: 1
                                }}
                            >
                                {localeString(
                                    'components.HopPicker.selectChannel'
                                )}
                            </Text>
                            <CaretRight
                                stroke={themeColor('text')}
                                fill={themeColor('text')}
                                width={20}
                                height={20}
                                style={{ marginRight: 10 }}
                            />
                        </TouchableOpacity>
                    )}
                </View>
            </React.Fragment>
        );
    }
}

const styles = StyleSheet.create({
    text: {
        fontFamily: 'Roboto-Regular'
    },
    field: {
        paddingTop: 10,
        // eslint-disable-next-line zeus/no-negative-layout-offset -- TODO #2794
        marginLeft: Platform.OS === 'ios' ? 0 : -8
    },
    button: {
        paddingTop: 10
    },
    modal: {
        borderTopLeftRadius: 20,
        borderTopRightRadius: 20,
        paddingBottom: 8,
        height: '100%'
    },
    centeredView: {
        flex: 1,
        justifyContent: 'flex-end',
        backgroundColor: 'rgba(0,0,0,0.5)'
    },
    modalBackground: {
        flex: 1,
        justifyContent: 'flex-end'
    },
    handleBar: {
        width: 40,
        height: 4,
        borderRadius: 2,
        alignSelf: 'center',
        marginVertical: 8
    },
    modalTitle: {
        fontSize: 20,
        fontWeight: '600',
        marginBottom: 16,
        paddingTop: 10,
        textAlign: 'center'
    },
    filterContainer: {
        marginBottom: 16,
        width: '100%'
    },
    list: {
        flex: 1,
        marginBottom: 16,
        flexGrow: 1
    },
    listContent: {
        paddingBottom: 16
    },
    emptyText: {
        padding: 16,
        fontSize: 16,
        textAlign: 'center'
    },
    loadingContainer: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center'
    },
    buttonRow: {
        flexDirection: 'row',
        justifyContent: 'flex-start',
        gap: 12,
        paddingHorizontal: 16,
        paddingTop: 8,
        paddingBottom: 16
    },
    flexButton: {
        flex: 1
    },
    selectorText: {
        marginTop: 6,
        padding: 4
    }
});
