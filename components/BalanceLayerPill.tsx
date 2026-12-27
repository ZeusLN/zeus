import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { inject, observer } from 'mobx-react';

import BalanceStore from '../stores/BalanceStore';
import CashuStore from '../stores/CashuStore';
import SettingsStore from '../stores/SettingsStore';
import UTXOsStore from '../stores/UTXOsStore';

import BackendUtils from '../utils/BackendUtils';
import { localeString } from '../utils/LocaleUtils';
import { isLightTheme, themeColor } from '../utils/ThemeUtils';

import CaretRight from '../assets/images/SVG/Caret Right.svg';
import EcashSvg from './SVG/EcashSvg';
import LightningSvg from './SVG/LightningSvg';
import MatiSvg from './SVG/MatiSvg';
import OnChainSvg from './SVG/OnChainSvg';

export type ActiveBalanceLayer =
    | 'lightning'
    | 'onchain'
    | 'ecash'
    | 'watchOnly';

interface BalanceLayerPillProps {
    navigation: NativeStackNavigationProp<any, any>;
    BalanceStore?: BalanceStore;
    CashuStore?: CashuStore;
    SettingsStore?: SettingsStore;
    UTXOsStore?: UTXOsStore;
}

function safeIsLight(): boolean {
    try {
        return Boolean(isLightTheme());
    } catch {
        return false;
    }
}

export function getActiveBalanceLayers({
    lightningBalance,
    settledBlockchainBalance,
    ecashBalance,
    enableCashu,
    accounts = []
}: {
    lightningBalance?: number | string;
    settledBlockchainBalance?: number | string;
    ecashBalance?: number | string;
    enableCashu?: boolean;
    accounts?: Array<{
        balance?: number | string;
        watch_only?: boolean;
        hidden?: boolean;
    }>;
}): ActiveBalanceLayer[] {
    const layers: ActiveBalanceLayer[] = [];

    if (Number(lightningBalance || 0) > 0) {
        layers.push('lightning');
    }

    const visibleAccounts = accounts.filter((acc) => !acc?.hidden);
    const hasNonWatchOnlyAccountBalance = visibleAccounts.some(
        (acc) => !acc.watch_only && Number(acc.balance || 0) > 0
    );
    const hasWatchOnlyAccountBalance = visibleAccounts.some(
        (acc) => acc.watch_only && Number(acc.balance || 0) > 0
    );

    if (
        BackendUtils.supportsOnchainReceiving() &&
        (Number(settledBlockchainBalance || 0) > 0 ||
            hasNonWatchOnlyAccountBalance)
    ) {
        layers.push('onchain');
    }

    if (
        BackendUtils.supportsCashuWallet() &&
        enableCashu &&
        Number(ecashBalance || 0) > 0
    ) {
        layers.push('ecash');
    }

    if (hasWatchOnlyAccountBalance) {
        layers.push('watchOnly');
    }

    return layers;
}

const renderLayerIcon = (layer: ActiveBalanceLayer) => {
    switch (layer) {
        case 'lightning':
            return <LightningSvg width={44} height={44} />;
        case 'onchain':
            return <OnChainSvg width={44} height={44} />;
        case 'ecash':
            return <EcashSvg width={44} height={44} />;
        case 'watchOnly':
            return <MatiSvg width={44} height={44} />;
    }
};

const BalanceLayerPill = inject(
    'BalanceStore',
    'CashuStore',
    'SettingsStore',
    'UTXOsStore'
)(
    observer(
        ({
            navigation,
            BalanceStore,
            CashuStore,
            SettingsStore,
            UTXOsStore
        }: BalanceLayerPillProps) => {
            const layers = getActiveBalanceLayers({
                lightningBalance: BalanceStore?.lightningBalance,
                settledBlockchainBalance:
                    BalanceStore?.settledBlockchainBalance,
                ecashBalance: CashuStore?.totalBalanceSats,
                enableCashu: SettingsStore?.settings?.ecash?.enableCashu,
                accounts: UTXOsStore?.accounts || []
            });

            const light = safeIsLight();
            const hasBalances = layers.length > 0;
            const pillBg = light ? '#F3F4F6' : themeColor('secondary');
            const pillBorder = light
                ? 'rgba(17, 24, 39, 0.10)'
                : 'rgba(255, 255, 255, 0.12)';
            const labelColor = hasBalances
                ? themeColor('text')
                : themeColor('secondaryText');
            const chevronColor = themeColor('secondaryText');

            return (
                <View style={styles.wrapper}>
                    <TouchableOpacity
                        style={[
                            styles.pill,
                            {
                                backgroundColor: pillBg,
                                borderColor: pillBorder
                            },
                            hasBalances
                                ? styles.pillWithIcons
                                : styles.mutedPill
                        ]}
                        onPress={() => navigation.navigate('Accounts')}
                        activeOpacity={0.75}
                        accessibilityRole="button"
                        accessibilityLabel={localeString('general.balances')}
                        testID="balance-layer-pill"
                    >
                        {hasBalances && (
                            <View style={styles.iconsRow}>
                                {layers.map((layer, index) => (
                                    <View
                                        key={layer}
                                        style={[
                                            styles.iconWrap,
                                            {
                                                borderColor: pillBg,
                                                // eslint-disable-next-line zeus/no-negative-layout-offset -- intentional: overlapping layer badges
                                                marginLeft: index > 0 ? -10 : 0,
                                                zIndex: layers.length - index
                                            }
                                        ]}
                                    >
                                        {renderLayerIcon(layer)}
                                    </View>
                                ))}
                            </View>
                        )}
                        <Text
                            style={[
                                styles.label,
                                { color: labelColor },
                                hasBalances && styles.labelWithIcons
                            ]}
                        >
                            {localeString('general.balances')}
                        </Text>
                        <CaretRight
                            fill={chevronColor}
                            width={10}
                            height={10}
                        />
                    </TouchableOpacity>
                </View>
            );
        }
    )
);

export default BalanceLayerPill;

const styles = StyleSheet.create({
    wrapper: {
        alignItems: 'center',
        marginTop: 14
    },
    pill: {
        flexDirection: 'row',
        alignItems: 'center',
        borderRadius: 999,
        borderWidth: 1,
        paddingVertical: 7,
        paddingLeft: 14,
        paddingRight: 14
    },
    pillWithIcons: {
        paddingVertical: 2,
        paddingLeft: 4,
        paddingRight: 14
    },
    mutedPill: {
        opacity: 0.75
    },
    iconsRow: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    iconWrap: {
        width: 38,
        height: 38,
        borderRadius: 19,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden'
    },
    label: {
        fontSize: 14,
        fontFamily: 'Roboto-Medium',
        marginRight: 6
    },
    labelWithIcons: {
        marginLeft: 10
    }
});
