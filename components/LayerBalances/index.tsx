import React, { Component } from 'react';
import {
    FlatList,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
    I18nManager
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import BigNumber from 'bignumber.js';
import { inject, observer } from 'mobx-react';

import Amount from '../Amount';
import Button from '../Button';
import { Spacer } from '../layout/Spacer';
import { Row as LayoutRow } from '../layout/Row';
import Pill from '../Pill';
import MintAvatar from '../MintAvatar';
import LightningSwipeableRow from './LightningSwipeableRow';
import OnchainSwipeableRow from './OnchainSwipeableRow';
import EcashSwipeableRow from './EcashSwipeableRow';
import {
    LayerCard,
    LayerCardFooter,
    LayerCardItemRow,
    LayerCardQuickActions,
    LayerCardSection,
    QuickActionItem
} from './LayerCard';
import { getLayerCardPalette, LayerAccent } from './layerCardTheme';

import {
    cashuStore,
    modalStore,
    nodeInfoStore,
    utxosStore
} from '../../stores/Stores';

import BalanceStore from '../../stores/BalanceStore';
import CashuStore from '../../stores/CashuStore';
import ChannelsStore from '../../stores/ChannelsStore';
import NodeInfoStore from '../../stores/NodeInfoStore';
import UnitsStore from '../../stores/UnitsStore';
import UTXOsStore from '../../stores/UTXOsStore';
import SettingsStore from '../../stores/SettingsStore';
import SyncStore from '../../stores/SyncStore';

import Channel from '../../models/Channel';

import BackendUtils from '../../utils/BackendUtils';
import { localeString } from '../../utils/LocaleUtils';
import { blendHexColors, themeColor } from '../../utils/ThemeUtils';

import Coins from '../../assets/images/SVG/Coins.svg';
import EyeClosed from '../../assets/images/SVG/eye_closed.svg';
import EyeOpened from '../../assets/images/SVG/eye_opened.svg';
import Mint from '../../assets/images/SVG/Mint.svg';
import MintToken from '../../assets/images/SVG/MintToken.svg';
import Receive from '../../assets/images/SVG/Receive.svg';
import Routing from '../../assets/images/SVG/Routing.svg';
import Send from '../../assets/images/SVG/Send.svg';
import EcashSvg from '../../components/SVG/EcashSvg';
import OnChainSvg from '../../components/SVG/OnChainSvg';
import LightningSvg from '../../components/SVG/LightningSvg';
import MatiSvg from '../../components/SVG/MatiSvg';

interface LayerBalancesProps {
    BalanceStore?: BalanceStore;
    CashuStore?: CashuStore;
    ChannelsStore?: ChannelsStore;
    NodeInfoStore?: NodeInfoStore;
    SettingsStore?: SettingsStore;
    SyncStore?: SyncStore;
    UTXOsStore?: UTXOsStore;
    UnitsStore?: UnitsStore;
    navigation: NativeStackNavigationProp<any, any>;
    onRefresh?: any;
    value?: string;
    satAmount?: string;
    lightning?: string;
    offer?: string;
    locked?: boolean;
    consolidated?: boolean;
    editMode?: boolean;
    needsConfig?: boolean;
}

interface LayerBalancesState {
    expandedLayer: string | null;
    openSections: Record<string, string | null>;
    showAllChannels: boolean;
}

//  To toggle LTR/RTL change to `true`
I18nManager.allowRTL(false);

const MAX_COLLAPSED_CHANNELS = 4;
const MAX_COLLAPSED_MINTS = 5;

type MintInfo = {
    url: string;
    iconUrl?: string;
    name?: string;
    balance: number;
};

type DataRow = {
    layer: string;
    subtitle?: string;
    balance: string | number;
    count?: number;
    watchOnly?: boolean;
    custodial?: boolean;
    needsConfig?: boolean;
    hidden?: boolean;
    mints?: MintInfo[];
};

const getEcashRowColors = (): string[] | false => {
    try {
        if (
            !cashuStore ||
            cashuStore.totalBalanceSats === undefined ||
            cashuStore.totalBalanceSats === null
        ) {
            console.warn(
                'getEcashRowColors: Cashu store or totalBalanceSats not available.'
            );
            return false;
        }

        const balanceSats = new BigNumber(cashuStore.totalBalanceSats);

        if (balanceSats.isNaN()) {
            console.warn(
                'getEcashRowColors: Invalid balanceSats value:',
                cashuStore.totalBalanceSats
            );
            return false;
        }

        const ratio = balanceSats.div(100_000).toNumber();
        const buttonBg =
            themeColor('buttonBackground') ||
            themeColor('buttonGradient') ||
            themeColor('secondary');
        const warningColor = themeColor('warning');
        const errorColor = themeColor('error');

        if (!buttonBg || !warningColor || !errorColor) {
            console.warn('getEcashRowColors: Theme color missing.');
            return false;
        }

        const blend = blendHexColors(buttonBg, warningColor, ratio);

        if (balanceSats.gte(10_000)) {
            return [blend, errorColor];
        }
        return false;
    } catch (error) {
        console.error('Error calculating Ecash row colors:', error);
        return false;
    }
};

const formatMintLabel = (mint: MintInfo): string => {
    if (mint.name && mint.name.trim().length > 0) return mint.name.trim();
    return mint.url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
};

const getLayerAccent = (layer: string): LayerAccent => {
    if (layer === 'Lightning') return 'lightning';
    if (layer === 'On-chain') return 'onchain';
    if (layer === 'Ecash') return 'ecash';
    return 'account';
};

const getLayerDisplayTitle = (layer: string): string => {
    if (layer === 'Lightning') return localeString('general.lightning');
    if (layer === 'On-chain') return localeString('general.onchain');
    return layer;
};

const MintIcons = ({
    mints,
    textColor
}: {
    mints?: MintInfo[];
    textColor: string;
}) => {
    if (!mints || mints.length === 0) return null;

    const displayMints = mints.slice(0, 3);
    const remainingCount = mints.length - 3;

    return (
        <View style={styles.mintIconsContainer}>
            {displayMints.map((mint, index) => (
                <View
                    key={mint.url}
                    style={[
                        styles.mintIconWrapper,
                        // eslint-disable-next-line zeus/no-negative-layout-offset -- intentional: overlapping mint avatars
                        { marginLeft: index > 0 ? -8 : 0, zIndex: 3 - index }
                    ]}
                >
                    <MintAvatar
                        iconUrl={mint.iconUrl}
                        name={mint.name}
                        mintUrl={mint.url}
                        size="small"
                    />
                </View>
            ))}
            {remainingCount > 0 && (
                <Text style={[styles.mintOverflowText, { color: textColor }]}>
                    +{remainingCount}
                </Text>
            )}
        </View>
    );
};

const LayerIcon = ({
    item,
    moreAccounts
}: {
    item: DataRow;
    moreAccounts: boolean;
}) => {
    if (moreAccounts) return null;
    const icon = item.watchOnly ? (
        <MatiSvg width={54} height={54} />
    ) : item.layer === 'Ecash' ? (
        <EcashSvg width={48} height={48} />
    ) : item.layer === 'Lightning' ? (
        <LightningSvg width={54} height={54} />
    ) : (
        <OnChainSvg width={54} height={54} />
    );

    return <View style={styles.layerIconSlot}>{icon}</View>;
};

const CardHeaderLeft = ({
    item,
    moreAccounts,
    headerText,
    headerSecondaryText
}: {
    item: DataRow;
    moreAccounts: boolean;
    headerText: string;
    headerSecondaryText: string;
}) => {
    const isEcash = item.layer === 'Ecash';

    return (
        <>
            <LayerIcon item={item} moreAccounts={moreAccounts} />
            {!moreAccounts && <Spacer width={10} />}
            <View style={styles.headerTextColumn}>
                <Text
                    style={[styles.layerText, { color: headerText }]}
                    numberOfLines={1}
                >
                    {getLayerDisplayTitle(item.layer)}
                </Text>
                {isEcash && !item.needsConfig && item.mints && (
                    <View style={styles.headerMintsRow}>
                        <MintIcons mints={item.mints} textColor={headerText} />
                    </View>
                )}
                {!!item.subtitle && (
                    <Text
                        style={[
                            styles.subtitleText,
                            { color: headerSecondaryText }
                        ]}
                        numberOfLines={1}
                    >
                        {item.subtitle}
                    </Text>
                )}
                {item.custodial && !isEcash && !item.needsConfig && (
                    <View style={styles.pill}>
                        <Pill
                            title={localeString(
                                'general.custodialWallet'
                            ).toUpperCase()}
                            textColor={themeColor('highlight')}
                            height={22}
                            scrollOnOverflow={true}
                        />
                    </View>
                )}
                {item.needsConfig && (
                    <View style={styles.pill}>
                        <Pill
                            title={localeString(
                                'cashu.tapToConfigure'
                            ).toUpperCase()}
                            textColor={themeColor('highlight')}
                            borderColor={themeColor('highlight')}
                            scrollOnOverflow={true}
                            height={22}
                        />
                    </View>
                )}
            </View>
        </>
    );
};

const CardHeaderRight = ({
    item,
    moreAccounts,
    headerText
}: {
    item: DataRow;
    moreAccounts: boolean;
    headerText: string;
}) => {
    const isEcash = item.layer === 'Ecash';

    if (moreAccounts) {
        return (
            <Text style={[styles.layerText, { color: headerText }]}>
                {item.count ? `+${item.count - 1}` : ''}
            </Text>
        );
    }

    if (item.needsConfig) return null;

    return (
        <View style={styles.headerRightGroup}>
            <View style={styles.rightContent}>
                <Amount
                    sats={item.balance}
                    sensitive
                    colorOverride={headerText}
                />
                {isEcash && item.custodial && (
                    <View style={styles.pillRight}>
                        <Pill
                            title={localeString(
                                'general.custodialWallet'
                            ).toUpperCase()}
                            textColor={themeColor('highlight')}
                            height={22}
                            scrollOnOverflow={true}
                        />
                    </View>
                )}
            </View>
        </View>
    );
};

@inject(
    'BalanceStore',
    'CashuStore',
    'ChannelsStore',
    'NodeInfoStore',
    'UTXOsStore',
    'SettingsStore',
    'SyncStore'
)
@observer
export default class LayerBalances extends Component<
    LayerBalancesProps,
    LayerBalancesState
> {
    state: LayerBalancesState = {
        expandedLayer: null,
        openSections: {
            Lightning: 'channels',
            'On-chain': 'balance',
            Ecash: 'mints'
        },
        showAllChannels: false
    };

    private toggleLayer = (layer: string) => {
        this.setState((prev) => ({
            expandedLayer: prev.expandedLayer === layer ? null : layer,
            showAllChannels:
                prev.expandedLayer === layer ? false : prev.showAllChannels
        }));
    };

    private toggleSection = (layer: string, sectionKey: string) => {
        this.setState((prev) => ({
            openSections: {
                ...prev.openSections,
                [layer]:
                    prev.openSections[layer] === sectionKey ? null : sectionKey
            }
        }));
    };

    private renderLockedRow = (item: DataRow) => {
        const {
            navigation,
            value,
            satAmount,
            lightning,
            offer,
            locked,
            editMode
        } = this.props;
        const moreAccounts =
            item.layer ===
            localeString('components.LayerBalances.moreAccounts');
        const isEcash = item.layer === 'Ecash';
        const palette = getLayerCardPalette(
            getLayerAccent(item.layer),
            isEcash ? getEcashRowColors() : false
        );

        const card = (
            <LayerCard
                palette={palette}
                expanded={false}
                expandable={false}
                compact={moreAccounts}
                accessibilityLabel={getLayerDisplayTitle(item.layer)}
                headerLeft={
                    <CardHeaderLeft
                        item={item}
                        moreAccounts={moreAccounts}
                        headerText={palette.headerText}
                        headerSecondaryText={palette.headerSecondaryText}
                    />
                }
                headerRight={
                    <CardHeaderRight
                        item={item}
                        moreAccounts={moreAccounts}
                        headerText={palette.headerText}
                    />
                }
            />
        );

        const effectiveLocked = locked || editMode;

        if (isEcash) {
            return (
                <EcashSwipeableRow
                    navigation={navigation}
                    value={value}
                    locked={effectiveLocked}
                    needsConfig={cashuStore.mintUrls?.length === 0}
                >
                    {card}
                </EcashSwipeableRow>
            );
        }

        if (item.layer === 'Lightning') {
            return (
                <LightningSwipeableRow
                    navigation={navigation}
                    lightning={lightning}
                    offer={offer}
                    locked={effectiveLocked}
                >
                    {card}
                </LightningSwipeableRow>
            );
        }

        if (item.layer === 'On-chain') {
            return (
                <OnchainSwipeableRow
                    navigation={navigation}
                    value={value}
                    satAmount={Number(satAmount)}
                    locked={effectiveLocked}
                >
                    {card}
                </OnchainSwipeableRow>
            );
        }

        if (moreAccounts) {
            return (
                <TouchableOpacity
                    onPress={() => navigation.navigate('Accounts')}
                    activeOpacity={0.85}
                >
                    {card}
                </TouchableOpacity>
            );
        }

        const HideButton = () => (
            <TouchableOpacity
                onPress={() => {
                    item.hidden
                        ? utxosStore.unhideAccount(item.layer)
                        : utxosStore.hideAccount(item.layer);
                }}
            >
                {item.hidden ? (
                    <EyeClosed
                        style={styles.eyeIcon}
                        fill={themeColor('text')}
                        height={28}
                        width={28}
                    />
                ) : (
                    <EyeOpened
                        style={styles.eyeIcon}
                        fill={themeColor('text')}
                        height={28}
                        width={28}
                    />
                )}
            </TouchableOpacity>
        );

        return (
            <LayoutRow>
                {editMode && <HideButton />}
                <View style={styles.flexOne}>
                    <OnchainSwipeableRow
                        navigation={navigation}
                        value={value}
                        satAmount={Number(satAmount)}
                        locked={effectiveLocked}
                        account={item.layer}
                        hidden={item.hidden}
                    >
                        {card}
                    </OnchainSwipeableRow>
                </View>
            </LayoutRow>
        );
    };

    private renderLightningBody = (
        palette: ReturnType<typeof getLayerCardPalette>
    ) => {
        const {
            navigation,
            BalanceStore,
            ChannelsStore,
            NodeInfoStore,
            SettingsStore
        } = this.props;
        const { openSections, showAllChannels } = this.state;

        const supportsOffers = Boolean(
            NodeInfoStore?.supportsOffers ?? nodeInfoStore?.supportsOffers
        );
        const supportsListingOffers = Boolean(
            NodeInfoStore?.supportsListingOffers ??
                nodeInfoStore?.supportsListingOffers
        );
        const supportsRouting = Boolean(BackendUtils.supportsRouting());
        const supportsSends = Boolean(BackendUtils.supportsLightningSends());
        const supportsChannels = Boolean(
            BackendUtils.supportsChannelManagement()
        );

        const iconProps = {
            fill: palette.quickActionIcon,
            width: 20,
            height: 20
        };

        const quickActions: QuickActionItem[] = [
            {
                key: 'receive',
                label: localeString('general.receive'),
                icon: <Receive {...iconProps} />,
                onPress: () => navigation.navigate('Receive', { forceLn: true })
            }
        ];

        if (supportsSends) {
            quickActions.push({
                key: 'send',
                label: localeString('general.send'),
                icon: <Send {...iconProps} />,
                onPress: () => navigation.navigate('Send')
            });
        }

        if (supportsOffers) {
            quickActions.push({
                key: 'paycodes',
                label: localeString('general.paycodes'),
                icon: <Receive {...iconProps} />,
                onPress: () =>
                    navigation.navigate(
                        supportsListingOffers ? 'PayCodes' : 'CreatePayCode'
                    )
            });
        }

        if (supportsRouting) {
            quickActions.push({
                key: 'routing',
                label: localeString('general.routing'),
                icon: <Routing {...iconProps} />,
                onPress: () => navigation.navigate('Routing')
            });
        }

        const openChannels: Channel[] = ChannelsStore?.channels || [];
        const pendingChannels: Channel[] = ChannelsStore?.pendingChannels || [];
        const combinedChannels: Array<{
            channel: Channel;
            status: 'open' | 'pending' | 'closing';
        }> = [
            ...openChannels.map((channel) => ({
                channel,
                status: 'open' as const
            })),
            ...pendingChannels.map((channel) => ({
                channel,
                status: (channel.pendingClose ||
                channel.forceClose ||
                channel.closing
                    ? 'closing'
                    : 'pending') as 'pending' | 'closing'
            }))
        ];

        const visibleChannels = showAllChannels
            ? combinedChannels
            : combinedChannels.slice(0, MAX_COLLAPSED_CHANNELS);
        const hiddenChannelCount =
            combinedChannels.length - visibleChannels.length;

        const totalSending = new BigNumber(ChannelsStore?.totalOutbound || 0);
        const totalReceiving = new BigNumber(ChannelsStore?.totalInbound || 0);
        const totalOffline = new BigNumber(ChannelsStore?.totalOffline || 0);
        const totalCapacity = totalSending.plus(totalReceiving);
        const lurkerActive =
            Boolean(SettingsStore?.settings?.privacy?.lurkerMode) &&
            !SettingsStore?.lurkerExposed;
        const outboundFlex = lurkerActive
            ? 50
            : totalCapacity.gt(0)
            ? Math.round(totalSending.div(totalCapacity).times(100).toNumber())
            : 0;
        const inboundFlex = lurkerActive
            ? 50
            : totalCapacity.gt(0)
            ? 100 - outboundFlex
            : 0;

        const pendingBalance = new BigNumber(
            BalanceStore?.pendingOpenBalance || 0
        ).plus(BalanceStore?.pendingCloseBalance || 0);

        const activeSection = openSections.Lightning;

        return (
            <View>
                <LayerCardQuickActions
                    actions={quickActions}
                    palette={palette}
                />

                {supportsChannels && (
                    <LayerCardSection
                        title={localeString('views.Wallet.Wallet.channels')}
                        meta={`${combinedChannels.length}`}
                        expanded={activeSection === 'channels'}
                        onToggle={() =>
                            this.toggleSection('Lightning', 'channels')
                        }
                        palette={palette}
                    >
                        {combinedChannels.length === 0 ? (
                            <Text
                                style={[
                                    styles.emptyText,
                                    { color: palette.rowMetaText }
                                ]}
                            >
                                {localeString(
                                    'components.LayerBalances.noChannels'
                                )}
                            </Text>
                        ) : (
                            <>
                                {visibleChannels.map(
                                    ({ channel, status }, idx) => (
                                        <LayerCardItemRow
                                            key={
                                                channel.chan_id ||
                                                channel.channel_point ||
                                                channel.channel_id ||
                                                `chan-${idx}`
                                            }
                                            title={
                                                channel.displayName ||
                                                channel.alias ||
                                                channel.short_channel_id ||
                                                channel.chan_id ||
                                                localeString(
                                                    'views.Channel.title'
                                                )
                                            }
                                            meta={
                                                status === 'closing'
                                                    ? localeString(
                                                          'channel.status.closing'
                                                      )
                                                    : status === 'pending'
                                                    ? localeString(
                                                          'views.Wallet.Wallet.pending'
                                                      )
                                                    : undefined
                                            }
                                            leadingDotColor={
                                                status === 'closing'
                                                    ? palette.statusClosing
                                                    : status === 'pending'
                                                    ? palette.statusPending
                                                    : channel.isActive
                                                    ? palette.statusActive
                                                    : palette.statusInactive
                                            }
                                            rightContent={
                                                <Amount
                                                    sats={
                                                        channel.localBalance ||
                                                        0
                                                    }
                                                    sensitive
                                                    fontSize={14}
                                                    colorOverride={
                                                        palette.rowTitleText
                                                    }
                                                />
                                            }
                                            onPress={() =>
                                                navigation.navigate('Channel', {
                                                    channel
                                                })
                                            }
                                            palette={palette}
                                        />
                                    )
                                )}
                                {hiddenChannelCount > 0 && (
                                    <TouchableOpacity
                                        style={styles.moreLink}
                                        onPress={() =>
                                            this.setState({
                                                showAllChannels: true
                                            })
                                        }
                                        accessibilityRole="button"
                                    >
                                        <Text
                                            style={[
                                                styles.moreLinkText,
                                                { color: palette.rowMetaText }
                                            ]}
                                        >
                                            {`${localeString(
                                                'components.LayerBalances.viewAllChannels'
                                            )} (+${hiddenChannelCount})`}
                                        </Text>
                                    </TouchableOpacity>
                                )}
                            </>
                        )}
                    </LayerCardSection>
                )}

                {supportsChannels &&
                    (openChannels.length > 0 || pendingBalance.gt(0)) && (
                        <LayerCardSection
                            title={localeString(
                                'components.LayerBalances.liquidity'
                            )}
                            expanded={activeSection === 'liquidity'}
                            onToggle={() =>
                                this.toggleSection('Lightning', 'liquidity')
                            }
                            palette={palette}
                        >
                            {totalCapacity.gt(0) && (
                                <View
                                    style={[
                                        styles.liquidityBarTrack,
                                        { backgroundColor: palette.divider }
                                    ]}
                                >
                                    {outboundFlex > 0 && (
                                        <View
                                            style={[
                                                styles.liquidityBarSegment,
                                                {
                                                    flex: outboundFlex,
                                                    backgroundColor:
                                                        themeColor(
                                                            'outbound'
                                                        ) || palette.accentColor
                                                }
                                            ]}
                                        />
                                    )}
                                    {inboundFlex > 0 && (
                                        <View
                                            style={[
                                                styles.liquidityBarSegment,
                                                {
                                                    flex: inboundFlex,
                                                    backgroundColor:
                                                        themeColor('inbound') ||
                                                        palette.divider
                                                }
                                            ]}
                                        />
                                    )}
                                </View>
                            )}
                            <LayerCardItemRow
                                title={localeString(
                                    'views.Channel.outboundCapacity'
                                )}
                                leadingDotColor={
                                    themeColor('outbound') ||
                                    palette.accentColor
                                }
                                rightContent={
                                    <Amount
                                        sats={totalSending.toNumber()}
                                        sensitive
                                        fontSize={14}
                                        colorOverride={palette.rowTitleText}
                                    />
                                }
                                palette={palette}
                            />
                            <LayerCardItemRow
                                title={localeString(
                                    'views.Channel.inboundCapacity'
                                )}
                                leadingDotColor={
                                    themeColor('inbound') || palette.rowMetaText
                                }
                                rightContent={
                                    <Amount
                                        sats={totalReceiving.toNumber()}
                                        sensitive
                                        fontSize={14}
                                        colorOverride={palette.rowTitleText}
                                    />
                                }
                                palette={palette}
                            />
                            {totalOffline.gt(0) && (
                                <LayerCardItemRow
                                    title={localeString(
                                        'views.Channel.Total.offline'
                                    )}
                                    leadingDotColor={palette.statusInactive}
                                    rightContent={
                                        <Amount
                                            sats={totalOffline.toNumber()}
                                            sensitive
                                            fontSize={14}
                                            colorOverride={palette.rowTitleText}
                                        />
                                    }
                                    palette={palette}
                                />
                            )}
                            {pendingBalance.gt(0) && (
                                <LayerCardItemRow
                                    title={localeString(
                                        'views.Wallet.Wallet.pending'
                                    )}
                                    leadingDotColor={palette.statusPending}
                                    rightContent={
                                        <Amount
                                            sats={pendingBalance.toNumber()}
                                            sensitive
                                            pending
                                            fontSize={14}
                                            colorOverride={palette.rowTitleText}
                                        />
                                    }
                                    palette={palette}
                                />
                            )}
                        </LayerCardSection>
                    )}

                <LayerCardFooter
                    label={
                        supportsChannels
                            ? localeString('views.OpenChannel.openChannel')
                            : localeString('general.receive')
                    }
                    onPress={() =>
                        supportsChannels
                            ? navigation.navigate('OpenChannel')
                            : navigation.navigate('Receive', { forceLn: true })
                    }
                    palette={palette}
                />
            </View>
        );
    };

    private renderOnchainBody = (
        item: DataRow,
        palette: ReturnType<typeof getLayerCardPalette>,
        account?: string
    ) => {
        const { navigation, BalanceStore } = this.props;
        const { openSections } = this.state;

        const supportsCoinControl = Boolean(BackendUtils.supportsCoinControl());
        const supportsChannels = Boolean(
            BackendUtils.supportsChannelManagement()
        );
        const iconProps = {
            fill: palette.quickActionIcon,
            width: 20,
            height: 20
        };

        const quickActions: QuickActionItem[] = [
            {
                key: 'receive',
                label: localeString('general.receive'),
                icon: <Receive {...iconProps} />,
                onPress: () =>
                    navigation.navigate('Receive', {
                        account: account || 'default',
                        autoGenerateOnChain: true,
                        forceOnChain: true
                    })
            }
        ];

        if (supportsCoinControl) {
            quickActions.push({
                key: 'coins',
                label: localeString('general.coins'),
                icon: <Coins {...iconProps} />,
                onPress: () => navigation.navigate('CoinControl', { account })
            });
        }

        quickActions.push({
            key: 'send',
            label: localeString('general.send'),
            icon: <Send {...iconProps} />,
            onPress: () => navigation.navigate('Send')
        });

        const isDefaultOnchain = !account;
        const confirmed = Number(
            BalanceStore?.confirmedBlockchainBalance ??
                BalanceStore?.settledBlockchainBalance ??
                0
        );
        const unconfirmed = Number(
            BalanceStore?.unconfirmedBlockchainBalance ?? 0
        );
        const sectionKey = item.layer;
        const activeSection = openSections[sectionKey];

        const showOpenChannelFooter =
            isDefaultOnchain &&
            supportsChannels &&
            Number(BalanceStore?.settledBlockchainBalance || 0) > 0;

        return (
            <View>
                <LayerCardQuickActions
                    actions={quickActions}
                    palette={palette}
                />

                {isDefaultOnchain && (
                    <LayerCardSection
                        title={localeString(
                            'components.LayerBalances.balanceBreakdown'
                        )}
                        meta={
                            unconfirmed > 0
                                ? localeString('general.unconfirmed')
                                : localeString('general.confirmed')
                        }
                        expanded={activeSection === 'balance'}
                        onToggle={() =>
                            this.toggleSection(sectionKey, 'balance')
                        }
                        palette={palette}
                    >
                        <LayerCardItemRow
                            title={localeString('general.confirmed')}
                            leadingDotColor={palette.statusActive}
                            rightContent={
                                <Amount
                                    sats={confirmed}
                                    sensitive
                                    fontSize={14}
                                    colorOverride={palette.rowTitleText}
                                />
                            }
                            onPress={
                                supportsCoinControl
                                    ? () =>
                                          navigation.navigate('CoinControl', {
                                              account
                                          })
                                    : undefined
                            }
                            palette={palette}
                        />
                        {unconfirmed !== 0 && (
                            <LayerCardItemRow
                                title={localeString('general.unconfirmed')}
                                leadingDotColor={palette.statusPending}
                                rightContent={
                                    <Amount
                                        sats={unconfirmed}
                                        sensitive
                                        pending
                                        fontSize={14}
                                        colorOverride={palette.rowTitleText}
                                    />
                                }
                                palette={palette}
                            />
                        )}
                    </LayerCardSection>
                )}

                <LayerCardFooter
                    label={
                        showOpenChannelFooter
                            ? localeString('views.OpenChannel.openChannel')
                            : supportsCoinControl && !isDefaultOnchain
                            ? localeString('general.coins')
                            : localeString('general.receive')
                    }
                    onPress={() =>
                        showOpenChannelFooter
                            ? navigation.navigate('OpenChannel')
                            : supportsCoinControl && !isDefaultOnchain
                            ? navigation.navigate('CoinControl', { account })
                            : navigation.navigate('Receive', {
                                  account: account || 'default',
                                  autoGenerateOnChain: true,
                                  forceOnChain: true
                              })
                    }
                    palette={palette}
                />
            </View>
        );
    };

    private renderEcashBody = (
        item: DataRow,
        palette: ReturnType<typeof getLayerCardPalette>
    ) => {
        const { navigation } = this.props;
        const { openSections } = this.state;
        const mints = item.mints || [];
        const visibleMints = mints.slice(0, MAX_COLLAPSED_MINTS);
        const hiddenMintCount = mints.length - visibleMints.length;

        const iconProps = {
            fill: palette.quickActionIcon,
            width: 20,
            height: 20
        };

        const quickActions: QuickActionItem[] = [
            {
                key: 'receive',
                label: localeString('general.receive'),
                icon: <Receive {...iconProps} />,
                onPress: () => navigation.navigate('ReceiveEcash')
            },
            {
                key: 'mints',
                label: localeString('cashu.mints'),
                icon: <Mint {...iconProps} />,
                onPress: () =>
                    navigation.navigate('Mints', { account: undefined })
            },
            {
                key: 'sendEcash',
                label: localeString('cashu.sendEcash'),
                icon: <MintToken {...iconProps} />,
                onPress: () => navigation.navigate('SendEcash')
            },
            {
                key: 'send',
                label: localeString('general.send'),
                icon: <Send {...iconProps} />,
                onPress: () => navigation.navigate('Send')
            }
        ];

        const activeSection = openSections.Ecash;

        return (
            <View>
                <LayerCardQuickActions
                    actions={quickActions}
                    palette={palette}
                />

                {mints.length > 0 && (
                    <LayerCardSection
                        title={localeString('cashu.mints')}
                        meta={`${mints.length}`}
                        expanded={activeSection === 'mints'}
                        onToggle={() => this.toggleSection('Ecash', 'mints')}
                        palette={palette}
                    >
                        {visibleMints.map((mint) => (
                            <LayerCardItemRow
                                key={mint.url}
                                title={formatMintLabel(mint)}
                                rightContent={
                                    <Amount
                                        sats={mint.balance}
                                        sensitive
                                        fontSize={14}
                                        colorOverride={palette.rowTitleText}
                                    />
                                }
                                trailingAvatar={
                                    <MintAvatar
                                        iconUrl={mint.iconUrl}
                                        name={mint.name}
                                        mintUrl={mint.url}
                                        size="small"
                                    />
                                }
                                onPress={() => navigation.navigate('Mints')}
                                palette={palette}
                            />
                        ))}
                        {hiddenMintCount > 0 && (
                            <TouchableOpacity
                                style={styles.moreLink}
                                onPress={() => navigation.navigate('Mints')}
                                accessibilityRole="button"
                            >
                                <Text
                                    style={[
                                        styles.moreLinkText,
                                        { color: palette.rowMetaText }
                                    ]}
                                >
                                    {`${localeString(
                                        'components.LayerBalances.viewAllMints'
                                    )} (+${hiddenMintCount})`}
                                </Text>
                            </TouchableOpacity>
                        )}
                    </LayerCardSection>
                )}

                <LayerCardFooter
                    label={localeString('views.Cashu.AddMint.title')}
                    onPress={() => navigation.navigate('AddMint')}
                    palette={palette}
                />
            </View>
        );
    };

    private renderInteractiveCard = (item: DataRow) => {
        const { navigation, SyncStore } = this.props;
        const { expandedLayer } = this.state;

        const moreAccounts =
            item.layer ===
            localeString('components.LayerBalances.moreAccounts');
        const isEcash = item.layer === 'Ecash';
        const isSyncing = Boolean(SyncStore?.isSyncing);
        const blockedBySync = isSyncing && !isEcash && !moreAccounts;

        const palette = getLayerCardPalette(
            getLayerAccent(item.layer),
            isEcash ? getEcashRowColors() : false
        );

        const isExpanded =
            !moreAccounts &&
            !blockedBySync &&
            !(isEcash && item.needsConfig) &&
            expandedLayer === item.layer;

        const handleHeaderPress = () => {
            if (moreAccounts) {
                navigation.navigate('Accounts');
                return;
            }
            if (blockedBySync) {
                modalStore.toggleInfoModal({
                    text: localeString('views.Wallet.waitForSync')
                });
                return;
            }
            if (isEcash && item.needsConfig) {
                navigation.navigate('Mints');
                return;
            }
            this.toggleLayer(item.layer);
        };

        const expandable =
            !moreAccounts && !blockedBySync && !(isEcash && item.needsConfig);

        let body: React.ReactNode = null;
        if (expandable) {
            if (item.layer === 'Lightning') {
                body = this.renderLightningBody(palette);
            } else if (item.layer === 'On-chain') {
                body = this.renderOnchainBody(item, palette);
            } else if (isEcash) {
                body = this.renderEcashBody(item, palette);
            } else {
                body = this.renderOnchainBody(item, palette, item.layer);
            }
        }

        return (
            <LayerCard
                palette={palette}
                expanded={isExpanded}
                expandable={expandable}
                compact={moreAccounts}
                dimmed={blockedBySync || Boolean(isEcash && item.needsConfig)}
                onHeaderPress={handleHeaderPress}
                accessibilityLabel={getLayerDisplayTitle(item.layer)}
                headerLeft={
                    <CardHeaderLeft
                        item={item}
                        moreAccounts={moreAccounts}
                        headerText={palette.headerText}
                        headerSecondaryText={palette.headerSecondaryText}
                    />
                }
                headerRight={
                    <CardHeaderRight
                        item={item}
                        moreAccounts={moreAccounts}
                        headerText={palette.headerText}
                    />
                }
            >
                {body}
            </LayerCard>
        );
    };

    render() {
        const {
            BalanceStore,
            CashuStore,
            SettingsStore,
            navigation,
            value,
            lightning,
            offer,
            onRefresh,
            locked,
            consolidated,
            editMode
        } = this.props;

        const { settings } = SettingsStore!;
        const {
            totalBlockchainBalance,
            settledBlockchainBalance,
            lightningBalance
        } = BalanceStore!;
        const { totalBalanceSats, mintUrls, mintInfos, mintBalances } =
            CashuStore!;

        const otherAccounts = editMode
            ? this.props.UTXOsStore?.accounts
            : this.props.UTXOsStore?.accounts.filter(
                  (item: any) => !item.hidden
              );

        const DATA: DataRow[] = [];

        DATA.push({
            layer: 'Lightning',
            balance: Number(lightningBalance).toFixed(3)
        });

        if (BackendUtils.supportsOnchainReceiving()) {
            DATA.push({
                layer: 'On-chain',
                balance: Number(settledBlockchainBalance).toFixed(3)
            });
        }

        if (
            BackendUtils.supportsCashuWallet() &&
            settings?.ecash?.enableCashu
        ) {
            const mints: MintInfo[] =
                mintUrls?.map((mintUrl: string) => {
                    const mintInfo = mintInfos?.[mintUrl];
                    return {
                        url: mintUrl,
                        iconUrl: mintInfo?.icon_url,
                        name: mintInfo?.name,
                        balance: mintBalances?.[mintUrl] || 0
                    };
                }) || [];

            DATA.push({
                layer: 'Ecash',
                custodial: true,
                needsConfig: mintUrls?.length === 0,
                balance: Number(totalBalanceSats).toFixed(3),
                mints
            });
        }

        if (
            otherAccounts &&
            Object.keys(otherAccounts).length > 0 &&
            !consolidated
        ) {
            for (let i = 0; i < otherAccounts.length; i++) {
                if (!editMode && otherAccounts[i].hidden) i++;
                DATA.push({
                    layer: otherAccounts[i].name,
                    subtitle: otherAccounts[i].XFP,
                    balance: otherAccounts[i].balance || 0,
                    watchOnly: otherAccounts[i].watch_only || false,
                    hidden: otherAccounts[i].hidden || false
                });
            }
        }

        if (
            otherAccounts &&
            Object.keys(otherAccounts).length > 0 &&
            consolidated
        ) {
            let n = 0;
            for (let i = 0; i < otherAccounts.length; i++) {
                while (n < 1) {
                    DATA.push({
                        layer: otherAccounts[i].name,
                        subtitle: otherAccounts[i].XFP,
                        balance: otherAccounts[i].balance || 0,
                        watchOnly: otherAccounts[i].watch_only || false,
                        hidden: otherAccounts[i].hidden || false
                    });
                    n++;
                }
            }
        }

        if (
            otherAccounts &&
            Object.keys(otherAccounts).length > 1 &&
            consolidated
        ) {
            DATA.push({
                layer: localeString('components.LayerBalances.moreAccounts'),
                count: Object.keys(otherAccounts).length,
                balance: 0
            });
        }

        const isSelectionOrEditMode = Boolean(
            locked || editMode || value || lightning || offer
        );

        return (
            <View style={styles.container}>
                {lightningBalance === 0 && totalBlockchainBalance !== 0 && (
                    <Button
                        title={localeString(
                            'components.LayerBalances.moveFundsToLn'
                        )}
                        onPress={() => navigation.navigate('OpenChannel')}
                        secondary
                    />
                )}
                <FlatList
                    data={DATA}
                    ItemSeparatorComponent={() => (
                        <View style={styles.separator} />
                    )}
                    renderItem={({ item }) =>
                        isSelectionOrEditMode
                            ? this.renderLockedRow(item)
                            : this.renderInteractiveCard(item)
                    }
                    keyExtractor={(item, index) => `${item.layer}-${index}`}
                    style={[
                        styles.list,
                        consolidated && styles.consolidatedList
                    ]}
                    contentContainerStyle={styles.listContent}
                    onRefresh={() => onRefresh?.()}
                    refreshing={false}
                />
            </View>
        );
    }
}

const styles = StyleSheet.create({
    container: {
        flex: 1
    },
    flexOne: {
        flex: 1
    },
    list: {
        marginTop: 16
    },
    consolidatedList: {
        marginBottom: 85
    },
    listContent: {
        paddingBottom: 16
    },
    separator: {
        backgroundColor: 'transparent',
        height: 12
    },
    headerTextColumn: {
        flexDirection: 'column',
        flex: 1
    },
    layerIconSlot: {
        width: 54,
        height: 54,
        alignItems: 'center',
        justifyContent: 'center'
    },
    headerRightGroup: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    headerMintsRow: {
        marginTop: 5
    },
    rightContent: {
        alignItems: 'flex-end',
        justifyContent: 'center'
    },
    layerText: {
        backgroundColor: 'transparent',
        fontSize: 16,
        fontFamily: 'Roboto-Medium'
    },
    subtitleText: {
        backgroundColor: 'transparent',
        fontSize: 12,
        fontFamily: 'Roboto-Regular',
        marginTop: 2
    },
    pill: {
        marginTop: 4,
        alignSelf: 'flex-start'
    },
    pillRight: {
        marginTop: 4,
        alignSelf: 'flex-end'
    },
    eyeIcon: {
        alignSelf: 'center',
        margin: 15,
        marginLeft: 25
    },
    mintIconsContainer: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    mintIconWrapper: {
        width: 24,
        height: 24,
        borderRadius: 12,
        overflow: 'hidden',
        borderWidth: 1.5,
        borderColor: 'rgba(255,255,255,0.45)'
    },
    mintOverflowText: {
        fontSize: 12,
        fontFamily: 'Roboto-Medium',
        marginLeft: 4
    },
    emptyText: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular',
        paddingVertical: 6
    },
    moreLink: {
        paddingTop: 6,
        paddingBottom: 2
    },
    moreLinkText: {
        fontSize: 12,
        fontFamily: 'Roboto-Medium'
    },
    liquidityBarTrack: {
        flexDirection: 'row',
        height: 6,
        borderRadius: 3,
        overflow: 'hidden',
        marginBottom: 8
    },
    liquidityBarSegment: {
        height: '100%'
    }
});
