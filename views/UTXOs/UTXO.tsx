import * as React from 'react';
import {
    StyleSheet,
    ScrollView,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Amount from './../../components/Amount';
import Header from '../../components/Header';
import KeyValue from './../../components/KeyValue';
import Screen from './../../components/Screen';
import Button from '../../components/Button';

import Utxo from './../../models/Utxo';
import { localeString } from './../../utils/LocaleUtils';
import { themeColor } from './../../utils/ThemeUtils';
import { isKeyExposed } from './../../utils/QuantumExposureUtils';
import UrlUtils from './../../utils/UrlUtils';
import NodeInfoStore from './../../stores/NodeInfoStore';
import UTXOsStore from './../../stores/UTXOsStore';
import storage from '../../storage';

interface UTXOProps {
    navigation: NativeStackNavigationProp<any, any>;
    NodeInfoStore: NodeInfoStore;
    UTXOsStore: UTXOsStore;
    route: Route<'UTXO', { utxo: Utxo; onLabelUpdate?: () => void }>;
}

interface UTXOState {
    storedLabel: string;
}

@inject('NodeInfoStore', 'UTXOsStore')
@observer
export default class UTXO extends React.Component<UTXOProps, UTXOState> {
    state = {
        storedLabel: ''
    };

    async componentDidMount() {
        const { navigation } = this.props;
        const { utxo } = this.props.route?.params;
        const key = utxo.getOutpoint;

        const updateStoredLabel = async () => {
            const storedLabel = await storage.getItem(key!);
            this.setState({ storedLabel: storedLabel || '' });
        };

        navigation.addListener('focus', updateStoredLabel);
        await updateStoredLabel();
    }

    render() {
        const { NodeInfoStore, UTXOsStore, navigation, route } = this.props;
        const utxo = route.params?.utxo;
        const { testnet } = NodeInfoStore;

        const {
            getOutpoint,
            address,
            confirmations,
            getConfs,
            isUnconfirmed,
            blockheight
        } = utxo;
        const amount = utxo.getAmount;
        const exposure = UTXOsStore.getKeyExposure(utxo);
        const exposed = isKeyExposed(exposure);
        const tx = utxo.txid || utxo.outpoint.txid_str;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('general.utxo'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <View style={styles.container}>
                    <ScrollView
                        style={styles.content}
                        keyboardShouldPersistTaps="handled"
                        contentContainerStyle={styles.scrollContent}
                    >
                        <View style={styles.center}>
                            <Amount
                                sats={amount}
                                jumboText
                                toggleable
                                sensitive
                            />
                        </View>

                        <KeyValue
                            keyValue={localeString('general.outpoint')}
                            value={getOutpoint}
                            showCopyIcon
                        />

                        {!!address && (
                            <KeyValue
                                keyValue={localeString('general.address')}
                                value={
                                    <TouchableOpacity
                                        onPress={() =>
                                            UrlUtils.goToBlockExplorerAddress(
                                                address,
                                                testnet
                                            )
                                        }
                                    >
                                        <Text
                                            style={[
                                                styles.valueWithLink,
                                                {
                                                    color: themeColor(
                                                        'highlight'
                                                    )
                                                }
                                            ]}
                                        >
                                            {address}
                                        </Text>
                                    </TouchableOpacity>
                                }
                                sensitive
                            />
                        )}

                        <KeyValue
                            keyValue={localeString(
                                'views.Transaction.transactionHash'
                            )}
                            value={
                                <TouchableOpacity
                                    onPress={() =>
                                        UrlUtils.goToBlockExplorerTXID(
                                            tx,
                                            testnet
                                        )
                                    }
                                >
                                    <Text
                                        style={[
                                            styles.valueWithLink,
                                            { color: themeColor('highlight') }
                                        ]}
                                    >
                                        {tx}
                                    </Text>
                                </TouchableOpacity>
                            }
                            sensitive
                        />

                        {confirmations != null && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.Transaction.numConf'
                                )}
                                value={getConfs}
                                color={isUnconfirmed ? 'red' : 'green'}
                                sensitive
                            />
                        )}

                        {blockheight && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.Transaction.blockHeight'
                                )}
                                value={blockheight}
                                sensitive
                            />
                        )}

                        <KeyValue
                            keyValue={localeString('views.UTXOs.keyExposure')}
                            value={localeString(
                                exposed
                                    ? 'views.UTXOs.keyExposure.exposed'
                                    : `views.UTXOs.keyExposure.${exposure}`
                            )}
                            color={exposed ? themeColor('bitcoin') : undefined}
                            disableCopy
                        />
                        <Text
                            style={[
                                styles.exposureInfo,
                                { color: themeColor('secondaryText') }
                            ]}
                        >
                            {localeString(
                                `views.UTXOs.keyExposure.${exposure}.info`
                            )}
                            {exposed &&
                                `\n\n${localeString(
                                    'views.UTXOs.keyExposure.exposed.advice'
                                )}`}
                        </Text>

                        {this.state.storedLabel && (
                            <KeyValue
                                keyValue={localeString('views.UTXOs.label')}
                                value={this.state.storedLabel}
                                sensitive
                                showCopyIcon
                                mempoolLink={() =>
                                    navigation.navigate('AddNotes', {
                                        noteKey: utxo.getOutpoint,
                                        context: 'label'
                                    })
                                }
                            />
                        )}
                    </ScrollView>

                    <View
                        style={[
                            styles.buttonContainer,
                            { backgroundColor: themeColor('background') }
                        ]}
                    >
                        {utxo.getOutpoint && (
                            <Button
                                title={
                                    this.state.storedLabel
                                        ? localeString(
                                              'views.UTXOs.updateLabel'
                                          )
                                        : localeString('views.UTXOs.addLabel')
                                }
                                onPress={() =>
                                    navigation.navigate('AddNotes', {
                                        noteKey: utxo.getOutpoint,
                                        context: 'label'
                                    })
                                }
                                noUppercase
                            />
                        )}
                    </View>
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        display: 'flex',
        flexDirection: 'column'
    },
    content: {
        flex: 1,
        paddingLeft: 20,
        paddingRight: 20
    },
    scrollContent: {
        paddingBottom: 20
    },
    center: {
        alignItems: 'center',
        paddingTop: 15,
        paddingBottom: 15
    },
    exposureInfo: {
        fontFamily: 'Roboto-Regular',
        fontSize: 14,
        paddingBottom: 10
    },
    valueWithLink: {
        paddingBottom: 5,
        fontFamily: 'Roboto-Regular'
    },
    buttonContainer: {
        paddingHorizontal: 20,
        paddingBottom: 15,
        width: '100%'
    }
});
