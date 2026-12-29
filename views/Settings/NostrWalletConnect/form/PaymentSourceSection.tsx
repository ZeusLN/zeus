import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Icon } from '@rneui/themed';

import EcashSvg from '../../../../components/SVG/EcashSvg';
import LightningSvg from '../../../../components/SVG/LightningSvg';

import { localeString } from '../../../../utils/LocaleUtils';
import NostrConnectUtils from '../../../../utils/NostrConnectUtils';
import { themeColor } from '../../../../utils/ThemeUtils';
import { numberWithCommas } from '../../../../utils/UnitsUtils';

import { ConnectionPaymentSourceType } from '../../../../models/NWCConnection';

import { FormSection } from './FormParts';

const PAYMENT_SOURCES: ConnectionPaymentSourceType[] = ['lightning', 'cashu'];

function PaymentSourceTile({
    source,
    balanceSats,
    selected,
    disabled,
    onPress
}: {
    source: ConnectionPaymentSourceType;
    balanceSats: number;
    selected: boolean;
    disabled?: boolean;
    onPress: () => void;
}) {
    const title = NostrConnectUtils.getPaymentSourceTitle(source);
    const balance = `${numberWithCommas(balanceSats)} ${localeString(
        'general.sats'
    )}`;
    return (
        <TouchableOpacity
            onPress={onPress}
            disabled={disabled}
            accessibilityRole="radio"
            accessibilityLabel={`${title}, ${balance}`}
            accessibilityState={{ checked: selected, disabled: !!disabled }}
            style={[
                styles.tile,
                {
                    backgroundColor: themeColor('secondary'),
                    borderColor: selected
                        ? themeColor('highlight')
                        : themeColor('secondary')
                }
            ]}
        >
            {/* sized so both circles are as large */}
            <View style={styles.icon}>
                {source === 'cashu' ? (
                    <EcashSvg width={32} height={32} />
                ) : (
                    <LightningSvg width={36} height={36} />
                )}
            </View>
            <View style={styles.tileText}>
                <Text
                    numberOfLines={1}
                    style={[styles.title, { color: themeColor('text') }]}
                >
                    {title}
                </Text>
                <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.7}
                    style={[
                        styles.balance,
                        { color: themeColor('secondaryText') }
                    ]}
                >
                    {balance}
                </Text>
            </View>
            {selected && (
                <View style={styles.check}>
                    <Icon
                        name="check-circle"
                        size={16}
                        color={themeColor('highlight')}
                    />
                </View>
            )}
        </TouchableOpacity>
    );
}

/** Which balance the connection spends from and receives to. */
export default function PaymentSourceSection({
    selected,
    getBalanceSats,
    disabled,
    onSelect
}: {
    selected: ConnectionPaymentSourceType;
    getBalanceSats: (source: ConnectionPaymentSourceType) => number;
    disabled?: boolean;
    onSelect: (source: ConnectionPaymentSourceType) => void;
}) {
    return (
        <FormSection
            title={localeString(
                'views.Settings.NostrWalletConnect.paymentSource'
            )}
            description={localeString(
                'views.Settings.NostrWalletConnect.paymentSourceDescription'
            )}
        >
            <View style={styles.tiles} accessibilityRole="radiogroup">
                {PAYMENT_SOURCES.map((source) => (
                    <PaymentSourceTile
                        key={source}
                        source={source}
                        balanceSats={getBalanceSats(source)}
                        selected={source === selected}
                        disabled={disabled}
                        onPress={() => onSelect(source)}
                    />
                ))}
            </View>
        </FormSection>
    );
}

const styles = StyleSheet.create({
    tiles: {
        flexDirection: 'row',
        gap: 10,
        marginTop: 10,
        marginHorizontal: 10
    },
    tile: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        minHeight: 56,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderWidth: 1.5,
        borderRadius: 8
    },
    icon: {
        width: 32,
        alignItems: 'center'
    },
    tileText: {
        flex: 1,
        gap: 2
    },
    title: {
        fontFamily: 'Roboto-Medium',
        fontSize: 15,
        // clear of the check
        marginRight: 14
    },
    balance: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13
    },
    check: {
        position: 'absolute',
        top: 6,
        right: 6
    }
});
