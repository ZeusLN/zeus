import * as React from 'react';
import {
    Alert,
    BackHandler,
    NativeEventSubscription,
    ScrollView,
    Text,
    View
} from 'react-native';
import { Icon, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../../components/Button';
import Header from '../../components/Header';
import Screen from '../../components/Screen';

import CashuStore from '../../stores/CashuStore';
import SettingsStore from '../../stores/SettingsStore';

import { localeString } from '../../utils/LocaleUtils';
import { reAuthNavigation } from '../../utils/NavigationUtils';
import { themeColor } from '../../utils/ThemeUtils';
import UrlUtils from '../../utils/UrlUtils';

interface CashuToolsProps {
    navigation: NativeStackNavigationProp<any, any>;
    CashuStore: CashuStore;
    SettingsStore: SettingsStore;
}

interface CashuToolsState {
    deleting: boolean;
}

@inject('CashuStore', 'SettingsStore')
@observer
export default class CashuTools extends React.Component<
    CashuToolsProps,
    CashuToolsState
> {
    private backHandlerSub?: NativeEventSubscription;

    state: CashuToolsState = {
        deleting: false
    };

    componentDidMount() {
        this.backHandlerSub = BackHandler.addEventListener(
            'hardwareBackPress',
            () => this.state.deleting && this.props.navigation.isFocused()
        );
    }

    componentWillUnmount() {
        this.backHandlerSub?.remove();
        this.props.navigation.setOptions({ gestureEnabled: true });
    }

    handleDeleteData = () => {
        Alert.alert(
            localeString('views.Tools.cashu.deleteData.confirmTitle'),
            localeString('views.Tools.cashu.deleteData.confirmMessage'),
            [
                {
                    text: localeString('general.cancel'),
                    style: 'cancel'
                },
                {
                    text: localeString('general.delete'),
                    style: 'destructive',
                    onPress: async () => {
                        this.setState({ deleting: true });
                        this.props.navigation.setOptions({
                            gestureEnabled: false
                        });
                        try {
                            await this.props.CashuStore.deleteCashuData();
                        } finally {
                            this.props.navigation.setOptions({
                                gestureEnabled: true
                            });
                            this.setState({ deleting: false });
                        }
                    }
                }
            ],
            { cancelable: false }
        );
    };

    render() {
        const { navigation, CashuStore, SettingsStore } = this.props;
        const { seedVersion, loading } = CashuStore;
        const { deleting } = this.state;
        const isLdk = SettingsStore.implementation === 'ldk-node';
        return (
            <Screen>
                <View style={{ flex: 1 }}>
                    <Header
                        leftComponent={deleting ? undefined : 'Back'}
                        centerComponent={{
                            text: localeString('views.Tools.cashu'),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }
                        }}
                        navigation={navigation}
                    />
                    <ScrollView>
                        {seedVersion === 'v2-bip39' && !isLdk && (
                            <>
                                <ListItem
                                    containerStyle={{
                                        backgroundColor: 'transparent'
                                    }}
                                    onPress={() =>
                                        reAuthNavigation(
                                            navigation,
                                            'CashuSeed'
                                        )
                                    }
                                >
                                    <ListItem.Content>
                                        <ListItem.Title
                                            style={{
                                                color: themeColor('text'),
                                                fontFamily: 'Roboto-Regular'
                                            }}
                                        >
                                            {localeString(
                                                'views.Settings.Seed.title'
                                            )}
                                        </ListItem.Title>
                                        <ListItem.Title
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                ),
                                                fontFamily: 'Roboto-Regular'
                                            }}
                                        >
                                            BIP-39
                                        </ListItem.Title>
                                    </ListItem.Content>
                                    <Icon
                                        name="keyboard-arrow-right"
                                        color={themeColor('secondaryText')}
                                    />
                                </ListItem>
                            </>
                        )}

                        {!isLdk && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() =>
                                    navigation.navigate('LegacySeedRecovery')
                                }
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Cashu.LegacySeedRecovery.title'
                                        )}
                                    </ListItem.Title>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('secondaryText'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Cashu.LegacySeedRecovery.subtitle'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        <ListItem
                            containerStyle={{
                                backgroundColor: 'transparent'
                            }}
                            onPress={() =>
                                navigation.navigate('RecoverMintQuote')
                            }
                        >
                            <ListItem.Content>
                                <ListItem.Title
                                    style={{
                                        color: themeColor('text'),
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {localeString(
                                        'views.Cashu.RecoverMintQuote.title'
                                    )}
                                </ListItem.Title>
                                <ListItem.Title
                                    style={{
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {localeString(
                                        'views.Cashu.RecoverMintQuote.subtitle'
                                    )}
                                </ListItem.Title>
                            </ListItem.Content>
                            <Icon
                                name="keyboard-arrow-right"
                                color={themeColor('secondaryText')}
                            />
                        </ListItem>

                        <View style={{ marginTop: 25 }}>
                            <Button
                                title={localeString(
                                    'views.Settings.Ecash.cashuTroubleshooting'
                                )}
                                onPress={() => {
                                    UrlUtils.goToUrl(
                                        'https://docs.zeusln.com/cashu#i-get-an-error-saying-outputs-have-already-been-signed-before-or-already-spent-what-should-i-do'
                                    );
                                }}
                                icon={{
                                    name: 'life-buoy',
                                    type: 'feather',
                                    size: 25
                                }}
                                secondary
                            />
                        </View>

                        <>
                            <View style={{ marginTop: 25 }}>
                                <Button
                                    title={localeString(
                                        'views.Tools.cashu.deleteData'
                                    )}
                                    onPress={this.handleDeleteData}
                                    disabled={loading}
                                    warning
                                />
                            </View>
                            <View
                                style={{
                                    margin: 10,
                                    marginTop: 15
                                }}
                            >
                                <Text
                                    style={{
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.Tools.cashu.deleteData.confirmMessage'
                                    )}
                                </Text>
                            </View>
                        </>
                    </ScrollView>
                </View>
            </Screen>
        );
    }
}
