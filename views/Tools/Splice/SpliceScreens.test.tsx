jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => key
}));
jest.mock('../../../utils/BackendUtils', () => ({
    __esModule: true,
    default: { supportsSpliceOutToAddress: jest.fn(() => true) }
}));
jest.mock('../../../utils/AddressUtils', () => ({
    __esModule: true,
    default: {
        // a testnet node: only tb1 addresses are valid
        isValidBitcoinAddressForNode: (address: string) =>
            address.startsWith('tb1'),
        processBIP21Uri: (value: string) => ({ value })
    }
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
jest.mock('../../../components/AmountInput', () => {
    const { TextInput } = require('react-native');
    return ({ amount, onAmountChange }: any) => (
        <TextInput
            testID="amount"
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
jest.mock('../../../components/Amount', () => () => null);
jest.mock('../../../components/Header', () => () => null);
jest.mock('../../../components/KeyValue', () => () => null);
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
jest.mock('../../../assets/images/SVG/wordmark-black.svg', () => () => null);

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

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
        sendingCapacity: '400000',
        isActive: true
    };

    const renderForm = async () => {
        const nav = navigation();
        mockPickedChannel = channel;
        await render(
            <Splice
                navigation={nav}
                route={{ params: {} } as any}
                ChannelsStore={{ getChannels: jest.fn() } as any}
                SpliceStore={
                    {
                        reset: jest.fn(),
                        loadSpliceInAvailable: jest.fn(),
                        getPendingSplice: () => undefined,
                        spliceInAvailableSats: 50000,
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
