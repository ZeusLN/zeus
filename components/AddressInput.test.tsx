import React from 'react';
import { render } from '@testing-library/react-native';

const mockTextInput = jest.fn((_props: any) => null);
jest.mock('./TextInput', () => (props: any) => mockTextInput(props));
jest.mock('./LoadingIndicator', () => () => null);
jest.mock('../assets/images/SVG/Scan.svg', () => () => null);
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));

import AddressInput from './AddressInput';

describe('AddressInput', () => {
    it('leaves a typed address as typed', async () => {
        await render(
            <AddressInput
                value=""
                onChangeText={jest.fn()}
                onScan={jest.fn()}
                placeholder="bc1..."
            />
        );

        expect(mockTextInput).toHaveBeenCalledWith(
            expect.objectContaining({
                autoCapitalize: 'none',
                autoCorrect: false
            })
        );
    });
});
