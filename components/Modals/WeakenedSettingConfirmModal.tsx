import * as React from 'react';
import { Modal, ScrollView, StyleSheet, View } from 'react-native';
import { Icon } from '@rneui/themed';

import Button from '../Button';
import Text from '../Text';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';

interface WeakenedSettingConfirmModalProps {
    isOpen: boolean;
    title?: string;
    message: string;
    detail?: string;
    cancelLabel?: string;
    confirmLabel?: string;
    onCancel: () => void;
    onConfirm: () => void;
    testID?: string;
}

export default function WeakenedSettingConfirmModal({
    isOpen,
    title,
    message,
    detail,
    cancelLabel,
    confirmLabel,
    onCancel,
    onConfirm,
    testID = 'weakened-setting-confirm-modal'
}: WeakenedSettingConfirmModalProps) {
    if (!isOpen) return null;

    return (
        <Modal
            visible={isOpen}
            transparent={true}
            animationType="fade"
            onRequestClose={onCancel}
        >
            <View style={styles.backdrop} testID={testID}>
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
                                size={26}
                                color={themeColor('warning')}
                                containerStyle={styles.headerIcon}
                            />
                            <Text
                                style={{
                                    ...styles.title,
                                    color: themeColor('text')
                                }}
                            >
                                {title ||
                                    localeString(
                                        'views.Settings.PostQuantum.tripwire.confirmTitle'
                                    )}
                            </Text>
                        </View>

                        <Text
                            style={{
                                ...styles.body,
                                color: themeColor('text')
                            }}
                        >
                            {message}
                        </Text>

                        {detail ? (
                            <Text
                                style={{
                                    ...styles.detail,
                                    color: themeColor('secondaryText')
                                }}
                            >
                                {detail}
                            </Text>
                        ) : null}

                        <View style={styles.actions}>
                            <Button
                                title={
                                    cancelLabel ||
                                    localeString(
                                        'views.Settings.PostQuantum.tripwire.confirmStaySafe'
                                    )
                                }
                                onPress={onCancel}
                                containerStyle={styles.buttonContainer}
                                buttonStyle={{
                                    backgroundColor: themeColor('highlight')
                                }}
                                titleStyle={{
                                    color: themeColor('buttonText')
                                }}
                            />
                            <View testID={`${testID}-confirm`}>
                                <Button
                                    warning
                                    title={
                                        confirmLabel ||
                                        localeString(
                                            'views.Settings.PostQuantum.tripwire.confirmProceedAnyway'
                                        )
                                    }
                                    onPress={onConfirm}
                                    containerStyle={styles.buttonContainerLast}
                                    buttonStyle={{
                                        backgroundColor: themeColor('warning')
                                    }}
                                    titleStyle={{
                                        color: '#ffffff'
                                    }}
                                />
                            </View>
                        </View>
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
        paddingHorizontal: 18
    },
    card: {
        borderRadius: 20,
        padding: 22,
        width: '100%',
        maxHeight: '82%'
    },
    headerRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 12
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
        marginBottom: 10
    },
    detail: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13,
        lineHeight: 19,
        marginBottom: 16
    },
    actions: {
        marginTop: 6
    },
    buttonContainer: {
        width: '100%',
        marginBottom: 12
    },
    buttonContainerLast: {
        width: '100%'
    }
});
