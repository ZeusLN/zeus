jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../components/Header', () => 'Header');
jest.mock('../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: { message: string }) => (
            <Text>{message}</Text>
        )
    };
});
jest.mock('../assets/images/SVG/Add.svg', () => 'Add');

import * as React from 'react';
import { render } from '@testing-library/react-native';

import PayCodes from './PayCodes';

const makeNavigation = () => ({
    addListener: jest.fn(() => jest.fn()),
    navigate: jest.fn()
});

describe('PayCodes', () => {
    it('hides the empty state when listing fails with an error', async () => {
        const screen = await render(
            <PayCodes
                {...({
                    navigation: makeNavigation(),
                    OffersStore: {
                        offers: [],
                        loading: false,
                        error_msg: 'BOLT 12 offers are disabled',
                        listOffers: jest.fn()
                    }
                } as any)}
            />
        );

        expect(screen.getByText('BOLT 12 offers are disabled')).toBeTruthy();
        expect(screen.queryByText('views.PayCodes.noPayCodes')).toBeNull();
    });

    it('shows the empty state when there are no offers and no error', async () => {
        const screen = await render(
            <PayCodes
                {...({
                    navigation: makeNavigation(),
                    OffersStore: {
                        offers: [],
                        loading: false,
                        error_msg: '',
                        listOffers: jest.fn()
                    }
                } as any)}
            />
        );

        expect(screen.getByText('views.PayCodes.noPayCodes')).toBeTruthy();
    });
});
