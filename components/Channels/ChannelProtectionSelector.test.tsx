jest.mock('@rneui/themed', () => ({ Icon: 'Icon' }));
jest.mock('../../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: { GET: 'get' }
}));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../Text', () => {
    const React = require('react');
    const { Text } = require('react-native');
    return (props: any) => React.createElement(Text, props, props.children);
});

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import ChannelProtectionSelector, {
    CHANNEL_PROTECTION_OPTIONS,
    getChannelProtectionOptionMeta
} from './ChannelProtectionSelector';

describe('ChannelProtectionSelector', () => {
    it('renders 4 protection tiers with Double protection recommended and Classical marked Discouraged', async () => {
        const onChange = jest.fn();
        await render(
            <ChannelProtectionSelector
                value="hashstone_preferred"
                onChange={onChange}
            />
        );

        expect(CHANNEL_PROTECTION_OPTIONS).toHaveLength(4);
        expect(
            screen.getByTestId('channel-protection-option-hashstone_preferred')
        ).toBeTruthy();
        expect(
            screen.getByTestId('channel-protection-option-pq_hashcover_tree')
        ).toBeTruthy();
        expect(
            screen.getByTestId('channel-protection-option-pq_triple_bagged')
        ).toBeTruthy();
        expect(
            screen.getByTestId('channel-protection-option-classical')
        ).toBeTruthy();
        expect(
            screen.getByText('views.Channels.protection.recommended')
        ).toBeTruthy();
        expect(
            screen.getByText('views.Settings.PostQuantum.discouragedBadge')
        ).toBeTruthy();
        expect(screen.queryByTestId('public-lowest-fee-warning')).toBeNull();
    });

    it('invokes onChange when selecting another protection tier', async () => {
        const onChange = jest.fn();
        await render(
            <ChannelProtectionSelector
                value="hashstone_preferred"
                onChange={onChange}
            />
        );

        await fireEvent.press(
            screen.getByTestId('channel-protection-option-pq_triple_bagged')
        );
        expect(onChange).toHaveBeenCalledWith('pq_triple_bagged');
    });

    it('shows public pubkey exposure warning only when public and Lowest fee are active', async () => {
        const { rerender } = await render(
            <ChannelProtectionSelector
                value="pq_hashcover_tree"
                isPublic={false}
                onChange={jest.fn()}
            />
        );
        expect(screen.queryByTestId('public-lowest-fee-warning')).toBeNull();

        await rerender(
            <ChannelProtectionSelector
                value="pq_hashcover_tree"
                isPublic={true}
                onChange={jest.fn()}
            />
        );
        expect(screen.getByTestId('public-lowest-fee-warning')).toBeTruthy();
    });

    it('resolves option metadata with fallback to default tier', () => {
        expect(getChannelProtectionOptionMeta('pq_hashcover_tree').value).toBe(
            'pq_hashcover_tree'
        );
        expect(getChannelProtectionOptionMeta('unknown').value).toBe(
            'hashstone_preferred'
        );
    });
});
