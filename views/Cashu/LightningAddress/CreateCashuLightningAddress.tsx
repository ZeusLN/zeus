import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { Icon } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../../../components/Button';
import DropdownSetting from '../../../components/DropdownSetting';
import Screen from '../../../components/Screen';
import Header from '../../../components/Header';
import LoadingIndicator from '../../../components/LoadingIndicator';
import { ErrorMessage } from '../../../components/SuccessErrorMessage';
import { Row } from '../../../components/layout/Row';

import CashuStore from '../../../stores/CashuStore';
import LightningAddressStore from '../../../stores/LightningAddressStore';
import SettingsStore from '../../../stores/SettingsStore';

import { localeString } from '../../../utils/LocaleUtils';
import { themeColor } from '../../../utils/ThemeUtils';

import ZeusPayIcon from '../../../assets/images/SVG/zeus-pay.svg';

interface CreateCashuLightningAddressProps {
    navigation: NativeStackNavigationProp<any, any>;
    CashuStore: CashuStore;
    LightningAddressStore: LightningAddressStore;
    SettingsStore: SettingsStore;
    route: Route<'CreateCashuLightningAddress', { switchTo: boolean }>;
}

interface MintItem {
    key: string;
    value: string;
}

interface CreateCashuLightningAddressState {
    mintList: Array<MintItem>;
    mintUrl: string;
    loading: boolean;
}

@inject('CashuStore', 'LightningAddressStore', 'SettingsStore')
@observer
export default class CreateCashuLightningAddress extends React.Component<
    CreateCashuLightningAddressProps,
    CreateCashuLightningAddressState
> {
    isInitialFocus = true;
    focusListener: any = null;
    // set when a save succeeds while another screen is on top
    leaveOnFocus = false;

    state = {
        mintList: [],
        mintUrl: '',
        loading: false
    };

    async componentDidMount() {
        const { navigation } = this.props;

        this.loadMints();

        // triggers when loaded from navigation or back action
        this.focusListener = navigation.addListener('focus', this.handleFocus);
    }

    componentWillUnmount(): void {
        if (this.focusListener) {
            this.focusListener();
        }
    }

    loadMints = () => {
        const { CashuStore } = this.props;
        const { selectedMintUrl, mintUrls, mintInfos } = CashuStore;

        const mintList: Array<MintItem> = mintUrls
            ? mintUrls.map((mintUrl) => {
                  const mintInfo = mintInfos[mintUrl];
                  return {
                      key: mintInfo?.name || mintUrl,
                      value: mintUrl
                  };
              })
            : [];

        this.setState({
            mintList,
            mintUrl: selectedMintUrl
        });
    };

    handleFocus = () => {
        if (this.leaveOnFocus) {
            // the address was saved while the screen was covered.
            // onSaved() waits for another focus if it still is
            this.leaveOnFocus = false;
            this.onSaved();
            return;
        }
        if (this.isInitialFocus) {
            this.isInitialFocus = false;
        } else {
            this.loadMints();
        }
    };

    // After a successful save. goBack() and popTo() have no target and act
    // on the top route, so leave only while this screen is on top. When
    // another screen covers it (the Lockscreen, the wallet list), leave on
    // the next focus. Returns true if the screen left now
    onSaved = () => {
        if (!this.props.navigation.isFocused()) {
            this.leaveOnFocus = true;
            return false;
        }
        this.leaveScreen();
        return true;
    };

    leaveScreen = () => {
        const { navigation, route } = this.props;
        if (route.params?.switchTo) {
            navigation.popTo('LightningAddress');
        } else {
            // Opened only from ReceiveEcash and Get started on the ZEUS Pay
            // screen, so go back to whichever opened it
            navigation.goBack();
        }
    };

    render() {
        const {
            navigation,
            LightningAddressStore,
            CashuStore,
            SettingsStore,
            route
        } = this.props;
        const { mintUrl, mintList } = this.state;
        const { createCashu, update, error_msg } = LightningAddressStore;
        const { updateSettingsGroup } = SettingsStore;
        const switchTo = route.params?.switchTo;

        const mintsNotConfigured = mintList.length === 0;
        // The values are mint URLs, so the picker shows the option's label (the
        // mint's name, or its URL when it has none). With no mint selected a
        // first option asks for one
        const mintValues: Array<MintItem> = mintUrl
            ? mintList
            : [
                  { key: localeString('cashu.selectMint'), value: '' },
                  ...mintList
              ];

        const loading = this.state.loading || LightningAddressStore.loading;

        const InfoButton = () => (
            <View>
                <Icon
                    name="info"
                    onPress={() => {
                        navigation.navigate('CashuLightningAddressInfo');
                    }}
                    color={themeColor('text')}
                    underlayColor="transparent"
                    size={35}
                />
            </View>
        );

        return (
            <Screen>
                <View style={{ flex: 1 }}>
                    <Header
                        leftComponent="Back"
                        centerComponent={
                            <ZeusPayIcon
                                fill={themeColor('text')}
                                width={30}
                                height={30}
                            />
                        }
                        rightComponent={
                            !loading ? (
                                <Row align="flex-end">
                                    <InfoButton />
                                </Row>
                            ) : undefined
                        }
                        navigation={navigation}
                    />
                    <View style={{ flex: 1, margin: 5 }}>
                        {loading && <LoadingIndicator />}
                        {!loading && !!error_msg && (
                            <ErrorMessage message={error_msg} dismissable />
                        )}
                        {!loading && (
                            <>
                                <View style={{ flex: 1 }}>
                                    <View style={styles.wrapper}>
                                        {mintsNotConfigured ? (
                                            <View style={{ marginTop: 20 }}>
                                                <Button
                                                    title={localeString(
                                                        'cashu.tapToConfigure'
                                                    )}
                                                    warning
                                                    onPress={() =>
                                                        navigation.navigate(
                                                            'Mints'
                                                        )
                                                    }
                                                />
                                            </View>
                                        ) : (
                                            <DropdownSetting
                                                title={localeString(
                                                    'cashu.mint'
                                                )}
                                                selectedValue={mintUrl}
                                                values={mintValues}
                                                onValueChange={(
                                                    value: string
                                                ) => {
                                                    this.setState({
                                                        mintUrl: value
                                                    });
                                                }}
                                            />
                                        )}
                                    </View>
                                </View>
                                <View style={{ bottom: 15, margin: 10 }}>
                                    <Button
                                        title={
                                            switchTo
                                                ? localeString(
                                                      'views.Settings.LightningAddress.switchToCashu'
                                                  )
                                                : localeString(
                                                      'views.Settings.LightningAddress.create'
                                                  )
                                        }
                                        onPress={async () => {
                                            if (switchTo) {
                                                this.setState({
                                                    loading: true
                                                });
                                                try {
                                                    const response =
                                                        await update({
                                                            mint_url: mintUrl,
                                                            cashu_pubkey:
                                                                CashuStore
                                                                    .cashuWallets[
                                                                    mintUrl
                                                                ].pubkey,
                                                            address_type:
                                                                'cashu'
                                                        });
                                                    if (response.success) {
                                                        await updateSettingsGroup(
                                                            'lightningAddress',
                                                            {
                                                                mintUrl
                                                            }
                                                        );
                                                        if (this.onSaved()) {
                                                            return;
                                                        }
                                                        // covered: turn the spinner off below
                                                    }
                                                } catch (e) {
                                                    console.error(e);
                                                }
                                                this.setState({
                                                    loading: false
                                                });
                                            } else {
                                                createCashu(mintUrl)
                                                    .then((response) => {
                                                        if (response.success) {
                                                            this.onSaved();
                                                        }
                                                    })
                                                    .catch((e) =>
                                                        console.log(
                                                            'Error creating Cashu Lightning address',
                                                            e
                                                        )
                                                    );
                                            }
                                        }}
                                        disabled={
                                            mintsNotConfigured || !mintUrl
                                        }
                                    />
                                </View>
                            </>
                        )}
                    </View>
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    wrapper: {
        paddingTop: 5,
        paddingBottom: 5,
        paddingLeft: 15,
        paddingRight: 15
    }
});
