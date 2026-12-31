import * as React from 'react';
import {
    Alert,
    Dimensions,
    ScrollView,
    StyleSheet,
    TouchableOpacity,
    View
} from 'react-native';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { ButtonGroup } from '@rneui/themed';
import Clipboard from '@react-native-clipboard/clipboard';

import AddressInput from '../../../components/AddressInput';
import Amount from '../../../components/Amount';
import AmountInput from '../../../components/AmountInput';
import Button from '../../../components/Button';
import { ChannelItem } from '../../../components/Channels/ChannelItem';
import Header from '../../../components/Header';
import HopPicker from '../../../components/HopPicker';
import InfoButton from '../../../components/InfoButton';
import LoadingIndicator from '../../../components/LoadingIndicator';
import OnchainFeeInput from '../../../components/OnchainFeeInput';
import Screen from '../../../components/Screen';
import Text from '../../../components/Text';
import { Row } from '../../../components/layout/Row';

import Channel from '../../../models/Channel';

import AddressUtils from '../../../utils/AddressUtils';
import { getRawAmountFromSats } from '../../../utils/AmountUtils';
import BackendUtils from '../../../utils/BackendUtils';
import { getButtonGroupStyles } from '../../../utils/buttonGroupStyles';
import { localeString } from '../../../utils/LocaleUtils';
import {
    getMaxSpliceInSats,
    getMaxSpliceOutSats,
    getSpliceFeeRatePerKw,
    getSpliceOutFeeSats
} from '../../../utils/SpliceFeeUtils';
import {
    LDK_ANCHOR_RESERVE_PER_CHANNEL_SATS,
    SpliceDirection,
    getSpliceAmountError,
    getSpliceChannelError,
    getSpliceOutAvailableSats
} from '../../../utils/SpliceUtils';
import { themeColor } from '../../../utils/ThemeUtils';
import { numberWithCommas } from '../../../utils/UnitsUtils';

import ChannelsStore from '../../../stores/ChannelsStore';
import ModalStore from '../../../stores/ModalStore';
import SpliceStore from '../../../stores/SpliceStore';
import UnitsStore from '../../../stores/UnitsStore';

import { SpliceReviewParams } from './SpliceReview';

import CloseIcon from '../../../assets/images/SVG/Close.svg';

interface SpliceProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: Route<'Splice', { scannedAddress?: string }>;
    ChannelsStore: ChannelsStore;
    ModalStore: ModalStore;
    SpliceStore: SpliceStore;
    UnitsStore: UnitsStore;
}

interface SpliceState {
    direction: SpliceDirection;
    channel: Channel | null;
    amount: string;
    satAmount: number;
    // Set when Max couldn't be shown in fiat; the amount is then in sats
    fiatError?: string;
    // sat/vB, as typed or picked
    feeRate: string;
    // Splice-out destination; empty means our own wallet
    address: string;
}

const DIRECTIONS: SpliceDirection[] = ['in', 'out'];

@inject('ChannelsStore', 'ModalStore', 'SpliceStore', 'UnitsStore')
@observer
export default class Splice extends React.Component<SpliceProps, SpliceState> {
    private focusListener: (() => void) | undefined;

    state: SpliceState = {
        direction: 'in',
        channel: null,
        amount: '',
        satAmount: 0,
        fiatError: undefined,
        feeRate: '',
        address: ''
    };

    componentDidMount() {
        const { navigation, SpliceStore } = this.props;

        SpliceStore.reset();

        // Also fires on first focus. Balances change after a splice, so they
        // are reloaded whenever the user comes back to the form.
        this.focusListener = navigation.addListener('focus', () => {
            this.props.ChannelsStore.getChannels();
            this.props.SpliceStore.loadSpliceInAvailable();
        });
    }

    componentDidUpdate(prevProps: Readonly<SpliceProps>) {
        const { route, navigation } = this.props;
        const scannedAddress = route.params?.scannedAddress;

        if (
            scannedAddress &&
            scannedAddress !== prevProps.route.params?.scannedAddress
        ) {
            this.setState({ address: scannedAddress });
            navigation.setParams({ scannedAddress: undefined });
        }
    }

    componentWillUnmount() {
        if (this.focusListener) {
            this.focusListener();
        }
    }

    private validateChannel = (channel: Channel): boolean => {
        const error = getSpliceChannelError(
            channel.isActive,
            !!this.props.SpliceStore.getPendingSplice(channel)
        );
        if (error) {
            Alert.alert(localeString('general.error'), error);
            return false;
        }
        return true;
    };

    private getAvailableSats = (): number | null => {
        const { direction, channel } = this.state;
        if (direction === 'in') {
            return this.props.SpliceStore.spliceInAvailableSats;
        }
        return channel
            ? getSpliceOutAvailableSats(channel.sendingCapacity)
            : null;
    };

    // null without a valid rate, or where the node picks it
    private getFeeRatePerKw = (): number | null =>
        BackendUtils.supportsSpliceFeeRate()
            ? getSpliceFeeRatePerKw(this.state.feeRate)
            : null;

    // null while the fee can't be known: no rate, or no valid address
    private getSpliceOutFee = (): number | null => {
        const { address } = this.state;
        const feeRatePerKw = this.getFeeRatePerKw();
        if (feeRatePerKw === null) return null;
        if (!address) return getSpliceOutFeeSats(feeRatePerKw);
        const scriptLength = AddressUtils.getOutputScriptLength(address);
        return scriptLength === null
            ? null
            : getSpliceOutFeeSats(feeRatePerKw, scriptLength);
    };

    private getMaxSats = (): number | null => {
        const { direction, channel } = this.state;
        const feeRatePerKw = this.getFeeRatePerKw();
        if (feeRatePerKw === null) return null;

        if (direction === 'in') {
            const { spliceInAvailableSats, spliceInCoins } =
                this.props.SpliceStore;
            return spliceInAvailableSats === null
                ? null
                : getMaxSpliceInSats({
                      feeRatePerKw,
                      availableSats: spliceInAvailableSats,
                      coins: spliceInCoins
                  });
        }

        const feeSats = this.getSpliceOutFee();
        return channel && feeSats !== null
            ? getMaxSpliceOutSats({
                  feeSats,
                  capacity: Number(channel.capacity),
                  localBalance: Number(channel.localBalance),
                  sendingCapacity: Number(channel.sendingCapacity),
                  commitmentFeeRatePerKw: Number(channel.fee_per_kw),
                  weOpenedChannel: !!channel.initiator
              })
            : null;
    };

    private getAmountError = (): string | null => {
        const { direction, amount, satAmount } = this.state;
        const availableSats = this.getAvailableSats();
        if (!amount || availableSats === null) return null;
        // Max is the limit when it is known: a splice-in above it works only
        // if the node happens to pick fewer coins, and a splice-out above it
        // leaves too little for the new channel's reserve. What Max holds
        // back counts as fee
        const maxSats = this.getMaxSats();
        const leastFeeSats =
            maxSats !== null
                ? availableSats - maxSats
                : direction === 'out'
                ? this.getSpliceOutFee()
                : null;
        return getSpliceAmountError(
            direction,
            satAmount,
            availableSats,
            leastFeeSats ?? 0
        );
    };

    private onMax = (maxSats: number) => {
        const { amount, error } = getRawAmountFromSats(maxSats);
        // the exact sats, which fiat digits are too coarse to carry
        this.setState({ amount, satAmount: maxSats, fiatError: error });
    };

    private getAddressError = (): string | null => {
        const { direction, address } = this.state;
        if (direction !== 'out' || !address) return null;
        // decoded, checksum included: an address the fee and Max can't be
        // worked out for is one the node can't pay
        return AddressUtils.isAddressForNodeNetwork(address)
            ? null
            : localeString('views.Splice.error.invalidAddress');
    };

    private onPaste = async () => {
        const text = await Clipboard.getString();
        const { value } = AddressUtils.processBIP21Uri(text.trim());
        this.setState({ address: value || '' });
    };

    private onReview = () => {
        const { navigation } = this.props;
        const { direction, channel, satAmount, address, feeRate } = this.state;
        if (!channel) return;
        const feeRatePerKw = this.getFeeRatePerKw();

        const params: SpliceReviewParams = {
            direction,
            fundingTxid: channel.channel_point.split(':')[0],
            channelName: channel.displayName || '',
            capacitySats: Number(channel.capacity),
            amountSats: satAmount,
            address: direction === 'out' && address ? address : undefined,
            ...(feeRatePerKw !== null && {
                feeRate,
                feeRatePerKw,
                feeSats:
                    direction === 'out'
                        ? this.getSpliceOutFee() ?? undefined
                        : undefined
            })
        };
        navigation.navigate('SpliceReview', params);
    };

    private renderDirectionToggle = () => {
        const { direction } = this.state;
        const selectedIndex = DIRECTIONS.indexOf(direction);
        const groupStyles = getButtonGroupStyles();

        const buttonElement = (title: string, index: number) => (
            <Text
                style={{
                    fontFamily: 'Roboto-Regular',
                    color:
                        selectedIndex === index
                            ? themeColor('background')
                            : themeColor('text')
                }}
            >
                {title}
            </Text>
        );

        return (
            <ButtonGroup
                onPress={(index: number) =>
                    this.setState({ direction: DIRECTIONS[index] })
                }
                selectedIndex={selectedIndex}
                buttons={[
                    {
                        element: () =>
                            buttonElement(
                                localeString('views.Splice.confirmIn'),
                                0
                            )
                    },
                    {
                        element: () =>
                            buttonElement(
                                localeString('views.Splice.confirmOut'),
                                1
                            )
                    }
                ]}
                selectedButtonStyle={groupStyles.selectedButtonStyle}
                containerStyle={groupStyles.containerStyle}
                innerBorderStyle={groupStyles.innerBorderStyle}
            />
        );
    };

    private renderDestinationSection = () => {
        const { address } = this.state;
        const addressError = this.getAddressError();

        if (!BackendUtils.supportsSpliceOutToAddress()) {
            return (
                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>
                        {localeString('general.destination')}
                    </Text>
                    <Text
                        style={{
                            ...styles.message,
                            color: themeColor('secondaryText')
                        }}
                    >
                        {localeString('views.Splice.destinationNodeWalletOnly')}
                    </Text>
                </View>
            );
        }

        return (
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>
                    {localeString('general.destination')}
                </Text>
                <AddressInput
                    value={address}
                    onChangeText={(text: string) =>
                        this.setState({ address: text.trim() })
                    }
                    onScan={() =>
                        this.props.navigation.navigate('SpliceQRScanner')
                    }
                    placeholder="bc1..."
                />
                {addressError ? (
                    <Text
                        style={{
                            ...styles.message,
                            color: themeColor('warning')
                        }}
                    >
                        {addressError}
                    </Text>
                ) : (
                    <Text
                        style={{
                            ...styles.message,
                            color: themeColor('secondaryText')
                        }}
                    >
                        {address
                            ? localeString('views.Splice.destinationExternal')
                            : localeString('views.Splice.destinationOwnWallet')}
                    </Text>
                )}
                <View style={styles.pasteButton}>
                    <Button
                        title={localeString('general.paste')}
                        onPress={this.onPaste}
                        secondary
                    />
                </View>
            </View>
        );
    };

    private renderChannelSection = () => {
        const { ChannelsStore, UnitsStore } = this.props;
        const { channel } = this.state;

        return (
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>
                    {localeString('views.Channel.title')}
                </Text>
                {channel ? (
                    <View style={styles.selectedChannel}>
                        <View
                            style={{
                                ...styles.channelCard,
                                backgroundColor: themeColor('secondary')
                            }}
                        >
                            <ChannelItem
                                title={channel.displayName}
                                localBalance={channel.localBalance}
                                remoteBalance={channel.remoteBalance}
                                sendingCapacity={channel.sendingCapacity}
                                receivingCapacity={channel.receivingCapacity}
                                outboundReserve={channel.localReserveBalance}
                                inboundReserve={channel.remoteReserveBalance}
                                isBelowReserve={channel.isBelowReserve}
                                selected={false}
                            />
                        </View>
                        <TouchableOpacity
                            style={styles.unselectButton}
                            onPress={() => this.setState({ channel: null })}
                            accessibilityLabel={localeString(
                                'general.unselect'
                            )}
                            accessibilityHint={localeString(
                                'general.removeSelected'
                            )}
                        >
                            <CloseIcon
                                width={15}
                                height={15}
                                fill={themeColor('text')}
                            />
                        </TouchableOpacity>
                    </View>
                ) : (
                    <HopPicker
                        onValueChange={(channels: Channel[]) =>
                            this.setState({ channel: channels[0] || null })
                        }
                        ChannelsStore={ChannelsStore}
                        UnitsStore={UnitsStore}
                        selectionMode="single"
                        onChannelValidation={this.validateChannel}
                        hideTitle
                    />
                )}
            </View>
        );
    };

    private renderFeeSection = () => (
        <View style={styles.section}>
            <Text style={styles.sectionTitle}>
                {localeString('views.Channel.feeRate')}
            </Text>
            <Text
                style={{
                    ...styles.message,
                    color: themeColor('secondaryText')
                }}
            >
                {localeString('views.Send.feeSatsVbyte')}
            </Text>
            <OnchainFeeInput
                fee={this.state.feeRate}
                onChangeFee={(feeRate: string) => this.setState({ feeRate })}
                navigation={this.props.navigation}
            />
        </View>
    );

    private renderInfoButton = (
        testID: string,
        label: string,
        text: Array<string>
    ) => {
        const fontScale = Dimensions.get('window').fontScale || 1;
        return (
            <InfoButton
                testID={testID}
                onPress={() => this.props.ModalStore.toggleInfoModal({ text })}
                hitSlop={10}
                accessibilityLabel={localeString(
                    'general.infoAccessibilityLabel',
                    { label }
                )}
                size={Math.round(16 * fontScale)}
                color={themeColor('secondaryText')}
                style={styles.infoButton}
            />
        );
    };

    private renderAvailableAndMax = () => {
        const {
            loadingSpliceInAvailable,
            spliceInAvailableError,
            spliceInReserveSats
        } = this.props.SpliceStore;
        const isIn = this.state.direction === 'in';
        const availableSats = this.getAvailableSats();

        if (isIn && loadingSpliceInAvailable && availableSats === null) {
            return <LoadingIndicator size={20} />;
        }

        if (isIn && spliceInAvailableError) {
            return (
                <Text
                    style={{
                        ...styles.message,
                        color: themeColor('warning')
                    }}
                >
                    {`${localeString(
                        'views.Splice.error.availableLoad'
                    )}: ${spliceInAvailableError}`}
                </Text>
            );
        }

        if (availableSats === null) return null;

        const maxSats = this.getMaxSats();
        const availableInfo = isIn
            ? [
                  localeString('views.Splice.availableInNote'),
                  ...(spliceInReserveSats > 0
                      ? [
                            localeString('views.Splice.reserveNote', {
                                perChannel: numberWithCommas(
                                    LDK_ANCHOR_RESERVE_PER_CHANNEL_SATS
                                ),
                                reserve: numberWithCommas(spliceInReserveSats)
                            })
                        ]
                      : [])
              ]
            : [localeString('views.Splice.availableOutNote')];

        return (
            <Row justify="space-between" style={styles.amountsRow}>
                <Row>
                    <Text
                        style={{
                            ...styles.message,
                            color: themeColor('secondaryText'),
                            marginRight: 5
                        }}
                    >
                        {`${localeString('views.Splice.available')}:`}
                    </Text>
                    <Amount sats={availableSats} sensitive toggleable />
                    {this.renderInfoButton(
                        'available-info',
                        localeString('views.Splice.available'),
                        availableInfo
                    )}
                </Row>
                {!!maxSats && (
                    <Row>
                        <TouchableOpacity
                            onPress={() => this.onMax(maxSats)}
                            accessibilityRole="button"
                        >
                            <Row>
                                <Text
                                    style={{
                                        ...styles.message,
                                        color: themeColor('highlight'),
                                        marginRight: 5
                                    }}
                                >
                                    {`${localeString('general.max')}:`}
                                </Text>
                                <Amount
                                    sats={maxSats}
                                    sensitive
                                    color="highlight"
                                />
                            </Row>
                        </TouchableOpacity>
                        {this.renderInfoButton(
                            'max-info',
                            localeString('general.max'),
                            [
                                isIn
                                    ? localeString('views.Splice.maxInNote')
                                    : localeString('views.Splice.maxOutNote')
                            ]
                        )}
                    </Row>
                )}
            </Row>
        );
    };

    render() {
        const { navigation } = this.props;
        const { direction, channel, amount, fiatError } = this.state;
        const isOut = direction === 'out';
        const picksFeeRate = BackendUtils.supportsSpliceFeeRate();
        const amountError = this.getAmountError();

        const canReview =
            !!channel &&
            !!amount &&
            this.getAvailableSats() !== null &&
            (!picksFeeRate || this.getFeeRatePerKw() !== null) &&
            !amountError &&
            !this.getAddressError();

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Splice.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />

                <ScrollView
                    contentContainerStyle={styles.content}
                    keyboardShouldPersistTaps="handled"
                >
                    {this.renderDirectionToggle()}

                    <Text
                        style={{
                            ...styles.message,
                            ...styles.explainer,
                            color: themeColor('secondaryText')
                        }}
                    >
                        {isOut
                            ? localeString('views.Splice.outExplainer')
                            : localeString('views.Splice.inExplainer')}
                    </Text>

                    {this.renderChannelSection()}

                    {picksFeeRate && this.renderFeeSection()}

                    <View style={styles.section}>
                        <AmountInput
                            amount={amount}
                            title={localeString('general.amount')}
                            onAmountChange={(
                                newAmount: string,
                                satAmount: string | number
                            ) =>
                                this.setState({
                                    amount: newAmount || '',
                                    satAmount: Number(satAmount) || 0
                                })
                            }
                            error={!!amountError}
                            forceUnit={fiatError ? 'sats' : undefined}
                            hideUnitChangeButton={!!fiatError}
                            fiatError={fiatError}
                        />
                        {this.renderAvailableAndMax()}
                        {amountError && (
                            <Text
                                style={{
                                    ...styles.message,
                                    color: themeColor('warning')
                                }}
                            >
                                {amountError}
                            </Text>
                        )}
                    </View>

                    {isOut && this.renderDestinationSection()}
                </ScrollView>

                <View style={styles.button}>
                    <Button
                        title={localeString('views.Splice.review')}
                        onPress={this.onReview}
                        disabled={!canReview}
                    />
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    content: {
        paddingHorizontal: 15
    },
    explainer: {
        marginBottom: 20
    },
    section: {
        marginBottom: 24
    },
    sectionTitle: {
        fontSize: 20,
        fontFamily: 'Roboto-Regular',
        marginBottom: 5
    },
    selectedChannel: {
        position: 'relative'
    },
    channelCard: {
        padding: 6,
        borderRadius: 10,
        marginTop: 5
    },
    unselectButton: {
        position: 'absolute',
        top: 8,
        right: 8,
        padding: 8,
        zIndex: 1
    },
    pasteButton: {
        marginTop: 10
    },
    message: {
        fontFamily: 'Roboto-Regular',
        fontSize: 14,
        marginTop: 5
    },
    amountsRow: {
        flexWrap: 'wrap',
        columnGap: 10
    },
    infoButton: {
        marginLeft: 6,
        marginTop: 5
    },
    button: {
        paddingHorizontal: 20,
        paddingBottom: 10
    }
});
