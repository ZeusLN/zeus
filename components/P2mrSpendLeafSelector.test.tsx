jest.mock('@rneui/themed', () => ({ Icon: 'Icon' }));
jest.mock('../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: { GET: 'get' }
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string, params?: Record<string, any>) =>
        params ? `${key}:${JSON.stringify(params)}` : key
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('./Text', () => {
    const React = require('react');
    const { Text } = require('react-native');
    return (props: any) => React.createElement(Text, props, props.children);
});

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import P2mrSpendLeafSelector, {
    isMultiLeafSpendPath,
    normalizeMultiLeafSpendPath
} from './P2mrSpendLeafSelector';

describe('P2mrSpendLeafSelector', () => {
    it('classifies and normalizes multi-leaf spend paths accurately', () => {
        expect(isMultiLeafSpendPath('ecc')).toBe(true);
        expect(isMultiLeafSpendPath('p521')).toBe(true);
        expect(isMultiLeafSpendPath('shrincs')).toBe(true);
        expect(isMultiLeafSpendPath('hybrid')).toBe(false);
        expect(isMultiLeafSpendPath('triple_bagged')).toBe(false);
        expect(isMultiLeafSpendPath(null)).toBe(false);

        expect(normalizeMultiLeafSpendPath('ecc')).toBe('ecc');
        expect(normalizeMultiLeafSpendPath('p521')).toBe('p521');
        expect(normalizeMultiLeafSpendPath('shrincs')).toBe('shrincs');
        expect(normalizeMultiLeafSpendPath('hybrid')).toBe('ecc');
    });

    it('renders Cheapest, P-521 fallback, and Quantum-safe (SHRINCS) options with stateful count and single-leaf note', async () => {
        const onChange = jest.fn();
        await render(
            <P2mrSpendLeafSelector
                value="ecc"
                shrincsKeyState={{
                    state: 'stateful',
                    nextCounter: 0,
                    remaining: 256
                }}
                onChange={onChange}
            />
        );

        expect(screen.getByTestId('p2mr-spend-leaf-ecc')).toBeTruthy();
        expect(screen.getByTestId('p2mr-spend-leaf-p521')).toBeTruthy();
        expect(screen.getByTestId('p2mr-spend-leaf-shrincs')).toBeTruthy();
        expect(
            screen.getByText(
                'views.Send.p2mrSpendLeaf.shrincsRemaining:{"count":256}'
            )
        ).toBeTruthy();
        expect(
            screen.getByText('views.Send.p2mrSpendLeaf.singleLeafNote')
        ).toBeTruthy();

        await fireEvent.press(screen.getByTestId('p2mr-spend-leaf-p521'));
        expect(onChange).toHaveBeenCalledWith('p521');

        await fireEvent.press(screen.getByTestId('p2mr-spend-leaf-shrincs'));
        expect(onChange).toHaveBeenCalledWith('shrincs');
    });

    it('selects p521 spend path and surfaces stateless fallback', async () => {
        const onChange = jest.fn();
        await render(
            <P2mrSpendLeafSelector
                value="p521"
                shrincsKeyState={{ state: 'stateless' }}
                onChange={onChange}
            />
        );

        expect(
            screen.getByTestId('p2mr-spend-leaf-p521').props.accessibilityState
        ).toEqual({ selected: true, disabled: false });
        expect(
            screen.getByText('views.Send.p2mrSpendLeaf.shrincsStateless')
        ).toBeTruthy();

        await fireEvent.press(screen.getByTestId('p2mr-spend-leaf-ecc'));
        expect(onChange).toHaveBeenCalledWith('ecc');
    });
});
