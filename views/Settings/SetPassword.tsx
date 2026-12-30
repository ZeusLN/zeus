import * as React from 'react';
import { StyleSheet, Text, View, Platform } from 'react-native';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../../components/Button';
import Header from '../../components/Header';
import { ErrorMessage } from '../../components/SuccessErrorMessage';
import Screen from '../../components/Screen';
import TextInput from '../../components/TextInput';

import { confirmAction } from '../../utils/ActionUtils';
import { localeString } from '../../utils/LocaleUtils';
import {
    deriveVerifier,
    hasLockCredential,
    matchesLockCredential
} from '../../utils/LockVerifierUtils';
import { themeColor } from '../../utils/ThemeUtils';
import SettingsStore from '../../stores/SettingsStore';
import ModalStore from '../../stores/ModalStore';

interface SetPassphraseProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
    ModalStore: ModalStore;
    route: { params?: { forBiometrics?: boolean } };
}

interface SetPassphraseState {
    passphrase: string;
    passphraseConfirm: string;
    hasSavedPassphrase: boolean;
    passphraseMismatchError: boolean;
    passphraseInvalidError: boolean;
    passphraseEmptyError: boolean;
    deleteFailedError: boolean;
    isBiometryEnabled: boolean;
    saveError: boolean;
}

@inject('SettingsStore', 'ModalStore')
@observer
export default class SetPassphrase extends React.Component<
    SetPassphraseProps,
    SetPassphraseState
> {
    state = {
        passphrase: '',
        passphraseConfirm: '',
        hasSavedPassphrase: false,
        passphraseMismatchError: false,
        passphraseInvalidError: false,
        passphraseEmptyError: false,
        deleteFailedError: false,
        isBiometryEnabled: false,
        saveError: false
    };

    private firstInput = React.createRef<any>();
    private secondInput = React.createRef<any>();

    async componentDidMount() {
        const { SettingsStore } = this.props;
        const settings = await SettingsStore.getSettings();

        this.setState({
            isBiometryEnabled: settings.isBiometryEnabled,
            hasSavedPassphrase: hasLockCredential(settings, 'passphrase')
        });

        this.firstInput.current?.focus();
    }

    renderSeparator = () => (
        <View
            style={{
                height: 1,
                backgroundColor: themeColor('separator')
            }}
        />
    );

    saveSettings = async () => {
        const { SettingsStore, navigation, route } = this.props;
        const { passphrase, passphraseConfirm } = this.state;
        const { getSettings, updateSettings, setLoginStatus } = SettingsStore;

        if (passphrase !== passphraseConfirm) {
            this.setState({
                passphraseMismatchError: true
            });

            return;
        }

        // A failed key derivation or settings write rejects. Nothing is
        // saved in that case, so the user is told and can save again.
        try {
            const settings = await getSettings();

            if (passphrase === '') {
                this.setState({
                    passphraseEmptyError: true
                });
                return;
            }

            if (
                // the duress passphrase may still be plaintext, or deleted by
                // an older build next to its old verifier
                await matchesLockCredential(
                    passphrase,
                    settings,
                    'duressPassphrase'
                )
            ) {
                this.setState({
                    passphraseInvalidError: true
                });

                return;
            }

            const passphraseVerifier = await deriveVerifier(passphrase);
            // drop any plaintext the verifier migration has not hashed
            // yet, so it cannot win over this record later
            await updateSettings({
                passphraseVerifier,
                passphrase: undefined,
                // only one method is ever set, so the PIN fields can hold
                // only records from before a downgrade, which would become
                // the lock again once the plaintext is gone
                pinVerifier: undefined,
                duressPinVerifier: undefined
            });
        } catch (error) {
            console.error('Failed to save the password', error);
            this.setState({ saveError: true });
            return;
        }

        setLoginStatus(true);
        getSettings();
        navigation.popTo('Security', {
            enableBiometrics: route.params?.forBiometrics
        });
    };

    deletePassword = async () => {
        // deletes passphrase and duress passphrase because duress
        // passphrase should not exist if passphrase does not exist
        const { SettingsStore, navigation } = this.props;
        const { disableBiometry, updateSettings } = SettingsStore;

        this.setState({ deleteFailedError: false });
        // A failed settings write leaves the password in place, so stay
        // here and tell the user to try again
        try {
            if (!(await disableBiometry())) {
                throw new Error('Failed to disable biometrics');
            }
            await updateSettings({
                duressPassphraseVerifier: undefined,
                passphraseVerifier: undefined,
                // and any plaintext the verifier migration has not hashed yet
                duressPassphrase: undefined,
                passphrase: undefined,
                // and the other method's records from before a downgrade, which
                // would otherwise become the lock
                pinVerifier: undefined,
                duressPinVerifier: undefined
            });
        } catch (error) {
            console.error('Failed to delete password', error);
            this.setState({ deleteFailedError: true });
            return;
        }
        navigation.popTo('Security');
    };

    render() {
        const { navigation } = this.props;
        const {
            passphrase,
            passphraseConfirm,
            hasSavedPassphrase,
            passphraseMismatchError,
            passphraseInvalidError,
            passphraseEmptyError,
            deleteFailedError,
            saveError
        } = this.state;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString(
                            hasSavedPassphrase
                                ? 'views.Settings.ChangePassword.title'
                                : 'views.Settings.SetPassword.title'
                        ),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <View
                    style={{
                        paddingLeft: 15,
                        paddingRight: 15,
                        paddingTop: 10
                    }}
                >
                    {passphraseMismatchError && (
                        <ErrorMessage
                            message={localeString(
                                'views.Settings.SetPassword.noMatch'
                            )}
                        />
                    )}
                    {passphraseInvalidError && (
                        <ErrorMessage
                            message={localeString(
                                'views.Settings.SetPassword.invalid'
                            )}
                        />
                    )}
                    {passphraseEmptyError && (
                        <ErrorMessage
                            message={localeString(
                                'views.Settings.SetPassword.empty'
                            )}
                        />
                    )}
                    {saveError && (
                        <ErrorMessage
                            message={localeString(
                                'views.Settings.Security.saveFailed'
                            )}
                        />
                    )}
                    {deleteFailedError && (
                        <ErrorMessage
                            message={localeString(
                                'views.Settings.Security.deleteFailed'
                            )}
                        />
                    )}
                    <Text style={{ ...styles.text, color: themeColor('text') }}>
                        {localeString('views.Settings.newPassword')}
                    </Text>
                    <TextInput
                        ref={this.firstInput}
                        placeholder={'********'}
                        placeholderTextColor="darkgray"
                        value={passphrase}
                        onChangeText={(text: string) =>
                            this.setState({
                                passphrase: text,
                                passphraseMismatchError: false,
                                passphraseInvalidError: false,
                                passphraseEmptyError: false,
                                saveError: false
                            })
                        }
                        autoCapitalize="none"
                        autoCorrect={false}
                        secureTextEntry={true}
                        style={{
                            paddingLeft: 10,
                            paddingTop:
                                this.state.passphrase === ''
                                    ? Platform.OS === 'android'
                                        ? 6
                                        : 8
                                    : 2
                        }}
                        onSubmitEditing={() => {
                            this.secondInput.current.focus();
                        }}
                    />
                    <Text style={{ ...styles.text, color: themeColor('text') }}>
                        {localeString('views.Settings.confirmPassword')}
                    </Text>
                    <TextInput
                        ref={this.secondInput}
                        placeholder={'********'}
                        placeholderTextColor="darkgray"
                        value={passphraseConfirm}
                        onChangeText={(text: string) =>
                            this.setState({
                                passphraseConfirm: text,
                                passphraseMismatchError: false,
                                passphraseInvalidError: false,
                                passphraseEmptyError: false,
                                saveError: false
                            })
                        }
                        autoCapitalize="none"
                        autoCorrect={false}
                        secureTextEntry={true}
                        style={{
                            paddingLeft: 10,
                            paddingTop:
                                this.state.passphraseConfirm === ''
                                    ? Platform.OS === 'android'
                                        ? 6
                                        : 8
                                    : 0
                        }}
                        onSubmitEditing={() => {
                            this.saveSettings();
                        }}
                    />
                    <View style={{ paddingTop: 10, margin: 10 }}>
                        <Button
                            title={localeString(
                                'views.Settings.SetPassword.save'
                            )}
                            onPress={() => this.saveSettings()}
                        />
                    </View>
                    {hasSavedPassphrase && (
                        <View style={{ paddingTop: 10, margin: 10 }}>
                            <Button
                                title={localeString(
                                    'views.Settings.SetPassword.deletePassword'
                                )}
                                onPress={() => {
                                    confirmAction(
                                        localeString(
                                            'views.Settings.SetPassword.deletePassword'
                                        ),
                                        localeString(
                                            'views.Settings.SetPassword.deletePassword.confirm'
                                        ),
                                        {
                                            text: localeString(
                                                'views.Settings.SetPassword.deletePassword'
                                            ),
                                            style: 'destructive',
                                            onPress: () => {
                                                if (
                                                    this.state.isBiometryEnabled
                                                ) {
                                                    this.props.ModalStore.toggleInfoModal(
                                                        {
                                                            text: localeString(
                                                                'views.Settings.Security.biometricsWillBeDisabled'
                                                            ),
                                                            buttons: [
                                                                {
                                                                    title: localeString(
                                                                        'general.ok'
                                                                    ),
                                                                    callback:
                                                                        () =>
                                                                            this.deletePassword()
                                                                }
                                                            ]
                                                        }
                                                    );
                                                } else {
                                                    this.deletePassword();
                                                }
                                            }
                                        },
                                        {
                                            text: localeString(
                                                'general.cancel'
                                            ),
                                            onPress: () => void 0,
                                            isPreferred: true
                                        }
                                    );
                                }}
                                warning
                            />
                        </View>
                    )}
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    text: {
        fontFamily: 'Roboto-Regular'
    }
});
