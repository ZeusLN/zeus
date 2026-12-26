import * as React from 'react';
import {
    Modal,
    ScrollView,
    StyleSheet,
    TouchableOpacity,
    View
} from 'react-native';
import { Icon } from '@rneui/themed';

import Amount from '../Amount';
import Button from '../Button';
import Text from '../Text';
import type { P2mrUpgradeSummary } from '../../utils/P2mrUpgradeUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';

interface P2mrUpgradeModalProps {
    isOpen: boolean;
    summary: P2mrUpgradeSummary;
    configuredAddressType?: string | null;
    tripwireActive?: boolean;
    loading?: boolean;
    errorMessage?: string | null;
    onUpgradeCoins: () => void;
    onSwitchAddressType?: () => void;
    onReviewCoins?: () => void;
    onDismiss: () => void;
}

export default function P2mrUpgradeModal({
    isOpen,
    summary,
    configuredAddressType,
    tripwireActive = false,
    loading = false,
    errorMessage,
    onUpgradeCoins,
    onSwitchAddressType,
    onReviewCoins,
    onDismiss
}: P2mrUpgradeModalProps) {
    if (!isOpen) return null;

    const isAddressClassical = configuredAddressType === '0';
    const needsAction = summary.hasClassicalUtxos || isAddressClassical;
    const accentColor = needsAction
        ? tripwireActive
            ? themeColor('warning')
            : themeColor('highlight')
        : themeColor('success');
    const medallionBg = needsAction
        ? tripwireActive
            ? 'rgba(225, 76, 76, 0.16)'
            : 'rgba(255, 209, 102, 0.16)'
        : 'rgba(70, 190, 67, 0.16)';

    const existingBody = summary.hasClassicalUtxos
        ? summary.classicalCount === 1
            ? localeString('views.UTXOs.p2mr.upgradeModalExistingSingle')
            : localeString('views.UTXOs.p2mr.upgradeModalExistingPlural', {
                  count: summary.classicalCount
              })
        : localeString('views.UTXOs.p2mr.upgradeModalExistingNone');

    return (
        <Modal
            visible={isOpen}
            transparent={true}
            animationType="fade"
            onRequestClose={onDismiss}
        >
            <View style={styles.backdrop} testID="p2mr-upgrade-modal">
                <View
                    style={[
                        styles.card,
                        { backgroundColor: themeColor('modalBackground') }
                    ]}
                >
                    <ScrollView showsVerticalScrollIndicator={false}>
                        <View style={styles.hero}>
                            <View
                                style={[
                                    styles.medallion,
                                    { backgroundColor: medallionBg }
                                ]}
                            >
                                <Icon
                                    name={
                                        needsAction
                                            ? 'security'
                                            : 'verified-user'
                                    }
                                    type="material"
                                    size={32}
                                    color={accentColor}
                                />
                            </View>
                            <Text
                                style={{
                                    ...styles.title,
                                    color: themeColor('text')
                                }}
                            >
                                {localeString(
                                    'views.UTXOs.p2mr.upgradeModalTitle'
                                )}
                            </Text>
                            <Text
                                style={{
                                    ...styles.intro,
                                    color: themeColor('secondaryText')
                                }}
                            >
                                {localeString(
                                    'views.UTXOs.p2mr.upgradeModalIntro'
                                )}
                            </Text>
                        </View>

                        <View
                            style={[
                                styles.infoCard,
                                {
                                    backgroundColor: themeColor('secondary'),
                                    borderColor: isAddressClassical
                                        ? themeColor('highlight')
                                        : themeColor('separator')
                                }
                            ]}
                        >
                            <View style={styles.infoRowHeader}>
                                <Icon
                                    name={
                                        isAddressClassical
                                            ? 'warning'
                                            : 'verified-user'
                                    }
                                    type="material"
                                    size={18}
                                    color={
                                        isAddressClassical
                                            ? themeColor('highlight')
                                            : themeColor('success')
                                    }
                                    containerStyle={styles.infoIcon}
                                />
                                <Text
                                    style={{
                                        ...styles.infoTitle,
                                        color: themeColor('text')
                                    }}
                                >
                                    {localeString(
                                        'views.UTXOs.p2mr.upgradeModalNewTitle'
                                    )}
                                </Text>
                            </View>
                            <Text
                                style={{
                                    ...styles.infoBody,
                                    color: themeColor('secondaryText')
                                }}
                            >
                                {localeString(
                                    'views.UTXOs.p2mr.upgradeModalNewBody'
                                )}
                            </Text>
                            {isAddressClassical && (
                                <Text
                                    style={{
                                        ...styles.infoHighlightNote,
                                        color: themeColor('highlight')
                                    }}
                                >
                                    {localeString(
                                        'views.UTXOs.p2mr.upgradeModalNewSegwitNote'
                                    )}
                                </Text>
                            )}
                        </View>

                        <View
                            style={[
                                styles.infoCard,
                                {
                                    backgroundColor: themeColor('secondary'),
                                    borderColor: summary.hasClassicalUtxos
                                        ? accentColor
                                        : themeColor('separator')
                                }
                            ]}
                        >
                            <View style={styles.infoRowHeader}>
                                <Icon
                                    name={
                                        summary.hasClassicalUtxos
                                            ? tripwireActive
                                                ? 'error'
                                                : 'warning'
                                            : 'verified-user'
                                    }
                                    type="material"
                                    size={18}
                                    color={
                                        summary.hasClassicalUtxos
                                            ? accentColor
                                            : themeColor('success')
                                    }
                                    containerStyle={styles.infoIcon}
                                />
                                <Text
                                    style={{
                                        ...styles.infoTitle,
                                        color: themeColor('text')
                                    }}
                                >
                                    {localeString(
                                        'views.UTXOs.p2mr.upgradeModalExistingTitle'
                                    )}
                                </Text>
                                {summary.hasClassicalUtxos && (
                                    <View
                                        style={[
                                            styles.amountPill,
                                            { backgroundColor: medallionBg }
                                        ]}
                                    >
                                        <Amount
                                            sats={summary.classicalAmountSats}
                                            sensitive
                                            fontSize={12}
                                        />
                                    </View>
                                )}
                            </View>
                            <Text
                                style={{
                                    ...styles.infoBody,
                                    color: themeColor('secondaryText')
                                }}
                            >
                                {existingBody}
                            </Text>
                            {summary.hasClassicalUtxos && (
                                <Text
                                    style={{
                                        ...styles.feeNote,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.UTXOs.p2mr.upgradeModalFeeNote'
                                    )}
                                </Text>
                            )}
                        </View>

                        {!!errorMessage && (
                            <Text
                                style={{
                                    ...styles.errorText,
                                    color: themeColor('warning')
                                }}
                            >
                                {errorMessage}
                            </Text>
                        )}

                        {summary.hasClassicalUtxos ? (
                            <>
                                <View testID="p2mr-upgrade-coins-cta">
                                    <Button
                                        title={localeString(
                                            'views.UTXOs.p2mr.upgradeCoinsCta'
                                        )}
                                        disabled={loading}
                                        onPress={onUpgradeCoins}
                                        containerStyle={styles.buttonContainer}
                                        buttonStyle={{
                                            backgroundColor:
                                                themeColor('success')
                                        }}
                                        titleStyle={{
                                            color: themeColor('buttonText')
                                        }}
                                    />
                                </View>
                                {onReviewCoins && (
                                    <View testID="p2mr-review-coins-cta">
                                        <Button
                                            secondary
                                            title={localeString(
                                                'views.UTXOs.p2mr.reviewCoinsCta'
                                            )}
                                            disabled={loading}
                                            onPress={onReviewCoins}
                                            containerStyle={
                                                styles.buttonContainer
                                            }
                                            buttonStyle={{
                                                backgroundColor:
                                                    'rgba(142, 148, 160, 0.28)'
                                            }}
                                            titleStyle={{
                                                color: themeColor('text')
                                            }}
                                        />
                                    </View>
                                )}
                                <TouchableOpacity
                                    testID="p2mr-upgrade-dismiss"
                                    disabled={loading}
                                    onPress={onDismiss}
                                    style={styles.dismissLink}
                                >
                                    <Text
                                        style={{
                                            ...styles.dismissText,
                                            color: themeColor('secondaryText')
                                        }}
                                    >
                                        {localeString(
                                            'views.UTXOs.p2mr.notNowCta'
                                        )}
                                    </Text>
                                </TouchableOpacity>
                            </>
                        ) : isAddressClassical && onSwitchAddressType ? (
                            <>
                                <View testID="p2mr-switch-address-cta">
                                    <Button
                                        title={localeString(
                                            'views.UTXOs.p2mr.switchAddressCta'
                                        )}
                                        disabled={loading}
                                        onPress={onSwitchAddressType}
                                        containerStyle={styles.buttonContainer}
                                        buttonStyle={{
                                            backgroundColor:
                                                themeColor('success')
                                        }}
                                        titleStyle={{
                                            color: themeColor('buttonText')
                                        }}
                                    />
                                </View>
                                <TouchableOpacity
                                    testID="p2mr-upgrade-dismiss"
                                    disabled={loading}
                                    onPress={onDismiss}
                                    style={styles.dismissLink}
                                >
                                    <Text
                                        style={{
                                            ...styles.dismissText,
                                            color: themeColor('secondaryText')
                                        }}
                                    >
                                        {localeString(
                                            'views.UTXOs.p2mr.notNowCta'
                                        )}
                                    </Text>
                                </TouchableOpacity>
                            </>
                        ) : (
                            <View testID="p2mr-upgrade-got-it">
                                <Button
                                    title={localeString(
                                        'views.UTXOs.p2mr.gotItCta'
                                    )}
                                    onPress={onDismiss}
                                    containerStyle={styles.buttonContainerLast}
                                />
                            </View>
                        )}
                    </ScrollView>
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    backdrop: {
        flex: 1,
        backgroundColor: 'rgba(0, 0, 0, 0.72)',
        justifyContent: 'center',
        alignItems: 'center',
        paddingHorizontal: 16
    },
    card: {
        borderRadius: 20,
        padding: 20,
        width: '100%',
        maxHeight: '86%'
    },
    hero: {
        alignItems: 'center',
        marginBottom: 14
    },
    medallion: {
        width: 56,
        height: 56,
        borderRadius: 28,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 10
    },
    title: {
        fontFamily: 'Roboto-Bold',
        fontSize: 19,
        textAlign: 'center',
        marginBottom: 6
    },
    intro: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13,
        lineHeight: 19,
        textAlign: 'center'
    },
    infoCard: {
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
        marginBottom: 10
    },
    infoRowHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 4
    },
    infoIcon: {
        marginRight: 8
    },
    infoTitle: {
        fontFamily: 'Roboto-Bold',
        fontSize: 14,
        flex: 1
    },
    amountPill: {
        borderRadius: 10,
        paddingHorizontal: 8,
        paddingVertical: 2
    },
    infoBody: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12.5,
        lineHeight: 18
    },
    infoHighlightNote: {
        fontFamily: 'Roboto-Medium',
        fontSize: 12,
        lineHeight: 17,
        marginTop: 6
    },
    feeNote: {
        fontFamily: 'Roboto-Regular',
        fontSize: 11.5,
        lineHeight: 16,
        marginTop: 6,
        opacity: 0.85
    },
    errorText: {
        fontFamily: 'Roboto-Medium',
        fontSize: 12,
        textAlign: 'center',
        marginBottom: 10
    },
    buttonContainer: {
        width: '100%',
        marginTop: 4,
        marginBottom: 10
    },
    buttonContainerLast: {
        width: '100%',
        marginTop: 6
    },
    dismissLink: {
        marginTop: 4,
        alignItems: 'center',
        paddingVertical: 6
    },
    dismissText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13
    }
});
