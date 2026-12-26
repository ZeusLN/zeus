import * as React from 'react';
import { FlatList, View } from 'react-native';
import { Button, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import AccountFilter from './../../components/AccountFilter';
import Amount from './../../components/Amount';
import Header from '../../components/Header';
import LoadingIndicator from './../../components/LoadingIndicator';
import Screen from './../../components/Screen';

import { localeString } from './../../utils/LocaleUtils';
import BackendUtils from './../../utils/BackendUtils';
import { themeColor } from './../../utils/ThemeUtils';

import UTXOsStore from './../../stores/UTXOsStore';
import storage from '../../storage';

import { reaction } from 'mobx';

interface CoinControlProps {
    navigation: NativeStackNavigationProp<any, any>;
    UTXOsStore: UTXOsStore;
    route: Route<'CoinControl', { account: string }>;
}

interface CoinControlState {
    account: string;
    utxoLabels: Record<string, string>;
}

@inject('UTXOsStore')
@observer
export default class CoinControl extends React.Component<
    CoinControlProps,
    CoinControlState
> {
    reactionDisposer: (() => void) | null = null;
    focusListener: (() => void) | null = null;
    private isMountedFlag = false;

    constructor(props: CoinControlProps) {
        super(props);

        const accountParam = props.route.params.account;
        const account =
            accountParam && accountParam === 'On-chain'
                ? 'default'
                : accountParam;

        this.state = {
            account: account || 'default',
            utxoLabels: {}
        };
    }

    loadUtxoLabels = async () => {
        const { UTXOsStore } = this.props;
        const { utxos } = UTXOsStore;
        const entries = await Promise.all(
            utxos.map(async (utxo) => {
                const key = utxo.getOutpoint;
                const label = await storage.getItem(key!);
                return [key, label] as const;
            })
        );
        if (!this.isMountedFlag) return;

        const utxoLabels: Record<string, string> = {};
        for (const [key, label] of entries) {
            if (label) {
                utxoLabels[key] = label;
            }
        }

        this.setState({ utxoLabels });
    };

    async componentDidMount() {
        this.isMountedFlag = true;
        const { UTXOsStore, navigation } = this.props;
        const { account } = this.state;
        const { getUTXOs, listAccounts } = UTXOsStore;

        getUTXOs({ account });

        if (BackendUtils.supportsAccounts()) {
            listAccounts();
        }

        this.reactionDisposer = reaction(
            () => UTXOsStore.utxos.slice(),
            async (utxos) => {
                if (utxos.length > 0) {
                    await this.loadUtxoLabels();
                }
            }
        );

        this.focusListener = navigation.addListener('focus', async () => {
            await this.loadUtxoLabels();
        });
    }

    componentWillUnmount() {
        this.isMountedFlag = false;
        this.reactionDisposer?.();
        this.focusListener?.();
    }

    extractUtxoKey = (item: any, index: number) => {
        const outpoint = item?.getOutpoint;
        return outpoint && outpoint !== 'undefined:undefined'
            ? outpoint
            : `utxo-${index}`;
    };

    handleRefresh = () => {
        this.props.UTXOsStore.getUTXOs({ account: this.state.account });
    };

    renderUtxoItem = ({ item }: { item: any }) => {
        const { navigation } = this.props;
        const { utxoLabels } = this.state;
        const key = item.getOutpoint;
        const message = utxoLabels[key!];
        const subTitle = item.address;

        return (
            <ListItem
                containerStyle={{
                    borderBottomWidth: 0,
                    backgroundColor: 'transparent'
                }}
                onPress={() => {
                    navigation.navigate('Utxo', {
                        utxo: item
                    });
                }}
            >
                <ListItem.Content>
                    <Amount sats={item.getAmount} sensitive />
                    <ListItem.Subtitle
                        right
                        style={{
                            color: themeColor('secondaryText'),
                            fontSize: 10
                        }}
                    >
                        {subTitle}
                    </ListItem.Subtitle>

                    {message && (
                        <ListItem.Subtitle
                            right
                            style={{
                                color: themeColor('secondaryText'),
                                fontSize: 10
                            }}
                        >
                            {`${localeString('general.label')}: ${message}`}
                        </ListItem.Subtitle>
                    )}
                </ListItem.Content>
            </ListItem>
        );
    };

    renderSeparator = () => (
        <View
            style={{
                height: 0.4,
                backgroundColor: themeColor('separator')
            }}
        />
    );

    render() {
        const { navigation, UTXOsStore } = this.props;
        const { account, utxoLabels } = this.state;
        const { loading, utxos, getUTXOs, accounts } = UTXOsStore;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text:
                            utxos.length > 0
                                ? `${localeString('general.coins')} (${
                                      utxos.length
                                  })`
                                : localeString('general.coins'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />

                {BackendUtils.supportsAccounts() && accounts?.length > 0 && (
                    <AccountFilter
                        default={account}
                        items={accounts}
                        refresh={(account: string) => {
                            getUTXOs({ account });
                            this.setState({ account });
                        }}
                        showAll
                    />
                )}

                {loading ? (
                    <View style={{ padding: 50 }}>
                        <LoadingIndicator />
                    </View>
                ) : !!utxos && utxos.length > 0 ? (
                    <FlatList
                        data={utxos}
                        extraData={utxoLabels}
                        renderItem={this.renderUtxoItem}
                        keyExtractor={this.extractUtxoKey}
                        ItemSeparatorComponent={this.renderSeparator}
                        refreshing={loading}
                        onRefresh={this.handleRefresh}
                    />
                ) : (
                    <Button
                        title={localeString('views.UTXOs.CoinControl.noUTXOs')}
                        icon={{
                            name: 'error-outline',
                            size: 25,
                            color: themeColor('text')
                        }}
                        onPress={this.handleRefresh}
                        buttonStyle={{
                            backgroundColor: 'transparent',
                            borderRadius: 30
                        }}
                        titleStyle={{
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }}
                    />
                )}
            </Screen>
        );
    }
}
