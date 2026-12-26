import * as React from 'react';
import { Text, View } from 'react-native';
import { Icon } from '@rneui/themed';

import { Body } from '../../components/text/Body';
import { BalanceBar } from '../../components/Channels/BalanceBar';
import { Row } from '../../components/layout/Row';
import Amount from '../Amount';
import { resolveSecurityCueColor } from '../SecurityStrengthIndicator';
import { Tag } from './Tag';
import { Status, ExpirationStatus } from '../../models/Status';
import type { ChannelCryptoType } from '../../ldknode/LdkNode.d';

import { getChannelTierTitle } from '../../utils/ChannelCryptoUtils';
import PrivacyUtils from './../../utils/PrivacyUtils';
import {
    getChannelCryptoSecurityCue,
    isTripwireEffectiveActive
} from '../../utils/QuantumTripwireUtils';
import { themeColor } from './../../utils/ThemeUtils';

import { settingsStore } from '../../stores/Stores';

import ClockIcon from '../../assets/images/SVG/Clock.svg';
import HourglassIcon from '../../assets/images/SVG/Hourglass.svg';
import { localeString } from './../../utils/LocaleUtils';

export function ChannelItem({
    title,
    secondTitle,
    localBalance,
    remoteBalance,
    sendingCapacity,
    receivingCapacity,
    inboundReserve = 0,
    outboundReserve = 0,
    largestTotal,
    status,
    expirationStatus,
    pendingHTLCs,
    pendingTimelock,
    noBorder,
    hideLabels,
    selected,
    highlightLabels,
    isBelowReserve,
    statusSuffix,
    channelCryptoType,
    showSecurityCue,
    cryptoTypeBadge,
    cryptoTypeColor,
    isTruc
}: {
    title?: string;
    secondTitle?: string;
    localBalance: string | number;
    remoteBalance: string | number;
    sendingCapacity?: string | number;
    receivingCapacity?: string | number;
    inboundReserve?: string | number;
    outboundReserve?: string | number;
    largestTotal?: number;
    status?: Status;
    expirationStatus?: ExpirationStatus;
    pendingHTLCs?: boolean;
    pendingTimelock?: string;
    noBorder?: boolean;
    hideLabels?: boolean;
    selected?: boolean;
    highlightLabels?: boolean;
    isBelowReserve?: boolean;
    statusSuffix?: string;
    channelCryptoType?: ChannelCryptoType | string | null;
    showSecurityCue?: boolean;
    cryptoTypeBadge?: string | null;
    cryptoTypeColor?: string | null;
    isTruc?: boolean;
}) {
    const { settings } = settingsStore;
    const { privacy } = settings;
    const lurkerMode = (privacy && privacy.lurkerMode) || false;
    const tripwireActive = isTripwireEffectiveActive(settings?.postQuantum);
    const securityCue = showSecurityCue
        ? getChannelCryptoSecurityCue(channelCryptoType, tripwireActive)
        : null;
    const tierTitle = showSecurityCue
        ? getChannelTierTitle(channelCryptoType)
        : null;

    const isOffline =
        status === Status.Offline ||
        status === Status.Closing ||
        status === Status.Opening;

    const percentOfLargest = largestTotal
        ? (Number(localBalance) + Number(remoteBalance)) / largestTotal
        : 1.0;

    const safeLocalBalance = Number(localBalance) || 0;
    const safeSendingCapacity = Number(sendingCapacity || localBalance) || 0;
    const safeReceivingCapacity =
        Number(receivingCapacity || remoteBalance) || 0;
    const outboundSats = isBelowReserve
        ? safeLocalBalance
        : safeSendingCapacity;
    const inboundSats = safeReceivingCapacity;

    return (
        <View
            style={{
                padding: 16,
                justifyContent: 'space-around',
                borderBottomColor: themeColor('secondary'),
                borderBottomWidth: noBorder ? 0 : 1,
                backgroundColor: selected ? themeColor('background') : undefined
            }}
        >
            <Row justify="space-between">
                {title && (
                    <View style={{ flex: 1, paddingRight: 10 }}>
                        <Body
                            color={
                                selected
                                    ? 'highlight'
                                    : highlightLabels
                                    ? 'outbound'
                                    : 'text'
                            }
                            bold={selected}
                        >
                            {`${
                                typeof title === 'string' &&
                                PrivacyUtils.sensitiveValue({ input: title })
                            }`}
                        </Body>
                    </View>
                )}
                {secondTitle && (
                    <View style={{ flex: 1, alignItems: 'flex-end' }}>
                        <Body
                            color={
                                selected
                                    ? 'highlight'
                                    : highlightLabels
                                    ? 'inbound'
                                    : 'text'
                            }
                            bold={selected}
                        >
                            {secondTitle}
                        </Body>
                    </View>
                )}
                {pendingHTLCs ? (
                    <View style={{ flexDirection: 'row', marginRight: 5 }}>
                        <HourglassIcon
                            fill={themeColor('highlight')}
                            width={17}
                            height={17}
                            style={{ marginRight: 5 }}
                        />
                    </View>
                ) : null}
                {pendingTimelock ? (
                    <View style={{ flexDirection: 'row', marginRight: 5 }}>
                        <ClockIcon
                            color={themeColor('bitcoin')}
                            width={17}
                            height={17}
                            style={{ marginRight: 5 }}
                        />
                        <Body small={true}>{pendingTimelock}</Body>
                    </View>
                ) : null}
                {securityCue ? (
                    <View
                        testID="channel-item-security-cue"
                        accessible
                        accessibilityLabel={tierTitle || undefined}
                        style={{
                            justifyContent: 'center',
                            alignItems: 'center',
                            marginRight: 8
                        }}
                    >
                        <Icon
                            name={securityCue.iconName}
                            type="material"
                            size={18}
                            color={resolveSecurityCueColor(securityCue.tone)}
                        />
                    </View>
                ) : null}
                {!showSecurityCue && cryptoTypeBadge ? (
                    <View
                        style={{
                            borderWidth: 1,
                            borderColor:
                                cryptoTypeColor || themeColor('highlight'),
                            borderRadius: 10,
                            paddingHorizontal: 7,
                            paddingVertical: 2,
                            marginRight: 6,
                            alignSelf: 'center'
                        }}
                    >
                        <Text
                            style={{
                                fontFamily: 'Roboto-Regular',
                                fontSize: 11,
                                color:
                                    cryptoTypeColor || themeColor('highlight')
                            }}
                        >
                            {isTruc
                                ? `${cryptoTypeBadge} · TRUC`
                                : cryptoTypeBadge}
                        </Text>
                    </View>
                ) : null}
                {expirationStatus && <Tag status={expirationStatus} />}
                {status && <Tag status={status} suffix={statusSuffix} />}
            </Row>
            {Number(localBalance) >= 0 &&
                Number(remoteBalance) >= 0 &&
                !(
                    Number(localBalance) === 0 && Number(remoteBalance) === 0
                ) && (
                    <Row style={{ marginTop: 15, marginBottom: 15 }}>
                        <BalanceBar
                            outbound={
                                lurkerMode ? 50 : Number(localBalance) || 0
                            }
                            inbound={
                                lurkerMode ? 50 : Number(remoteBalance) || 0
                            }
                            outboundReserve={
                                lurkerMode ? 0 : Number(outboundReserve) || 0
                            }
                            inboundReserve={
                                lurkerMode ? 0 : Number(inboundReserve) || 0
                            }
                            offline={isOffline}
                            percentOfLargest={percentOfLargest}
                            showProportionally={lurkerMode ? false : true}
                        />
                    </Row>
                )}
            {!hideLabels && (
                <Row justify="space-between">
                    <Amount
                        sats={outboundSats}
                        sensitive
                        accessible
                        accessibilityLabel={localeString(
                            'views.Channel.outboundCapacity'
                        )}
                        colorOverride={
                            highlightLabels ? themeColor('outbound') : undefined
                        }
                        color={isBelowReserve ? 'warningReserve' : undefined}
                    />
                    <Amount
                        sats={inboundSats}
                        sensitive
                        accessible
                        accessibilityLabel={localeString(
                            'views.Channel.inboundCapacity'
                        )}
                        colorOverride={
                            highlightLabels ? themeColor('inbound') : undefined
                        }
                    />
                </Row>
            )}
        </View>
    );
}
