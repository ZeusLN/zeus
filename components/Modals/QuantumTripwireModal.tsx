import * as React from 'react';
import {
    Modal,
    ScrollView,
    StyleSheet,
    TouchableOpacity,
    View
} from 'react-native';
import { Icon } from '@rneui/themed';

import Button from '../Button';
import Text from '../Text';
import WeakenedSettingConfirmModal from './WeakenedSettingConfirmModal';
import type { TripwireSettingDiffRow } from '../../utils/QuantumTripwireUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';

interface QuantumTripwireModalProps {
    isOpen: boolean;
    reason: string;
    rows: TripwireSettingDiffRow[];
    applying?: boolean;
    onApplyRecommended: () => void;
    onConfirmKeepCurrent: () => void;
    onOpenTripwireSettings?: () => void;
}

export default function QuantumTripwireModal({
    isOpen,
    reason,
    rows,
    applying = false,
    onApplyRecommended,
    onConfirmKeepCurrent,
    onOpenTripwireSettings
}: QuantumTripwireModalProps) {
    const [showKeepConfirm, setShowKeepConfirm] = React.useState(false);

    React.useEffect(() => {
        if (!isOpen) {
            setShowKeepConfirm(false);
        }
    }, [isOpen]);

    if (!isOpen) return null;

    return (
        <>
            <Modal
                visible={isOpen && !showKeepConfirm}
                transparent={true}
                animationType="fade"
                onRequestClose={() => setShowKeepConfirm(true)}
            >
                <View style={styles.backdrop} testID="quantum-tripwire-modal">
                    <View
                        style={[
                            styles.card,
                            { backgroundColor: themeColor('modalBackground') }
                        ]}
                    >
                        <ScrollView showsVerticalScrollIndicator={false}>
                            <View style={styles.headerRow}>
                                <Icon
                                    name="warning"
                                    type="material"
                                    size={28}
                                    color={themeColor('warning')}
                                    containerStyle={styles.headerIcon}
                                />
                                <Text
                                    style={{
                                        ...styles.title,
                                        color: themeColor('text')
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.PostQuantum.tripwire.promptTitle'
                                    )}
                                </Text>
                            </View>

                            <Text
                                style={{
                                    ...styles.body,
                                    color: themeColor('text')
                                }}
                            >
                                {reason}
                            </Text>

                            <View
                                style={[
                                    styles.disclosureBox,
                                    {
                                        backgroundColor:
                                            themeColor('secondary'),
                                        borderColor: themeColor('separator')
                                    }
                                ]}
                            >
                                <Text
                                    style={{
                                        ...styles.disclosureText,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.PostQuantum.tripwire.serverDisclosure'
                                    )}
                                </Text>
                            </View>

                            <View style={styles.diffList}>
                                {rows.map((row) => (
                                    <View
                                        key={row.key}
                                        testID={`tripwire-diff-${row.key}`}
                                        style={[
                                            styles.diffCard,
                                            {
                                                backgroundColor:
                                                    themeColor('secondary'),
                                                borderColor: row.needsUpgrade
                                                    ? themeColor('warning')
                                                    : themeColor('success')
                                            }
                                        ]}
                                    >
                                        <View style={styles.diffHeader}>
                                            <Text
                                                style={{
                                                    ...styles.diffSettingLabel,
                                                    color: themeColor('text')
                                                }}
                                            >
                                                {row.settingLabel}
                                            </Text>
                                            <Icon
                                                name={
                                                    row.needsUpgrade
                                                        ? 'warning'
                                                        : 'verified-user'
                                                }
                                                type="material"
                                                size={18}
                                                color={
                                                    row.needsUpgrade
                                                        ? themeColor('warning')
                                                        : themeColor('success')
                                                }
                                            />
                                        </View>
                                        <Text
                                            style={{
                                                ...styles.diffLine,
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }}
                                        >
                                            {`${localeString(
                                                'views.Settings.PostQuantum.tripwire.currentLabel'
                                            )}: ${row.currentLabel}`}
                                        </Text>
                                        <Text
                                            style={{
                                                ...styles.diffLineAdvised,
                                                color: row.needsUpgrade
                                                    ? themeColor('success')
                                                    : themeColor(
                                                          'secondaryText'
                                                      )
                                            }}
                                        >
                                            {row.needsUpgrade
                                                ? `${localeString(
                                                      'views.Settings.PostQuantum.tripwire.advisedLabel'
                                                  )}: ${row.advisedLabel}`
                                                : localeString(
                                                      'views.Settings.PostQuantum.tripwire.alreadyProtected'
                                                  )}
                                        </Text>
                                    </View>
                                ))}
                            </View>

                            <Button
                                title={localeString(
                                    'views.Settings.PostQuantum.tripwire.switchNowCta'
                                )}
                                disabled={applying}
                                onPress={onApplyRecommended}
                                containerStyle={styles.buttonContainer}
                                buttonStyle={{
                                    backgroundColor: themeColor('success')
                                }}
                                titleStyle={{
                                    color: themeColor('buttonText')
                                }}
                            />

                            <View testID="tripwire-keep-current">
                                <Button
                                    secondary
                                    title={localeString(
                                        'views.Settings.PostQuantum.tripwire.keepCurrentCta'
                                    )}
                                    disabled={applying}
                                    onPress={() => setShowKeepConfirm(true)}
                                    containerStyle={styles.buttonContainerLast}
                                    buttonStyle={{
                                        backgroundColor:
                                            'rgba(142, 148, 160, 0.32)'
                                    }}
                                    titleStyle={{
                                        color: themeColor('text')
                                    }}
                                />
                            </View>

                            {onOpenTripwireSettings ? (
                                <TouchableOpacity
                                    testID="tripwire-manage-settings"
                                    disabled={applying}
                                    onPress={onOpenTripwireSettings}
                                    style={styles.manageLink}
                                >
                                    <Text
                                        style={{
                                            ...styles.manageLinkText,
                                            color: themeColor('secondaryText')
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.PostQuantum.tripwire.manageSettingsLink'
                                        )}
                                    </Text>
                                </TouchableOpacity>
                            ) : null}
                        </ScrollView>
                    </View>
                </View>
            </Modal>

            <WeakenedSettingConfirmModal
                isOpen={isOpen && showKeepConfirm}
                testID="tripwire-keep-confirm-modal"
                title={localeString(
                    'views.Settings.PostQuantum.tripwire.confirmTitle'
                )}
                message={localeString(
                    'views.Settings.PostQuantum.tripwire.keepCurrentConfirmBody'
                )}
                detail={localeString(
                    'views.Settings.PostQuantum.tripwire.keepCurrentConfirmDetail'
                )}
                cancelLabel={localeString(
                    'views.Settings.PostQuantum.tripwire.confirmGoBack'
                )}
                confirmLabel={localeString(
                    'views.Settings.PostQuantum.tripwire.keepCurrentConfirmAction'
                )}
                onCancel={() => setShowKeepConfirm(false)}
                onConfirm={() => {
                    setShowKeepConfirm(false);
                    onConfirmKeepCurrent();
                }}
            />
        </>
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
    headerRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 10
    },
    headerIcon: {
        marginRight: 10
    },
    title: {
        fontFamily: 'Roboto-Bold',
        fontSize: 19,
        flex: 1
    },
    body: {
        fontFamily: 'Roboto-Regular',
        fontSize: 14,
        lineHeight: 20,
        marginBottom: 12
    },
    disclosureBox: {
        borderWidth: 1,
        borderRadius: 8,
        padding: 10,
        marginBottom: 14
    },
    disclosureText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        lineHeight: 17
    },
    diffList: {
        marginBottom: 14
    },
    diffCard: {
        borderWidth: 1,
        borderRadius: 10,
        padding: 10,
        marginBottom: 8
    },
    diffHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 4
    },
    diffSettingLabel: {
        fontFamily: 'Roboto-Bold',
        fontSize: 14
    },
    diffLine: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        lineHeight: 17
    },
    diffLineAdvised: {
        fontFamily: 'Roboto-Medium',
        fontSize: 12,
        lineHeight: 17,
        marginTop: 2
    },
    buttonContainer: {
        width: '100%',
        marginBottom: 12
    },
    buttonContainerLast: {
        width: '100%'
    },
    manageLink: {
        marginTop: 12,
        alignItems: 'center',
        paddingVertical: 4
    },
    manageLinkText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        textDecorationLine: 'underline'
    }
});
