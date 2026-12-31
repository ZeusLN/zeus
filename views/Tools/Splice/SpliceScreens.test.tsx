jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../../utils/LocaleUtils', () => ({
    localeString: (key: string, values?: any) =>
        values ? `${key} ${Object.values(values).join(' ')}` : key
}));
jest.mock('../../../utils/UnitsUtils', () => ({
    numberWithCommas: (sats: number) => sats.toLocaleString('en-US')
}));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => key
}));
jest.mock('../../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        supportsSpliceOutToAddress: jest.fn(() => true),
        supportsSpliceFeeRate: jest.fn(() => false)
    }
}));
jest.mock('../../../utils/AddressUtils', () => ({
    __esModule: true,
    default: {
        // a testnet node: only tb1 addresses decode, and one with "bad" in
        // it stands for an address with a wrong checksum
        isAddressForNodeNetwork: (address: string) =>
            address.startsWith('tb1') && !address.includes('bad'),
        // a P2WSH script, 12 bytes longer than our own wallet's
        getOutputScriptLength: (address: string) =>
            address.startsWith('tb1') && !address.includes('bad') ? 34 : null,
        processBIP21Uri: (value: string) => ({ value })
    }
}));
const mockRawAmount = jest.fn((sats: number): any => ({
    amount: String(sats)
}));
jest.mock('../../../utils/AmountUtils', () => ({
    getRawAmountFromSats: (sats: number) => mockRawAmount(sats)
}));
jest.mock('../../../utils/UrlUtils', () => ({
    goToBlockExplorerTXID: jest.fn()
}));
jest.mock('../../../utils/buttonGroupStyles', () => ({
    getButtonGroupStyles: () => ({})
}));
jest.mock('../../../stores/SettingsStore', () => ({
    DEFAULT_SLIDE_TO_PAY_THRESHOLD: 10_000_000
}));
jest.mock('../../../stores/ChannelsStore', () => ({}));
jest.mock('../../../stores/SpliceStore', () => ({}));
jest.mock('../../../stores/UnitsStore', () => ({}));
jest.mock('../../../stores/NodeInfoStore', () => ({}));
jest.mock('../../../models/Channel', () => ({}));
jest.mock('@react-native-clipboard/clipboard', () => ({
    getString: jest.fn()
}));
jest.mock('@rneui/themed', () => {
    const { Text, View } = require('react-native');
    return {
        // one pressable label per direction
        ButtonGroup: ({ buttons, onPress }: any) => (
            <View>
                {buttons.map((_: any, index: number) => (
                    <Text key={index} onPress={() => onPress(index)}>
                        {`direction:${index}`}
                    </Text>
                ))}
            </View>
        )
    };
});
jest.mock('../../../components/Button', () => {
    const { Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Text onPress={onPress} accessibilityState={{ disabled: !!disabled }}>
            {title}
        </Text>
    );
});
jest.mock('../../../components/AddressInput', () => {
    const { TextInput } = require('react-native');
    return ({ value, onChangeText }: any) => (
        <TextInput testID="address" value={value} onChangeText={onChangeText} />
    );
});
jest.mock('../../../components/OnchainFeeInput', () => {
    const { TextInput } = require('react-native');
    return ({ fee, onChangeFee }: any) => (
        <TextInput testID="fee-rate" value={fee} onChangeText={onChangeFee} />
    );
});
jest.mock('../../../components/AmountInput', () => {
    const { TextInput } = require('react-native');
    return ({
        amount,
        onAmountChange,
        forceUnit,
        hideUnitChangeButton
    }: any) => (
        <TextInput
            testID="amount"
            accessibilityHint={forceUnit}
            accessibilityLabel={
                hideUnitChangeButton ? 'no-unit-toggle' : undefined
            }
            value={amount}
            onChangeText={(text: string) => onAmountChange(text, text)}
        />
    );
});
// picks the channel the test sets
let mockPickedChannel: any = null;
jest.mock('../../../components/HopPicker', () => {
    const { Text } = require('react-native');
    return ({ onValueChange }: any) => (
        <Text onPress={() => onValueChange([mockPickedChannel])}>
            pick-channel
        </Text>
    );
});
jest.mock('../../../components/Channels/ChannelItem', () => ({
    ChannelItem: () => null
}));
jest.mock('../../../components/Amount', () => {
    const { Text } = require('react-native');
    return ({ sats }: any) => <Text>{`${sats} sats`}</Text>;
});
jest.mock('../../../components/Header', () => () => null);
jest.mock('../../../components/KeyValue', () => {
    const { Text, View } = require('react-native');
    return ({ keyValue, value }: any) => (
        <View testID={keyValue}>
            {typeof value === 'string' ? <Text>{value}</Text> : value}
        </View>
    );
});
jest.mock('../../../components/LoadingIndicator', () => () => null);
jest.mock('../../../components/SwipeButton', () => () => null);
jest.mock('../../../components/CopyBox', () => () => null);
jest.mock('../../../components/SuccessAnimation', () => () => null);
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Text', () => {
    const { Text } = require('react-native');
    return Text;
});
jest.mock('../../../components/layout/Row', () => {
    const { View } = require('react-native');
    return { Row: ({ children }: any) => <View>{children}</View> };
});
jest.mock('../../../assets/images/SVG/Close.svg', () => () => null);
jest.mock('../../../assets/images/SVG/ErrorIcon.svg', () => () => null);
jest.mock('../../../assets/images/SVG/Hourglass.svg', () => () => null);
jest.mock('../../../assets/images/SVG/Info.svg', () => 'InfoIcon');
jest.mock('../../../assets/images/SVG/wordmark-black.svg', () => () => null);

import React from 'react';
import { StyleSheet } from 'react-native';
import {
    fireEvent,
    render,
    screen,
    within
} from '@testing-library/react-native';

import BackendUtils from '../../../utils/BackendUtils';
import Splice from './Splice';
import SpliceReview from './SpliceReview';
import Splicing from './Splicing';

const navigation = () =>
    ({
        navigate: jest.fn(),
        goBack: jest.fn(),
        popTo: jest.fn(),
        setParams: jest.fn(),
        addListener: jest.fn(() => jest.fn())
    } as any);

describe('SpliceReview', () => {
    it("doesn't request a second splice on a second press while the first is in flight", async () => {
        const nav = navigation();
        const spliceStore: any = { splicing: false };
        spliceStore.splice = jest.fn(() => {
            spliceStore.splicing = true;
        });
        await render(
            <SpliceReview
                navigation={nav}
                route={
                    {
                        params: {
                            direction: 'in',
                            fundingTxid: 'funding-txid',
                            channelName: 'peer',
                            capacitySats: 1_000_000,
                            amountSats: 50000
                        }
                    } as any
                }
                SettingsStore={{ settings: {} } as any}
                SpliceStore={spliceStore}
            />
        );

        await fireEvent.press(screen.getByText('views.Splice.confirmIn'));
        await fireEvent.press(screen.getByText('views.Splice.confirmIn'));

        expect(spliceStore.splice).toHaveBeenCalledTimes(1);
        expect(nav.navigate).toHaveBeenCalledTimes(1);
        expect(nav.navigate).toHaveBeenCalledWith('Splicing', {
            direction: 'in'
        });
    });
});

describe('SpliceReview fee', () => {
    const review = async (params: any) => {
        const spliceStore: any = { splicing: false, splice: jest.fn() };
        await render(
            <SpliceReview
                navigation={navigation()}
                route={
                    {
                        params: {
                            fundingTxid: 'funding-txid',
                            channelName: 'peer',
                            capacitySats: 1_000_000,
                            amountSats: 50000,
                            ...params
                        }
                    } as any
                }
                SettingsStore={{ settings: {} } as any}
                SpliceStore={spliceStore}
            />
        );
        return spliceStore;
    };
    const row = (key: string, text: string) =>
        within(screen.getByTestId(key)).getByText(text);

    it('shows the rate, fee and exact new capacity of a splice-out', async () => {
        const spliceStore = await review({
            direction: 'out',
            feeRate: '10',
            feeRatePerKw: 2500,
            feeSats: 1803
        });

        expect(row('views.Channel.feeRate', '10 sat/vB')).toBeOnTheScreen();
        expect(row('views.Payment.fee', '1803 sats')).toBeOnTheScreen();
        expect(
            row('views.Splice.newCapacity', '948197 sats')
        ).toBeOnTheScreen();
        expect(
            screen.getByText('views.Splice.feeNoteOutExact')
        ).toBeOnTheScreen();
        expect(screen.getByText('views.Splice.feeRateFixed')).toBeOnTheScreen();

        await fireEvent.press(screen.getByText('views.Splice.confirmOut'));
        expect(spliceStore.splice).toHaveBeenCalledWith({
            direction: 'out',
            fundingTxid: 'funding-txid',
            amountSats: 50000,
            address: undefined,
            feeRatePerKw: 2500
        });
    });

    it('shows only the rate of a splice-in, whose fee depends on the coins', async () => {
        await review({ direction: 'in', feeRate: '10', feeRatePerKw: 2500 });

        expect(row('views.Channel.feeRate', '10 sat/vB')).toBeOnTheScreen();
        expect(screen.queryByTestId('views.Payment.fee')).toBeNull();
        expect(
            row('views.Splice.newCapacity', '1050000 sats')
        ).toBeOnTheScreen();
    });

    it('says the node decides the fee where it picks the rate', async () => {
        await review({ direction: 'out' });

        expect(
            row('views.Payment.fee', 'views.Splice.feeDecidedByNode')
        ).toBeOnTheScreen();
        expect(screen.getByText('views.Splice.feeNoteOut')).toBeOnTheScreen();
        expect(screen.queryByText('views.Splice.feeRateFixed')).toBeNull();
    });
});

describe('Splicing back button', () => {
    const backPress = (spliceStore: any) => {
        const nav = navigation();
        const splicing: any = new (Splicing as any)({
            navigation: nav,
            route: { params: { direction: 'in' } },
            NodeInfoStore: { testnet: true },
            SpliceStore: spliceStore
        });
        return { handled: splicing.handleBackPress(), nav };
    };

    it('stays while the splice is negotiated', () => {
        const { handled, nav } = backPress({});

        expect(handled).toBe(true);
        expect(nav.goBack).not.toHaveBeenCalled();
        expect(nav.popTo).not.toHaveBeenCalled();
    });

    it('goes back to the review after an error', () => {
        const { handled, nav } = backPress({ spliceError: 'refused' });

        expect(handled).toBe(true);
        expect(nav.goBack).toHaveBeenCalledTimes(1);
        expect(nav.popTo).not.toHaveBeenCalled();
    });

    it.each([
        ['broadcast', { spliceSuccess: true, spliceTxid: 'splice-txid' }],
        ['requested', { spliceSuccess: true }]
    ])('returns to the wallet once the splice is %s', (_, spliceStore) => {
        const { handled, nav } = backPress(spliceStore);

        expect(handled).toBe(true);
        expect(nav.popTo).toHaveBeenCalledWith('Wallet');
        expect(nav.goBack).not.toHaveBeenCalled();
    });
});

describe('Splice form', () => {
    const channel = {
        channel_point: 'funding-txid:0',
        capacity: '1000000',
        displayName: 'peer',
        localBalance: '410000',
        sendingCapacity: '400000',
        fee_per_kw: '2500',
        initiator: true,
        isActive: true
    };

    const toggleInfoModal = jest.fn();
    const infoText = async (testID: string) => {
        toggleInfoModal.mockClear();
        await fireEvent.press(screen.getByTestId(testID));
        return toggleInfoModal.mock.calls[0][0].text;
    };

    const renderForm = async (reserveSats = 0, picked: any = channel) => {
        const nav = navigation();
        mockPickedChannel = picked;
        await render(
            <Splice
                navigation={nav}
                route={{ params: {} } as any}
                ChannelsStore={{ getChannels: jest.fn() } as any}
                ModalStore={{ toggleInfoModal } as any}
                SpliceStore={
                    {
                        reset: jest.fn(),
                        loadSpliceInAvailable: jest.fn(),
                        getPendingSplice: () => undefined,
                        spliceInAvailableSats: 50000,
                        spliceInCoins: [75000],
                        spliceInReserveSats: reserveSats,
                        loadingSpliceInAvailable: false,
                        spliceInAvailableError: null
                    } as any
                }
                UnitsStore={{} as any}
            />
        );
        await fireEvent.press(screen.getByText('pick-channel'));
        return nav;
    };
    const reviewDisabled = () =>
        screen.getByText('views.Splice.review').props.accessibilityState
            .disabled;
    const spliceOut = () => fireEvent.press(screen.getByText('direction:1'));
    const spliceIn = () => fireEvent.press(screen.getByText('direction:0'));

    beforeEach(() => {
        (BackendUtils.supportsSpliceOutToAddress as jest.Mock).mockReturnValue(
            true
        );
        (BackendUtils.supportsSpliceFeeRate as jest.Mock).mockReturnValue(
            false
        );
        mockRawAmount.mockClear();
    });

    describe('with a fee rate to pick', () => {
        beforeEach(() =>
            (BackendUtils.supportsSpliceFeeRate as jest.Mock).mockReturnValue(
                true
            )
        );
        // 10 sat/vB
        const setRate = (rate = '10') =>
            fireEvent.changeText(screen.getByTestId('fee-rate'), rate);
        const max = () => screen.queryByText('general.max:');

        it('needs a valid rate before the review', async () => {
            await renderForm();
            await fireEvent.changeText(screen.getByTestId('amount'), '20000');
            expect(reviewDisabled()).toBe(true);
            expect(max()).toBeNull();

            await setRate('0.5');
            expect(reviewDisabled()).toBe(true);

            await setRate();
            expect(reviewDisabled()).toBe(false);
        });

        it('fills in the most a splice-in can move, and sends the rate along', async () => {
            const nav = await renderForm();
            await setRate();
            await fireEvent.press(max()!);

            // 50,000 less 2,173 + 310 of fees and 680 for worthless change
            expect(screen.getByTestId('amount').props.value).toBe('46837');
            await fireEvent.press(screen.getByText('views.Splice.review'));
            expect(nav.navigate).toHaveBeenCalledWith(
                'SpliceReview',
                expect.objectContaining({
                    direction: 'in',
                    amountSats: 46837,
                    feeRate: '10',
                    feeRatePerKw: 2500,
                    feeSats: undefined
                })
            );
        });

        it('fills in the most a splice-out can move', async () => {
            const nav = await renderForm();
            await spliceOut();
            await setRate();
            await fireEvent.press(max()!);
            await fireEvent.press(screen.getByText('views.Splice.review'));

            expect(nav.navigate).toHaveBeenCalledWith(
                'SpliceReview',
                expect.objectContaining({
                    amountSats: 400_000 - 1803,
                    feeSats: 1803
                })
            );
        });

        it("counts the fee of the address's own output", async () => {
            const nav = await renderForm();
            await spliceOut();
            await setRate();
            await fireEvent.press(max()!);
            // the same amount no longer fits
            await fireEvent.changeText(
                screen.getByTestId('address'),
                'tb1qexternal'
            );
            expect(reviewDisabled()).toBe(true);
            expect(
                screen.getByText(
                    'views.Splice.error.insufficientChannelBalanceWithFee'
                )
            ).toBeOnTheScreen();

            await fireEvent.press(max()!);
            await fireEvent.press(screen.getByText('views.Splice.review'));
            expect(nav.navigate).toHaveBeenCalledWith(
                'SpliceReview',
                expect.objectContaining({
                    amountSats: 400_000 - 1923,
                    feeSats: 1923
                })
            );
        });

        // what stays has to cover the new channel's 1% reserve and our
        // commitment fee: at most 1,928 of 6,000 can leave, less than the
        // 2,247 the channel can send
        it('takes Max as the most a splice-out can be when the reserve limits it', async () => {
            await renderForm(0, {
                ...channel,
                capacity: '375275',
                localBalance: '6000',
                sendingCapacity: '2247',
                fee_per_kw: '261'
            });
            await spliceOut();
            await setRate('1');
            expect(screen.getByText('1745 sats')).toBeOnTheScreen();

            await fireEvent.changeText(screen.getByTestId('amount'), '1745');
            expect(reviewDisabled()).toBe(false);

            await fireEvent.changeText(screen.getByTestId('amount'), '1746');
            expect(reviewDisabled()).toBe(true);
            expect(
                screen.getByText(
                    'views.Splice.error.insufficientChannelBalanceWithFee'
                )
            ).toBeOnTheScreen();
        });

        it('refuses any splice-out when less than the dust limit can leave', async () => {
            await renderForm(0, {
                ...channel,
                capacity: '375275',
                localBalance: '4651',
                sendingCapacity: '899',
                fee_per_kw: '261'
            });
            await spliceOut();
            await setRate('1');
            await fireEvent.changeText(screen.getByTestId('amount'), '546');

            expect(max()).toBeNull();
            expect(reviewDisabled()).toBe(true);
        });

        it('says why Max is less than Available, by direction', async () => {
            await renderForm();
            expect(screen.queryByTestId('max-info')).toBeNull();

            await setRate();
            expect(await infoText('max-info')).toEqual([
                'views.Splice.maxInNote'
            ]);

            await spliceOut();
            expect(await infoText('max-info')).toEqual([
                'views.Splice.maxOutNote'
            ]);
        });

        it('gives Available and Max info buttons distinct accessibility labels', async () => {
            await renderForm();
            await setRate();

            expect(
                screen.getByRole('button', {
                    name: 'general.infoAccessibilityLabel views.Splice.available'
                }).props.testID
            ).toBe('available-info');
            expect(
                screen.getByRole('button', {
                    name: 'general.infoAccessibilityLabel general.max'
                }).props.testID
            ).toBe('max-info');

            await spliceOut();

            expect(
                screen.getByRole('button', {
                    name: 'general.infoAccessibilityLabel views.Splice.available'
                }).props.testID
            ).toBe('available-info');
            expect(
                screen.getByRole('button', {
                    name: 'general.infoAccessibilityLabel general.max'
                }).props.testID
            ).toBe('max-info');
        });

        // above Max it works only if the node happens to pick fewer coins
        it('takes Max as the most a splice-in can be', async () => {
            await renderForm();
            await setRate();
            await fireEvent.changeText(screen.getByTestId('amount'), '46837');
            expect(reviewDisabled()).toBe(false);

            await fireEvent.changeText(screen.getByTestId('amount'), '46838');
            expect(reviewDisabled()).toBe(true);
            expect(
                screen.getByText(
                    'views.Splice.error.insufficientOnchainFundsWithFee'
                )
            ).toBeOnTheScreen();
        });

        it('refuses any splice-in when the fee leaves nothing to move', async () => {
            await renderForm();
            await setRate('2000');
            await fireEvent.changeText(screen.getByTestId('amount'), '1000');

            expect(max()).toBeNull();
            expect(reviewDisabled()).toBe(true);
        });

        it('keeps the exact sats of Max when it is shown in fiat', async () => {
            mockRawAmount.mockReturnValueOnce({ amount: '20.68' });
            const nav = await renderForm();
            await setRate();
            await fireEvent.press(max()!);
            await fireEvent.press(screen.getByText('views.Splice.review'));

            expect(screen.getByTestId('amount').props.value).toBe('20.68');
            expect(nav.navigate).toHaveBeenCalledWith(
                'SpliceReview',
                expect.objectContaining({ amountSats: 46837 })
            );
        });

        // the unit toggle would change the units everywhere else while the
        // amount stays in sats
        it('shows Max in sats without a fiat rate, with no unit toggle', async () => {
            mockRawAmount.mockReturnValueOnce({
                amount: '46837',
                forceUnit: 'sats',
                error: 'no rate'
            });
            await renderForm();
            await setRate();
            expect(
                screen.getByTestId('amount').props.accessibilityLabel
            ).toBeUndefined();
            await fireEvent.press(max()!);

            expect(screen.getByTestId('amount').props.accessibilityHint).toBe(
                'sats'
            );
            expect(screen.getByTestId('amount').props.accessibilityLabel).toBe(
                'no-unit-toggle'
            );
        });
    });

    it('says what Available counts, with the reserve per channel', async () => {
        await renderForm(50000);
        expect(screen.queryByText(/ⓘ/)).toBeNull();
        expect(
            screen.container.queryAll((n: any) => n.type === 'InfoIcon')
        ).not.toHaveLength(0);
        const availableInfoStyle = StyleSheet.flatten(
            screen.getByTestId('available-info').props.style
        );
        expect(availableInfoStyle.marginTop).toBeUndefined();
        expect(await infoText('available-info')).toEqual([
            'views.Splice.availableInNote',
            'views.Splice.reserveNote 25,000 50,000'
        ]);

        await spliceOut();
        expect(await infoText('available-info')).toEqual([
            'views.Splice.availableOutNote'
        ]);
    });

    it('has no reserve to mention without one', async () => {
        await renderForm(0);

        expect(await infoText('available-info')).toEqual([
            'views.Splice.availableInNote'
        ]);
    });

    it('has no fee rate or Max where the node picks the rate', async () => {
        await renderForm();

        expect(screen.queryByTestId('fee-rate')).toBeNull();
        expect(screen.queryByText('general.max:')).toBeNull();
    });

    it('lets a splice-in within Available be reviewed', async () => {
        await renderForm();
        await fireEvent.changeText(screen.getByTestId('amount'), '50000');

        expect(reviewDisabled()).toBe(false);
    });

    it('keeps Review disabled for an amount above Available', async () => {
        await renderForm();
        await fireEvent.changeText(screen.getByTestId('amount'), '50001');

        expect(reviewDisabled()).toBe(true);
    });

    it('keeps Review disabled for an address on another network', async () => {
        await renderForm();
        await spliceOut();
        await fireEvent.changeText(screen.getByTestId('amount'), '30000');
        expect(reviewDisabled()).toBe(false);

        await fireEvent.changeText(
            screen.getByTestId('address'),
            'bc1qmainnet'
        );

        expect(reviewDisabled()).toBe(true);
        expect(
            screen.getByText('views.Splice.error.invalidAddress')
        ).toBeOnTheScreen();
    });

    // such as tb1q typed and the whole address pasted after it: it looks
    // like an address but has no fee, so it would reach the node unpriced
    it('keeps Review disabled for an address with a wrong checksum', async () => {
        await renderForm();
        await spliceOut();
        await fireEvent.changeText(screen.getByTestId('amount'), '30000');
        await fireEvent.changeText(
            screen.getByTestId('address'),
            'tb1qtb1qbadchecksum'
        );

        expect(reviewDisabled()).toBe(true);
        expect(
            screen.getByText('views.Splice.error.invalidAddress')
        ).toBeOnTheScreen();
    });

    it('leaves an address typed for a splice-out out of a splice-in', async () => {
        const nav = await renderForm();
        await spliceOut();
        await fireEvent.changeText(
            screen.getByTestId('address'),
            'tb1qexternal'
        );
        await spliceIn();
        await fireEvent.changeText(screen.getByTestId('amount'), '20000');

        await fireEvent.press(screen.getByText('views.Splice.review'));

        expect(nav.navigate).toHaveBeenCalledWith('SpliceReview', {
            direction: 'in',
            fundingTxid: 'funding-txid',
            channelName: 'peer',
            capacitySats: 1_000_000,
            amountSats: 20000,
            address: undefined
        });
    });

    it('asks for a splice-out address on a backend that can pay one', async () => {
        await renderForm();
        await spliceOut();

        expect(screen.getByTestId('address')).toBeOnTheScreen();
        expect(
            screen.queryByText('views.Splice.destinationNodeWalletOnly')
        ).toBeNull();
    });

    it("says a splice-out pays the node's wallet on a backend that can't pay an address", async () => {
        (BackendUtils.supportsSpliceOutToAddress as jest.Mock).mockReturnValue(
            false
        );
        await renderForm();
        await spliceOut();

        expect(screen.queryByTestId('address')).toBeNull();
        expect(
            screen.getByText('views.Splice.destinationNodeWalletOnly')
        ).toBeOnTheScreen();
    });
});
