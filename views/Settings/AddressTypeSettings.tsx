import * as React from 'react';
import { ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Header from '../../components/Header';
import Screen from '../../components/Screen';
import SecurityStrengthIndicator from '../../components/SecurityStrengthIndicator';
import Text from '../../components/Text';
import WeakenedSettingConfirmModal from '../../components/Modals/WeakenedSettingConfirmModal';

import SettingsStore from '../../stores/SettingsStore';
import BackendUtils from '../../utils/BackendUtils';
import { localeString } from '../../utils/LocaleUtils';
import {
    SecurityCueSpec,
    getAddressSecurityCue,
    isAddressTypeWeakened,
    isTripwireEffectiveActive
} from '../../utils/QuantumTripwireUtils';
import { themeColor } from '../../utils/ThemeUtils';

export interface AddressTypeOption {
    key: string;
    value: string;
    description: string;
    secondaryDescription?: string;
    badge?: string;
    badgeTone?: 'highlight' | 'success' | 'muted';
    securityCue?: SecurityCueSpec;
}

export function getAddressTypeOptions(
    tripwireActive: boolean = false
): AddressTypeOption[] {
    const options: AddressTypeOption[] = [];
    const supportsP2mr = BackendUtils.supportsP2mr();

    if (supportsP2mr) {
        options.push({
            key: localeString('views.Receive.p2mrKey'),
            value: '5',
            description: localeString('views.Receive.p2mrDescription'),
            badge: !tripwireActive
                ? localeString('views.Channels.protection.recommended')
                : undefined,
            badgeTone: 'success',
            securityCue: getAddressSecurityCue('5', tripwireActive)
        });
        options.push({
            key: localeString('views.Receive.p2mrLowestFeeKey'),
            value: '7',
            description: localeString('views.Receive.p2mrLowestFeeDescription'),
            securityCue: getAddressSecurityCue('7', tripwireActive)
        });
        options.push({
            key: localeString('views.Receive.p2mrTripleKey'),
            value: '6',
            description: localeString('views.Receive.p2mrTripleDescription'),
            badge: tripwireActive
                ? localeString('views.Channels.protection.recommended')
                : undefined,
            badgeTone: 'success',
            securityCue: getAddressSecurityCue('6', tripwireActive)
        });
        options.push({
            key: localeString('views.Receive.p2wkhKey'),
            value: '0',
            description: localeString('views.Receive.p2wkhDescription'),
            secondaryDescription: localeString(
                'views.Receive.p2wkhTestPeriodNote'
            ),
            badge: localeString('views.Settings.PostQuantum.discouragedBadge'),
            badgeTone: 'muted',
            securityCue: getAddressSecurityCue('0', tripwireActive)
        });
        return options;
    }

    if (BackendUtils.supportsNestedSegWit()) {
        options.push({
            key: localeString('views.Receive.np2wkhKey'),
            value: '1',
            description: BackendUtils.supportsTaproot()
                ? localeString('views.Receive.np2wkhDescription')
                : localeString('views.Receive.np2wkhDescriptionAlt')
        });
    }

    options.push({
        key: localeString('views.Receive.p2wkhKey'),
        value: '0',
        description: localeString('views.Receive.p2wkhDescription')
    });

    if (BackendUtils.supportsTaproot()) {
        options.push({
            key: localeString('views.Receive.p2trKey'),
            value: '4',
            description: localeString('views.Receive.p2trDescription')
        });
    }

    return options;
}

export function resolveConfiguredAddressType(
    configuredAddressType?: string
): string {
    if (BackendUtils.supportsP2mr()) {
        return configuredAddressType === '5' ||
            configuredAddressType === '7' ||
            configuredAddressType === '6' ||
            configuredAddressType === '0'
            ? configuredAddressType
            : '5';
    }
    if (
        configuredAddressType === '5' ||
        configuredAddressType === '7' ||
        configuredAddressType === '6'
    ) {
        return '0';
    }
    return configuredAddressType || '0';
}

export function getConfiguredAddressType(settings?: {
    invoices?: { addressType?: string };
    postQuantum?: { addressType?: string };
}): string {
    const raw = BackendUtils.supportsP2mr()
        ? settings?.postQuantum?.addressType
        : settings?.invoices?.addressType;
    return resolveConfiguredAddressType(raw);
}

interface AddressTypeSettingsRouteParams {
    selectedAddressType?: string;
    persistToSettings?: boolean;
    returnTo?: string;
}

interface AddressTypeSettingsProps {
    navigation: NativeStackNavigationProp<any, any>;
    route?: Route<'AddressTypeSettings', AddressTypeSettingsRouteParams>;
    SettingsStore: SettingsStore;
}

interface AddressTypeSettingsState {
    selectedAddressType: string;
    pendingWeakenedValue: string | null;
}

@inject('SettingsStore')
@observer
export default class AddressTypeSettings extends React.Component<
    AddressTypeSettingsProps,
    AddressTypeSettingsState
> {
    constructor(props: AddressTypeSettingsProps) {
        super(props);
        const initial =
            props.route?.params?.selectedAddressType ||
            getConfiguredAddressType(props.SettingsStore.settings);
        this.state = {
            selectedAddressType: initial,
            pendingWeakenedValue: null
        };
    }

    applySelection = async (value: string) => {
        const { navigation, route, SettingsStore } = this.props;
        const persistToSettings = route?.params?.persistToSettings ?? true;
        const returnTo = route?.params?.returnTo;

        this.setState({
            selectedAddressType: value,
            pendingWeakenedValue: null
        });

        if (persistToSettings) {
            if (BackendUtils.supportsP2mr()) {
                await SettingsStore.updateSettingsGroup('postQuantum', {
                    addressType: value
                });
            } else {
                await SettingsStore.updateSettingsGroup('invoices', {
                    addressType: value
                });
            }
        }

        if (returnTo) {
            navigation.goBack();
            navigation.navigate({
                name: returnTo,
                params: { selectedAddressType: value },
                merge: true
            });
            return;
        }

        navigation.goBack();
    };

    handleSelect = async (value: string) => {
        const tripwireActive =
            BackendUtils.supportsP2mr() &&
            isTripwireEffectiveActive(
                this.props.SettingsStore.settings?.postQuantum
            );
        if (tripwireActive && isAddressTypeWeakened(value)) {
            this.setState({ pendingWeakenedValue: value });
            return;
        }
        await this.applySelection(value);
    };

    render() {
        const { navigation, SettingsStore } = this.props;
        const { selectedAddressType, pendingWeakenedValue } = this.state;
        const tripwireActive =
            BackendUtils.supportsP2mr() &&
            isTripwireEffectiveActive(SettingsStore.settings?.postQuantum);
        const options = getAddressTypeOptions(tripwireActive);

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Receive.addressType'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <ScrollView
                    style={styles.scroll}
                    contentContainerStyle={styles.content}
                >
                    {options.map((option) => {
                        const isSelected = option.value === selectedAddressType;
                        return (
                            <TouchableOpacity
                                key={option.value}
                                testID={`address-type-option-${option.value}`}
                                accessibilityRole="radio"
                                accessibilityState={{ checked: isSelected }}
                                onPress={() => this.handleSelect(option.value)}
                                style={[
                                    styles.card,
                                    {
                                        backgroundColor:
                                            themeColor('secondary'),
                                        borderColor: isSelected
                                            ? themeColor('highlight')
                                            : 'transparent'
                                    }
                                ]}
                            >
                                <View style={styles.cardRow}>
                                    <View
                                        style={[
                                            styles.radioOuter,
                                            {
                                                borderColor: isSelected
                                                    ? themeColor('highlight')
                                                    : themeColor(
                                                          'secondaryText'
                                                      )
                                            }
                                        ]}
                                    >
                                        {isSelected && (
                                            <View
                                                style={[
                                                    styles.radioInner,
                                                    {
                                                        backgroundColor:
                                                            themeColor(
                                                                'highlight'
                                                            )
                                                    }
                                                ]}
                                            />
                                        )}
                                    </View>
                                    <View style={styles.cardBody}>
                                        <View style={styles.titleRow}>
                                            <Text
                                                style={{
                                                    ...styles.title,
                                                    color: themeColor('text')
                                                }}
                                            >
                                                {option.key}
                                            </Text>
                                            {option.badge ? (
                                                <View
                                                    style={[
                                                        styles.badge,
                                                        option.badgeTone ===
                                                        'muted'
                                                            ? {
                                                                  borderColor:
                                                                      themeColor(
                                                                          'secondaryText'
                                                                      ),
                                                                  backgroundColor:
                                                                      'rgba(158, 158, 158, 0.14)'
                                                              }
                                                            : option.badgeTone ===
                                                              'success'
                                                            ? {
                                                                  borderColor:
                                                                      themeColor(
                                                                          'success'
                                                                      ),
                                                                  backgroundColor:
                                                                      'rgba(63, 175, 104, 0.14)'
                                                              }
                                                            : {
                                                                  borderColor:
                                                                      themeColor(
                                                                          'highlight'
                                                                      )
                                                              }
                                                    ]}
                                                >
                                                    <Text
                                                        style={{
                                                            ...styles.badgeText,
                                                            color: themeColor(
                                                                option.badgeTone ===
                                                                    'muted'
                                                                    ? 'secondaryText'
                                                                    : option.badgeTone ||
                                                                          'highlight'
                                                            )
                                                        }}
                                                    >
                                                        {option.badge}
                                                    </Text>
                                                </View>
                                            ) : null}
                                        </View>
                                        {option.securityCue ? (
                                            <SecurityStrengthIndicator
                                                cue={option.securityCue}
                                                testID={`address-security-cue-${option.value}`}
                                            />
                                        ) : null}
                                        <Text
                                            style={{
                                                ...styles.description,
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }}
                                        >
                                            {option.description}
                                        </Text>
                                        {option.secondaryDescription ? (
                                            <Text
                                                style={{
                                                    ...styles.secondaryDescription,
                                                    color: themeColor(
                                                        'secondaryText'
                                                    )
                                                }}
                                            >
                                                {option.secondaryDescription}
                                            </Text>
                                        ) : null}
                                    </View>
                                </View>
                            </TouchableOpacity>
                        );
                    })}
                </ScrollView>
                <WeakenedSettingConfirmModal
                    isOpen={pendingWeakenedValue !== null}
                    testID="address-weakened-confirm-modal"
                    message={
                        pendingWeakenedValue === '0'
                            ? localeString(
                                  'views.Settings.PostQuantum.tripwire.weakenedAddressSegwitBody'
                              )
                            : localeString(
                                  'views.Settings.PostQuantum.tripwire.weakenedAddressMultiLeafBody'
                              )
                    }
                    onCancel={() =>
                        this.setState({ pendingWeakenedValue: null })
                    }
                    onConfirm={() => {
                        if (pendingWeakenedValue !== null) {
                            this.applySelection(pendingWeakenedValue);
                        }
                    }}
                />
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    scroll: {
        flex: 1
    },
    content: {
        paddingHorizontal: 16,
        paddingTop: 12,
        paddingBottom: 32
    },
    card: {
        borderRadius: 10,
        borderWidth: 1.5,
        padding: 14,
        marginBottom: 12
    },
    cardRow: {
        flexDirection: 'row',
        alignItems: 'flex-start'
    },
    radioOuter: {
        width: 20,
        height: 20,
        borderRadius: 10,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 2,
        marginRight: 12
    },
    radioInner: {
        width: 10,
        height: 10,
        borderRadius: 5
    },
    cardBody: {
        flex: 1
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        marginBottom: 4
    },
    title: {
        fontSize: 16,
        fontWeight: 'bold',
        fontFamily: 'Roboto-Medium'
    },
    badge: {
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 8,
        paddingVertical: 1
    },
    badgeText: {
        fontSize: 11,
        fontWeight: 'bold',
        fontFamily: 'Roboto-Medium'
    },
    description: {
        fontSize: 14,
        lineHeight: 20,
        fontFamily: 'Roboto-Regular'
    },
    secondaryDescription: {
        fontSize: 13,
        lineHeight: 19,
        fontFamily: 'Roboto-Regular',
        marginTop: 8
    }
});
