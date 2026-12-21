import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';

jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string, params?: Record<string, any>) =>
        params ? `${key}:${JSON.stringify(params)}` : key
}));

jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#ffffff'
}));

jest.mock('../Amount', () => {
    const { Text } = require('react-native');
    return ({ sats }: { sats: number | string }) => (
        <Text>{`${sats} sats`}</Text>
    );
});

jest.mock('../Button', () => {
    const { TouchableOpacity, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <TouchableOpacity disabled={disabled} onPress={onPress}>
            <Text>{title}</Text>
        </TouchableOpacity>
    );
});

jest.mock('../Text', () => {
    const { Text } = require('react-native');
    return (props: any) => <Text {...props} />;
});

jest.mock('@rneui/themed', () => {
    const { View } = require('react-native');
    return {
        Icon: (props: any) => <View testID={`icon-${props.name}`} />
    };
});

import P2mrUpgradeModal from './P2mrUpgradeModal';

describe('P2mrUpgradeModal', () => {
    it('renders nothing when closed', async () => {
        const { queryByTestId } = await render(
            <P2mrUpgradeModal
                isOpen={false}
                summary={{
                    totalCount: 1,
                    classicalCount: 1,
                    p2mrCount: 0,
                    classicalAmountSats: 50000,
                    classicalOutpoints: ['tx1:0'],
                    hasClassicalUtxos: true
                }}
                onUpgradeCoins={jest.fn()}
                onDismiss={jest.fn()}
            />
        );
        expect(queryByTestId('p2mr-upgrade-modal')).toBeNull();
    });

    it('shows Upgrade coins, Review in Coins, and Not now when classical UTXOs exist', async () => {
        const onUpgradeCoins = jest.fn();
        const onReviewCoins = jest.fn();
        const onDismiss = jest.fn();

        const { getByTestId, getByText } = await render(
            <P2mrUpgradeModal
                isOpen={true}
                summary={{
                    totalCount: 3,
                    classicalCount: 2,
                    p2mrCount: 1,
                    classicalAmountSats: 125000,
                    classicalOutpoints: ['tx1:0', 'tx2:1'],
                    hasClassicalUtxos: true
                }}
                configuredAddressType="5"
                onUpgradeCoins={onUpgradeCoins}
                onReviewCoins={onReviewCoins}
                onDismiss={onDismiss}
            />
        );

        expect(getByText('125000 sats')).toBeTruthy();
        await fireEvent.press(getByText('views.UTXOs.p2mr.upgradeCoinsCta'));
        expect(onUpgradeCoins).toHaveBeenCalledTimes(1);

        await fireEvent.press(getByText('views.UTXOs.p2mr.reviewCoinsCta'));
        expect(onReviewCoins).toHaveBeenCalledTimes(1);

        await fireEvent.press(getByTestId('p2mr-upgrade-dismiss'));
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('shows Switch to Double protection CTA when no classical coins exist but address type is SegWit', async () => {
        const onSwitchAddressType = jest.fn();

        const { getByText } = await render(
            <P2mrUpgradeModal
                isOpen={true}
                summary={{
                    totalCount: 0,
                    classicalCount: 0,
                    p2mrCount: 0,
                    classicalAmountSats: 0,
                    classicalOutpoints: [],
                    hasClassicalUtxos: false
                }}
                configuredAddressType="0"
                onUpgradeCoins={jest.fn()}
                onSwitchAddressType={onSwitchAddressType}
                onDismiss={jest.fn()}
            />
        );

        await fireEvent.press(getByText('views.UTXOs.p2mr.switchAddressCta'));
        expect(onSwitchAddressType).toHaveBeenCalledTimes(1);
    });

    it('shows Got it button when wallet is already upgraded', async () => {
        const onDismiss = jest.fn();

        const { getByText } = await render(
            <P2mrUpgradeModal
                isOpen={true}
                summary={{
                    totalCount: 2,
                    classicalCount: 0,
                    p2mrCount: 2,
                    classicalAmountSats: 0,
                    classicalOutpoints: [],
                    hasClassicalUtxos: false
                }}
                configuredAddressType="5"
                onUpgradeCoins={jest.fn()}
                onDismiss={onDismiss}
            />
        );

        await fireEvent.press(getByText('views.UTXOs.p2mr.gotItCta'));
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });
});
