import * as React from 'react';
import {
    NativeModules,
    Platform,
    View,
    Text,
    TouchableOpacity,
    Image,
    StyleSheet,
    FlatListProps
} from 'react-native';

import DragList, { DragListRenderItemInfo } from 'react-native-draglist';
import { Icon, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import cloneDeep from 'lodash/cloneDeep';

import Button from '../../components/Button';
import Header from '../../components/Header';
import NodeIdenticon, { NodeTitle } from '../../components/NodeIdenticon';
import Screen from '../../components/Screen';
import LoadingIndicator from '../../components/LoadingIndicator';

import LdkNode from '../../ldknode/LdkNodeInjection';

import SettingsStore, {
    INTERFACE_KEYS,
    Node,
    Settings
} from '../../stores/SettingsStore';

import BackendUtils from '../../utils/BackendUtils';
import { localeString } from '../../utils/LocaleUtils';
import { getPhoto } from '../../utils/PhotoUtils';
import { themeColor } from '../../utils/ThemeUtils';
import { sleep } from '../../utils/SleepUtils';
import {
    isSameStoredConfig,
    resolveWalletIndex
} from '../../utils/WalletIdentityUtils';
import { walletSelectedShareIntent } from '../../utils/ShareIntentProcessor';

import Add from '../../assets/images/SVG/Add.svg';
import DragDots from '../../assets/images/SVG/DragDots.svg';

interface Props<T> extends Omit<FlatListProps<T>, 'renderItem'> {
    data: T[];
    keyExtractor: (item: T, index: number) => string;
    renderItem: (info: DragListRenderItemInfo<T>) => React.ReactElement | null;
    onReordered?: (fromIndex: number, toIndex: number) => Promise<void> | void;
}

interface NodesProps {
    nodes: any[];
    navigation: NativeStackNavigationProp<any, any>;
    edit?: boolean;
    loading?: boolean;
    selectedNode?: number;
    SettingsStore: SettingsStore;
    route?: any;
}

interface RouteParams {
    fromStartup?: boolean;
    shareIntentData?: any;
}
interface NodesState {
    nodes: any[];
    selectedNode: number | null;
    loading: boolean;
    fromStartup: boolean;
    isSelecting: boolean;
}

const TypedDragList = DragList as unknown as React.ComponentType<Props<Node>>;

const reorderedSelectedNode = (
    currentSelected: number,
    fromIndex: number,
    toIndex: number
): number => {
    let next = currentSelected;

    if (currentSelected >= fromIndex && currentSelected <= toIndex) {
        next--;
    }

    if (currentSelected <= fromIndex && currentSelected >= toIndex) {
        next++;
    }

    if (fromIndex === currentSelected) {
        next = toIndex;
    }

    return next;
};

@inject('SettingsStore')
@observer
export default class Nodes extends React.Component<NodesProps, NodesState> {
    isInitialFocus = true;
    private walletSwitchInFlight = false;

    state = {
        nodes: [],
        selectedNode: 0,
        loading: false,
        fromStartup: false,
        isSelecting: false
    };

    componentDidMount() {
        this.refreshSettings();

        const routeParams = this.props.route?.params as RouteParams;

        // Check if we're coming from startup based on route param
        if (routeParams?.fromStartup) {
            this.setState({
                fromStartup: true,
                isSelecting: true, // Hide back button when coming from startup
                selectedNode: null // Set selectedNode to null when in startup mode
            });
        }

        this.props.navigation.addListener('focus', this.handleFocus);
    }

    componentWillUnmount() {
        this.props.navigation.removeListener &&
            this.props.navigation.removeListener('focus', this.handleFocus);
    }

    handleBackButton = () => {
        if (this.state.fromStartup) {
            return true;
        }
        return false;
    };

    navigateAfterWalletSelection = () => {
        const { navigation, route } = this.props;
        // the selection gate is satisfied now; leaving the flag set would
        // bounce the payload back here from the processing screen
        const shareIntentData = walletSelectedShareIntent(
            route?.params?.shareIntentData
        );

        // Always navigate to Wallet screen after wallet selection
        // Pass shareIntentData if present so Wallet screen can handle it
        if (shareIntentData) {
            navigation.popTo('Wallet', { shareIntentData });
        } else {
            navigation.popTo('Wallet');
        }
    };

    handleFocus = () => {
        if (this.isInitialFocus) {
            this.isInitialFocus = false;
        } else {
            this.refreshSettings();
        }
    };

    handleJustDeletedWallet = async (nodeIndex: number, tapped?: Node) => {
        const { SettingsStore } = this.props;
        const { settings, updateSettings, setConnectingStatus } = SettingsStore;

        if (!settings?.justDeletedWallet) return;
        setConnectingStatus(true);
        await sleep(2000);
        try {
            let selectedIndex = -1;
            await updateSettings((current: Settings) => {
                const currentNodes = current.nodes || [];
                selectedIndex = tapped
                    ? resolveWalletIndex(currentNodes, tapped, nodeIndex)
                    : currentNodes[nodeIndex]
                    ? nodeIndex
                    : -1;
                if (selectedIndex === -1) {
                    return tapped ? {} : { justDeletedWallet: false };
                }
                return {
                    justDeletedWallet: false,
                    selectedNode: selectedIndex
                };
            });
            if (selectedIndex === -1) {
                setConnectingStatus(false);
                if (tapped) await this.refreshSettings();
                return;
            }
            console.log(
                'Wallet deleted - starting selected node:',
                selectedIndex
            );
            this.navigateAfterWalletSelection();
        } catch (error) {
            console.error('Error restarting after wallet deletion:', error);
            setConnectingStatus(false);
            await updateSettings({ justDeletedWallet: false });
        }
    };

    async refreshSettings() {
        this.setState({
            loading: true
        });

        await this.props.SettingsStore.getSettings().then((settings) => {
            // If we're in startup mode, we don't want to set a selected node
            // Otherwise, use the one from settings
            const selectedNodeValue = this.state.fromStartup
                ? null
                : (settings && settings.selectedNode) || 0;

            this.setState({
                loading: false,
                nodes: settings?.nodes || [],
                selectedNode: selectedNodeValue
            });
        });
    }

    renderSeparator = () => (
        <View
            style={{
                height: 1,
                width: '86%',
                backgroundColor: themeColor('separator'),
                marginLeft: '14%'
            }}
        />
    );

    render() {
        const { navigation, SettingsStore } = this.props;
        const { loading, nodes, selectedNode } = this.state;
        const {
            updateSettings,
            setConnectingStatus,
            setInitialStart,
            implementation,
            initialStart
        } = SettingsStore;

        const implementationDisplayValue: { [key: string]: string } = {};

        INTERFACE_KEYS.filter((item) => !item.isHeader).forEach((item) => {
            implementationDisplayValue[item.value] = item.key;
        });

        const AddButton = () => (
            <TouchableOpacity
                onPress={() =>
                    navigation.navigate('WalletConfiguration', {
                        newEntry: true,
                        index:
                            (nodes && nodes.length && Number(nodes.length)) || 0
                    })
                }
                accessibilityLabel={localeString('general.add')}
            >
                <Add
                    fill={themeColor('text')}
                    width="30"
                    height="30"
                    style={{ alignSelf: 'center' }}
                />
            </TouchableOpacity>
        );

        const onReordered = async (fromIndex: number, toIndex: number) => {
            const oldSelectedNode =
                this.props.SettingsStore?.settings?.selectedNode || 0;
            const optimisticSelectedNode = reorderedSelectedNode(
                oldSelectedNode,
                fromIndex,
                toIndex
            );

            const copy = [...nodes]; // Don't modify react data in-place
            const removed = copy.splice(fromIndex, 1);

            copy.splice(toIndex, 0, removed[0]); // Now insert at the new pos
            this.setState({
                nodes: copy,
                selectedNode: optimisticSelectedNode
            });
            // Reorder the stored list, and only while it still matches the
            // list on screen. Writing the screen's copy would bring back a
            // wallet deleted since the list was loaded. Compute the new
            // selectedNode from current.selectedNode inside the updater so a
            // queued selection change is not undone.
            let listChanged = false;
            let savedSelectedNode = -1;
            await updateSettings((current: Settings) => {
                const stored = current.nodes || [];
                listChanged =
                    stored.length !== nodes.length ||
                    stored.some(
                        (node, i) => !isSameStoredConfig(node, nodes[i])
                    );
                if (listChanged) return {};
                const reordered = [...stored];
                const [moved] = reordered.splice(fromIndex, 1);
                reordered.splice(toIndex, 0, moved);
                savedSelectedNode = reorderedSelectedNode(
                    current.selectedNode || 0,
                    fromIndex,
                    toIndex
                );
                return { nodes: reordered, selectedNode: savedSelectedNode };
            });
            if (listChanged) {
                await this.refreshSettings();
            } else if (
                savedSelectedNode !== -1 &&
                !this.state.fromStartup &&
                savedSelectedNode !== this.state.selectedNode
            ) {
                this.setState({ selectedNode: savedSelectedNode });
            }
        };

        const selectWallet = async (nodeIndex: number, nodeActive: boolean) => {
            // The list on screen can be older than the stored one (a wallet
            // deleted after it was loaded), so find the tapped wallet in
            // the stored list, and show that list if it is not there
            const tapped = nodes[nodeIndex];
            const storedIndex = resolveWalletIndex(
                SettingsStore.settings?.nodes,
                tapped,
                nodeIndex
            );
            if (storedIndex === -1) {
                await this.refreshSettings();
                return;
            }
            if (SettingsStore.settings?.justDeletedWallet) {
                await this.handleJustDeletedWallet(storedIndex, tapped);
                return;
            }
            if (initialStart) {
                setInitialStart(false);
            }
            const storedSelectedNode =
                SettingsStore.settings?.selectedNode || 0;
            if (nodeActive && storedIndex === storedSelectedNode) {
                // if already on selected node, just pop to
                // the Wallet view, skip connecting procedures
                this.navigateAfterWalletSelection();
            } else {
                // Immediately set isSelecting to true to hide back button
                // This will prevent the back button from appearing
                // even after fromStartup is set to false
                this.setState({
                    isSelecting: true
                });

                const currentImplementation = implementation;
                if (
                    currentImplementation === 'lightning-node-connect' ||
                    currentImplementation === 'lnsocket'
                ) {
                    // Awaited: the outgoing wallet's session must be closed
                    // and its credential writes flushed before the incoming
                    // wallet initializes. A dial still in progress cannot be
                    // closed; initLNC parks it for when the wallet returns.
                    await BackendUtils.disconnect();
                }

                if (Platform.OS === 'android') {
                    // Dismiss the previously selected embedded node's
                    // persistent notification so users aren't left
                    // looking at a notification for a wallet they
                    // just switched away from.
                    try {
                        if (currentImplementation === 'ldk-node') {
                            await LdkNode.node.setPersistentMode(false);
                        } else if (currentImplementation === 'embedded-lnd') {
                            await NativeModules.LndMobileTools.setPersistentMode(
                                false
                            );
                        }
                    } catch (e) {
                        console.log(
                            'Failed to dismiss previous embedded node notification:',
                            e
                        );
                    }
                }

                // Store startup state before updating settings
                const wasFromStartup = this.state.fromStartup;

                // If in startup mode, update local state
                if (wasFromStartup) {
                    this.setState({
                        fromStartup: false,
                        selectedNode: nodeIndex // Highlight the selected wallet immediately
                    });
                }

                // Only the selection is written: the screen's copy of the
                // list would undo changes stored since it was loaded
                let selectedIndex = -1;
                await updateSettings((current: Settings) => {
                    selectedIndex = resolveWalletIndex(
                        current.nodes,
                        tapped,
                        storedIndex
                    );
                    return selectedIndex === -1
                        ? {}
                        : { selectedNode: selectedIndex };
                }).then(async () => {
                    if (selectedIndex === -1) {
                        this.setState({ isSelecting: false });
                        await this.refreshSettings();
                        return;
                    }
                    setConnectingStatus(true);
                    // Request the refetch explicitly instead of relying on
                    // the write above: picking the already selected wallet
                    // from the startup list changes no settings
                    SettingsStore.triggerSettingsRefresh = true;
                    this.navigateAfterWalletSelection();
                });
            }
        };

        const onWalletPress = async (
            nodeIndex: number,
            nodeActive: boolean
        ) => {
            // A switch is still committing: ignore repeat taps, so a
            // second tap cannot start another switch before this one has
            // landed. Armed before the first await, so it also covers the
            // wait for setPersistentMode on Android and the pause in
            // handleJustDeletedWallet.
            if (this.walletSwitchInFlight) return;
            this.walletSwitchInFlight = true;
            try {
                await selectWallet(nodeIndex, nodeActive);
            } finally {
                this.walletSwitchInFlight = false;
            }
        };

        return (
            <Screen>
                <Header
                    leftComponent={
                        this.state.fromStartup || this.state.isSelecting
                            ? undefined
                            : 'Back'
                    }
                    centerComponent={{
                        text: localeString('views.Settings.Wallets.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    onBack={
                        SettingsStore.settings?.justDeletedWallet
                            ? async () => {
                                  await this.handleJustDeletedWallet(
                                      SettingsStore.settings?.selectedNode ?? 0
                                  );
                              }
                            : undefined
                    }
                    navigateBackOnBackPress={
                        !SettingsStore.settings?.justDeletedWallet
                    }
                    rightComponent={<AddButton />}
                    navigation={navigation}
                />
                {loading && <LoadingIndicator />}
                {!loading && !!nodes && nodes.length > 0 && (
                    <View style={{ flex: 1 }}>
                        <TypedDragList
                            onReordered={onReordered}
                            data={nodes}
                            keyExtractor={(item, index) => {
                                return JSON.stringify(item) + index;
                            }}
                            // keyExtractor={(item) => item}
                            renderItem={({
                                item,
                                index,
                                onDragStart,
                                onDragEnd
                            }: DragListRenderItemInfo<any>) => {
                                let nodeSubtitle = '';

                                // Only mark a wallet as active if we're not in fromStartup mode
                                const nodeActive =
                                    !this.state.fromStartup &&
                                    (selectedNode === index ||
                                        (!selectedNode && index === 0));

                                if (nodeActive) {
                                    nodeSubtitle = `${localeString(
                                        'general.active'
                                    )} | `;
                                }

                                nodeSubtitle +=
                                    implementationDisplayValue[
                                        item.implementation
                                    ];

                                if (item.implementation === 'embedded-lnd') {
                                    if (item.embeddedLndNetwork) {
                                        nodeSubtitle += ` (${item.embeddedLndNetwork})`;
                                    }
                                    if (item.isSqlite) {
                                        nodeSubtitle += ' [SQLite]';
                                    } else {
                                        nodeSubtitle += ' [Bolt]';
                                    }
                                }

                                if (item.implementation === 'ldk-node') {
                                    if (item.ldkNetwork) {
                                        nodeSubtitle += ` (${
                                            item.ldkNetwork
                                                .charAt(0)
                                                .toUpperCase() +
                                            item.ldkNetwork.slice(1)
                                        })`;
                                    }
                                }

                                return (
                                    <TouchableOpacity
                                        key={index}
                                        style={{
                                            borderBottomWidth: 0,
                                            backgroundColor: nodeActive
                                                ? // match the LayerBalance sliders
                                                  themeColor(
                                                      'buttonBackground'
                                                  ) || themeColor('secondary')
                                                : 'transparent'
                                        }}
                                        onPress={() =>
                                            onWalletPress(index, nodeActive)
                                        }
                                    >
                                        <ListItem
                                            containerStyle={{
                                                borderBottomWidth: 0,
                                                backgroundColor: 'transparent'
                                            }}
                                        >
                                            {item.photo ? (
                                                <Image
                                                    source={{
                                                        uri: getPhoto(
                                                            item.photo
                                                        )
                                                    }}
                                                    style={styles.photo}
                                                />
                                            ) : (
                                                <NodeIdenticon
                                                    selectedNode={item}
                                                    width={42}
                                                    rounded
                                                />
                                            )}

                                            <ListItem.Content>
                                                <ListItem.Title
                                                    numberOfLines={1}
                                                    ellipsizeMode="tail"
                                                    style={{
                                                        color: nodeActive
                                                            ? themeColor(
                                                                  'buttonText'
                                                              )
                                                            : themeColor(
                                                                  'text'
                                                              ),
                                                        fontFamily:
                                                            'Roboto-Regular'
                                                    }}
                                                >
                                                    {NodeTitle(item)}
                                                </ListItem.Title>
                                                <ListItem.Subtitle
                                                    style={{
                                                        color: nodeActive
                                                            ? themeColor(
                                                                  'buttonText'
                                                              )
                                                            : themeColor(
                                                                  'secondaryText'
                                                              ),
                                                        fontFamily:
                                                            'Roboto-Regular'
                                                    }}
                                                >
                                                    {nodeSubtitle}
                                                </ListItem.Subtitle>
                                            </ListItem.Content>
                                            <>
                                                <Button
                                                    title=""
                                                    accessibilityLabel={localeString(
                                                        'views.Settings.title'
                                                    )}
                                                    icon={{
                                                        name: 'settings',
                                                        size: 35,
                                                        color: nodeActive
                                                            ? themeColor(
                                                                  'buttonText'
                                                              )
                                                            : themeColor('text')
                                                    }}
                                                    onPress={() =>
                                                        navigation.navigate(
                                                            'WalletConfiguration',
                                                            {
                                                                node: cloneDeep(
                                                                    item
                                                                ),
                                                                index,
                                                                active: nodeActive,
                                                                saved: true
                                                            }
                                                        )
                                                    }
                                                    iconOnly
                                                    adaptiveWidth
                                                />
                                                {nodes.length > 1 && (
                                                    <TouchableOpacity
                                                        onPressIn={onDragStart}
                                                        onPressOut={onDragEnd}
                                                        accessibilityLabel={localeString(
                                                            'general.reorder'
                                                        )}
                                                    >
                                                        <DragDots
                                                            fill={
                                                                nodeActive
                                                                    ? themeColor(
                                                                          'buttonText'
                                                                      )
                                                                    : themeColor(
                                                                          'text'
                                                                      )
                                                            }
                                                            width="30"
                                                            height="30"
                                                            style={{
                                                                alignSelf:
                                                                    'center'
                                                            }}
                                                        />
                                                    </TouchableOpacity>
                                                )}
                                            </>
                                        </ListItem>
                                    </TouchableOpacity>
                                );
                            }}
                            refreshing={loading}
                            ItemSeparatorComponent={this.renderSeparator}
                            onEndReachedThreshold={50}
                        />
                    </View>
                )}
                {nodes && nodes.length === 0 && !loading && (
                    <View
                        style={{
                            flexDirection: 'row',
                            justifyContent: 'center',
                            alignItems: 'center',
                            paddingVertical: 15,
                            paddingHorizontal: 10
                        }}
                    >
                        <Icon
                            name="error-outline"
                            size={25}
                            color={themeColor('text')}
                        />
                        <Text style={{ color: themeColor('text') }}>
                            {localeString('views.Settings.Wallets.noWallets')}
                        </Text>
                    </View>
                )}
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    photo: {
        alignSelf: 'center',
        width: 42,
        height: 42,
        borderRadius: 68
    }
});
