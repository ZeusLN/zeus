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
    it('renders 3 protection tiers with Double protection recommended and Classical marked Discouraged', async () => {
        const onChange = jest.fn();
        await render(
            <ChannelProtectionSelector
                value="hashstone_preferred"
                onChange={onChange}
            />
        );

        expect(CHANNEL_PROTECTION_OPTIONS).toHaveLength(3);
        expect(
            screen.getByTestId('channel-protection-option-hashstone_preferred')
        ).toBeTruthy();
        expect(
            screen.getByTestId('channel-protection-option-pq_p521_tree')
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
            screen.getByTestId('channel-protection-option-pq_p521_tree')
        );
        expect(onChange).toHaveBeenCalledWith('pq_p521_tree');
    });

    it('resolves option metadata with fallback to default tier', () => {
        expect(getChannelProtectionOptionMeta('pq_p521_tree').value).toBe(
            'pq_p521_tree'
        );
        expect(getChannelProtectionOptionMeta('unknown').value).toBe(
            'hashstone_preferred'
        );
    });
});
