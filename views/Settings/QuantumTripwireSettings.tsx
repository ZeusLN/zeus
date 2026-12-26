import * as React from 'react';
import {
    Animated,
    Easing,
    ScrollView,
    StyleSheet,
    TouchableOpacity,
    View
} from 'react-native';
import { Icon } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Header from '../../components/Header';
import Screen from '../../components/Screen';
import Switch from '../../components/Switch';
import Text from '../../components/Text';
import WeakenedSettingConfirmModal from '../../components/Modals/WeakenedSettingConfirmModal';

import SettingsStore from '../../stores/SettingsStore';
import { localeString } from '../../utils/LocaleUtils';
import {
    fetchQuantumTripwireStatus,
    isTripwireEffectiveActive,
    isTripwireEnabled,
    mergeTripwireCache
} from '../../utils/QuantumTripwireUtils';
import { themeColor } from '../../utils/ThemeUtils';

interface QuantumTripwireSettingsProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface QuantumTripwireSettingsState {
    checking: boolean;
    checkError: string | null;
    showDisableConfirm: boolean;
}

@inject('SettingsStore')
@observer
export default class QuantumTripwireSettings extends React.Component<
    QuantumTripwireSettingsProps,
    QuantumTripwireSettingsState
> {
    private spinValue = new Animated.Value(0);
    private spinAnim: Animated.CompositeAnimation | null = null;

    constructor(props: QuantumTripwireSettingsProps) {
        super(props);
        this.state = {
            checking: false,
            checkError: null,
            showDisableConfirm: false
        };
    }

    componentWillUnmount() {
        this.stopSpin();
    }

    startSpin = () => {
        this.stopSpin();
        this.spinValue.setValue(0);
        this.spinAnim = Animated.loop(
            Animated.timing(this.spinValue, {
                toValue: 1,
                duration: 800,
                easing: Easing.linear,
                useNativeDriver: true
            })
        );
        this.spinAnim.start();
    };

    stopSpin = () => {
        if (this.spinAnim) {
            this.spinAnim.stop();
            this.spinAnim = null;
        }
        this.spinValue.setValue(0);
    };

    handleToggleEnabled = async (nextValue: boolean) => {
        if (!nextValue) {
            this.setState({ showDisableConfirm: true });
            return;
        }
        await this.props.SettingsStore.updateSettingsGroup('postQuantum', {
            tripwireEnabled: true
        });
    };

    handleConfirmDisable = async () => {
        this.setState({ showDisableConfirm: false });
        await this.props.SettingsStore.updateSettingsGroup('postQuantum', {
            tripwireEnabled: false,
            tripwireSimulatedActive: false
        });
    };

    handleCheckNow = async () => {
        const { SettingsStore } = this.props;
        const pq = SettingsStore.settings?.postQuantum;

        this.setState({ checking: true, checkError: null });
        this.startSpin();
        try {
            const incoming = await fetchQuantumTripwireStatus({
                useTor: Boolean(SettingsStore.settings?.embeddedTor)
            });
            const merged = mergeTripwireCache(pq?.tripwireLastState, incoming);
            await SettingsStore.updateSettingsGroup('postQuantum', {
                tripwireLastState: merged
            });
        } catch (e: any) {
            this.setState({
                checkError: e?.message || String(e)
            });
        } finally {
            this.stopSpin();
            this.setState({ checking: false });
        }
    };

    handleToggleSimulation = async (nextValue: boolean) => {
        await this.props.SettingsStore.updateSettingsGroup('postQuantum', {
            tripwireSimulatedActive: nextValue,
            tripwireDismissedVersion: null
        });
    };

    render() {
        const { navigation, SettingsStore } = this.props;
        const { checking, checkError, showDisableConfirm } = this.state;
        const pq = SettingsStore.settings?.postQuantum;
        const enabled = isTripwireEnabled(pq);
        const active = isTripwireEffectiveActive(pq);
        const simulated = Boolean(pq?.tripwireSimulatedActive);
        const lastState = pq?.tripwireLastState;

        const statusAccent = !enabled
            ? themeColor('secondaryText')
            : active
            ? themeColor('warning')
            : themeColor('success');

        const statusHalo = !enabled
            ? 'rgba(158, 158, 158, 0.14)'
            : active
            ? 'rgba(229, 72, 77, 0.16)'
            : 'rgba(76, 175, 80, 0.16)';

        const statusText = !enabled
            ? localeString('views.Settings.PostQuantum.tripwire.statusDisabled')
            : simulated
            ? localeString(
                  'views.Settings.PostQuantum.tripwire.statusSimulated'
              )
            : active
            ? localeString('views.Settings.PostQuantum.tripwire.statusActive')
            : localeString('views.Settings.PostQuantum.tripwire.statusNormal');

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString(
                            'views.Settings.PostQuantum.tripwire.title'
                        ),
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
                    <View style={styles.statusHero}>
                        <View
                            style={[
                                styles.statusBadgeRing,
                                {
                                    backgroundColor: statusHalo,
                                    borderColor: statusAccent
                                }
                            ]}
                        >
                            <Icon
                                name={
                                    !enabled
                                        ? 'shield'
                                        : active
                                        ? 'warning'
                                        : 'verified-user'
                                }
                                type="material"
                                size={38}
                                color={statusAccent}
                            />
                        </View>

                        <Text
                            style={{
                                ...styles.statusHeadline,
                                color: themeColor('text')
                            }}
                        >
                            {statusText}
                        </Text>

                        {lastState?.checkedAt ? (
                            <Text
                                style={{
                                    ...styles.metaText,
                                    color: themeColor('secondaryText')
                                }}
                            >
                                {localeString(
                                    'views.Settings.PostQuantum.tripwire.lastChecked',
                                    { timestamp: lastState.checkedAt }
                                )}
                            </Text>
                        ) : null}

                        {lastState ? (
                            <Text
                                style={{
                                    ...styles.metaText,
                                    color: lastState.verified
                                        ? themeColor('success')
                                        : themeColor('secondaryText')
                                }}
                            >
                                {lastState.verified
                                    ? localeString(
                                          'views.Settings.PostQuantum.tripwire.signatureVerified'
                                      )
                                    : localeString(
                                          'views.Settings.PostQuantum.tripwire.signatureUnverified'
                                      )}
                            </Text>
                        ) : null}

                        {checkError ? (
                            <Text
                                style={{
                                    ...styles.errorText,
                                    color: themeColor('warning')
                                }}
                            >
                                {checkError}
                            </Text>
                        ) : null}

                        <TouchableOpacity
                            testID="quantum-tripwire-check-now"
                            disabled={!enabled || checking}
                            onPress={this.handleCheckNow}
                            activeOpacity={0.7}
                            style={[
                                styles.recheckButton,
                                {
                                    opacity: !enabled || checking ? 0.45 : 1
                                }
                            ]}
                        >
                            <Animated.View
                                style={[
                                    styles.recheckIcon,
                                    {
                                        transform: [
                                            {
                                                rotate: this.spinValue.interpolate(
                                                    {
                                                        inputRange: [0, 1],
                                                        outputRange: [
                                                            '0deg',
                                                            '360deg'
                                                        ]
                                                    }
                                                )
                                            }
                                        ]
                                    }
                                ]}
                            >
                                <Icon
                                    name="refresh"
                                    type="material"
                                    size={16}
                                    color={themeColor('secondaryText')}
                                />
                            </Animated.View>
                            <Text
                                style={{
                                    ...styles.recheckLabel,
                                    color: themeColor('text')
                                }}
                            >
                                {localeString(
                                    'views.Settings.PostQuantum.tripwire.checkNow'
                                )}
                            </Text>
                        </TouchableOpacity>
                    </View>

                    <View
                        style={[
                            styles.card,
                            {
                                backgroundColor: themeColor('secondary'),
                                borderColor: themeColor('separator')
                            }
                        ]}
                    >
                        <View style={styles.toggleRow}>
                            <View style={styles.toggleTextCol}>
                                <Text
                                    style={{
                                        ...styles.cardTitle,
                                        color: themeColor('text')
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.PostQuantum.tripwire.enableLabel'
                                    )}
                                </Text>
                                <Text
                                    style={{
                                        ...styles.cardBody,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.PostQuantum.tripwire.enableExplainer'
                                    )}
                                </Text>
                            </View>
                            <Switch
                                value={enabled}
                                onValueChange={this.handleToggleEnabled}
                            />
                        </View>

                        <View
                            style={[
                                styles.disclosureBox,
                                {
                                    borderColor: themeColor('highlight'),
                                    backgroundColor: 'rgba(255, 169, 0, 0.10)'
                                }
                            ]}
                        >
                            <Text
                                style={{
                                    ...styles.disclosureText,
                                    color: themeColor('text')
                                }}
                            >
                                {localeString(
                                    'views.Settings.PostQuantum.tripwire.serverDisclosure'
                                )}
                            </Text>
                        </View>
                    </View>

                    <View
                        style={[
                            styles.card,
                            {
                                backgroundColor: themeColor('secondary'),
                                borderColor: themeColor('separator')
                            }
                        ]}
                    >
                        <View style={styles.toggleRow}>
                            <View style={styles.toggleTextCol}>
                                <Text
                                    style={{
                                        ...styles.cardTitle,
                                        color: themeColor('text')
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.PostQuantum.tripwire.simulateLabel'
                                    )}
                                </Text>
                                <Text
                                    style={{
                                        ...styles.cardBody,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.PostQuantum.tripwire.simulateExplainer'
                                    )}
                                </Text>
                            </View>
                            <Switch
                                value={simulated}
                                disabled={!enabled}
                                onValueChange={this.handleToggleSimulation}
                            />
                        </View>
                    </View>
                </ScrollView>

                <WeakenedSettingConfirmModal
                    isOpen={showDisableConfirm}
                    testID="quantum-tripwire-disable-confirm-modal"
                    title={localeString(
                        'views.Settings.PostQuantum.tripwire.confirmTitle'
                    )}
                    message={
                        active
                            ? localeString(
                                  'views.Settings.PostQuantum.tripwire.disableActiveConfirmBody'
                              )
                            : localeString(
                                  'views.Settings.PostQuantum.tripwire.disableConfirmBody'
                              )
                    }
                    detail={localeString(
                        'views.Settings.PostQuantum.tripwire.disableConfirmDetail'
                    )}
                    cancelLabel={localeString(
                        'views.Settings.PostQuantum.tripwire.keepTripwireEnabled'
                    )}
                    confirmLabel={localeString(
                        'views.Settings.PostQuantum.tripwire.disableTripwireAction'
                    )}
                    onCancel={() =>
                        this.setState({ showDisableConfirm: false })
                    }
                    onConfirm={this.handleConfirmDisable}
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
        borderWidth: 1,
        padding: 14,
        marginBottom: 14
    },
    toggleRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        justifyContent: 'space-between'
    },
    toggleTextCol: {
        flex: 1,
        paddingRight: 12
    },
    cardTitle: {
        fontFamily: 'Roboto-Bold',
        fontSize: 15,
        marginBottom: 4
    },
    cardBody: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13,
        lineHeight: 18
    },
    disclosureBox: {
        borderWidth: 1,
        borderRadius: 8,
        padding: 10,
        marginTop: 12
    },
    disclosureText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        lineHeight: 17
    },
    statusHero: {
        alignItems: 'center',
        paddingTop: 12,
        paddingBottom: 22,
        paddingHorizontal: 12
    },
    statusBadgeRing: {
        width: 76,
        height: 76,
        borderRadius: 38,
        borderWidth: 1.5,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 14
    },
    statusHeadline: {
        fontFamily: 'Roboto-Bold',
        fontSize: 18,
        textAlign: 'center',
        marginBottom: 6
    },
    metaText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        textAlign: 'center',
        marginTop: 2
    },
    errorText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        textAlign: 'center',
        marginTop: 8
    },
    recheckButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 12,
        paddingVertical: 6,
        marginTop: 12
    },
    recheckIcon: {
        width: 16,
        height: 16,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 6
    },
    recheckLabel: {
        fontFamily: 'Roboto-Medium',
        fontSize: 13
    }
});
