import * as React from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import TextInput from '../../../components/TextInput';
import Text from '../../../components/Text';
import Button from '../../../components/Button';
import Header from '../../../components/Header';
import LoadingIndicator from '../../../components/LoadingIndicator';
import Screen from '../../../components/Screen';
import { ErrorMessage } from '../../../components/SuccessErrorMessage';

import BackendUtils from '../../../utils/BackendUtils';
import ValidationUtils from '../../../utils/ValidationUtils';
import {
    parseWatchtowerUri,
    requireWatchtowerResult,
    watchtowerErrorMessage
} from '../../../utils/WatchtowerUtils';

import { localeString } from '../../../utils/LocaleUtils';
import { themeColor } from '../../../utils/ThemeUtils';

import Scan from '../../../assets/images/SVG/Scan.svg';

interface AddWatchtowerProps {
    navigation: NativeStackNavigationProp<any, any>;
    route?: RouteProp<
        { AddWatchtower: { scannedUri?: string } | undefined },
        'AddWatchtower'
    >;
}

interface AddWatchtowerState {
    loading: boolean;
    pubkey: string;
    address: string;
    error: string;
    isPubkeyValid: boolean;
    isAddressValid: boolean;
}

@observer
export default class AddWatchtower extends React.Component<
    AddWatchtowerProps,
    AddWatchtowerState
> {
    state = {
        loading: false,
        pubkey: '',
        address: '',
        error: '',
        isPubkeyValid: true,
        isAddressValid: true
    };

    private unmounted = false;

    componentWillUnmount() {
        this.unmounted = true;
    }

    componentDidUpdate(prevProps: AddWatchtowerProps) {
        const params = this.props.route?.params;
        // NodeQRScanner returns each scan as a new params object
        if (params !== prevProps.route?.params && params?.scannedUri) {
            this.applyScannedUri(params.scannedUri);
        }
    }

    // Fill the form from a scanned URI. An invalid scan keeps what was
    // already entered and shows the expected format.
    applyScannedUri = (text: string) => {
        const parsed = parseWatchtowerUri(text);
        if (!parsed) {
            this.setState({
                error: localeString(
                    'views.Tools.watchtowers.addWatchtower.invalidFormat'
                )
            });
            return;
        }
        this.setState({
            pubkey: parsed.pubkey,
            address: parsed.address,
            error: '',
            isPubkeyValid: true,
            isAddressValid: true
        });
    };

    handleScan = () => {
        this.props.navigation.navigate('NodeQRCodeScanner', {
            mode: 'watchtower'
        });
    };

    addWatchtower = async () => {
        const { navigation } = this.props;
        const pubkey = this.state.pubkey.trim();
        const address = this.state.address.trim();
        this.setState({ error: '' });

        if (!pubkey) {
            this.setState({
                error: localeString(
                    'views.Tools.watchtowers.addWatchtower.pubkeyRequired'
                )
            });
            return;
        }

        if (!address) {
            this.setState({
                error: localeString(
                    'views.Settings.AddEditNode.serverAddressRequired'
                )
            });
            return;
        }

        if (
            !ValidationUtils.validateNodePubkey(pubkey) ||
            !ValidationUtils.validateNodeHost(address)
        ) {
            this.setState({
                isPubkeyValid: ValidationUtils.validateNodePubkey(pubkey),
                isAddressValid: ValidationUtils.validateNodeHost(address),
                error: localeString(
                    'views.Tools.watchtowers.addWatchtower.invalidFormat'
                )
            });
            return;
        }

        this.setState({ loading: true });
        try {
            requireWatchtowerResult(
                await BackendUtils.addWatchtower({
                    pubkey,
                    address
                })
            );
            if (this.unmounted) return;
            this.setState({ loading: false });
            // The user may have moved on while the request ran
            if (navigation.isFocused()) navigation.goBack();
        } catch (error: any) {
            if (this.unmounted) return;
            this.setState({
                loading: false,
                error: watchtowerErrorMessage(error)
            });
        }
    };

    render() {
        const { navigation } = this.props;
        const {
            loading,
            pubkey,
            address,
            error,
            isPubkeyValid,
            isAddressValid
        } = this.state;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Tools.addWatchtower'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        <View
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center'
                            }}
                        >
                            {loading && (
                                <View style={{ marginRight: 12 }}>
                                    <LoadingIndicator size={24} />
                                </View>
                            )}
                            <TouchableOpacity
                                onPress={this.handleScan}
                                disabled={loading}
                                accessibilityLabel={localeString(
                                    'general.scan'
                                )}
                            >
                                <Scan
                                    fill={themeColor('text')}
                                    width={30}
                                    height={30}
                                />
                            </TouchableOpacity>
                        </View>
                    }
                    navigation={navigation}
                />
                <View
                    style={{
                        ...styles.container
                    }}
                >
                    {error && (
                        <View style={styles.descriptionContainer}>
                            <ErrorMessage message={error} />
                        </View>
                    )}

                    <View style={styles.inputContainer}>
                        <Text
                            style={{
                                ...styles.label,
                                color: themeColor('text')
                            }}
                        >
                            {localeString(
                                'views.Tools.watchtowers.serverPubkey'
                            )}
                        </Text>
                        <TextInput
                            style={{
                                ...styles.input,
                                backgroundColor: themeColor('secondary')
                            }}
                            value={pubkey}
                            onChangeText={(text: string) => {
                                // A pasted pubkey@host:port fills both fields
                                if (text.includes('@')) {
                                    const parsed = parseWatchtowerUri(text);
                                    if (parsed) {
                                        this.setState({
                                            pubkey: parsed.pubkey,
                                            address: parsed.address,
                                            error: '',
                                            isPubkeyValid: true,
                                            isAddressValid: true
                                        });
                                        return;
                                    }
                                }
                                const isValid =
                                    ValidationUtils.validateNodePubkey(
                                        text.trim()
                                    );
                                this.setState({
                                    pubkey: text,
                                    error: '',
                                    isPubkeyValid: isValid
                                });
                            }}
                            textColor={
                                isPubkeyValid
                                    ? themeColor('text')
                                    : themeColor('error')
                            }
                            placeholder={'02abc...'}
                            autoCapitalize="none"
                            autoCorrect={false}
                        />
                    </View>

                    <View style={styles.inputContainer}>
                        <Text
                            style={{
                                ...styles.label,
                                color: themeColor('text')
                            }}
                        >
                            {localeString('views.OpenChannel.host')}
                        </Text>
                        <TextInput
                            style={{
                                ...styles.input,
                                backgroundColor: themeColor('secondary')
                            }}
                            textColor={
                                isAddressValid
                                    ? themeColor('text')
                                    : themeColor('error')
                            }
                            value={address}
                            onChangeText={(text: string) => {
                                const isValid =
                                    ValidationUtils.validateNodeHost(
                                        text.trim()
                                    );
                                this.setState({
                                    address: text,
                                    error: '',
                                    isAddressValid: isValid
                                });
                            }}
                            placeholder={localeString(
                                'views.OpenChannel.hostPort'
                            )}
                            autoCapitalize="none"
                            autoCorrect={false}
                            keyboardType="url"
                        />
                    </View>

                    <View style={styles.descriptionContainer}>
                        <Text
                            style={{
                                ...styles.description,
                                color: themeColor('secondaryText')
                            }}
                        >
                            {localeString(
                                'views.Tools.watchtowers.addWatchtower.explainer'
                            )}
                        </Text>
                    </View>

                    <Button
                        title={localeString('views.Tools.addWatchtower')}
                        onPress={this.addWatchtower}
                        disabled={
                            loading ||
                            !pubkey.trim() ||
                            !address.trim() ||
                            !isPubkeyValid ||
                            !isAddressValid
                        }
                    />
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        padding: 16
    },
    inputContainer: {
        marginBottom: 16
    },
    label: {
        fontSize: 15,
        fontFamily: 'Roboto-Medium'
    },
    input: {
        borderRadius: 8,
        fontSize: 15,
        fontFamily: 'Roboto-Regular'
    },
    descriptionContainer: {
        marginTop: 8,
        marginBottom: 24
    },
    description: {
        fontSize: 14,
        lineHeight: 20,
        fontFamily: 'Roboto-Regular',
        opacity: 0.8
    }
});
