jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@react-native-vector-icons/feather', () => 'Feather');
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');
jest.mock('@rneui/themed', () => ({
    CheckBox: 'CheckBox'
}));
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/Modal', () => require('react-native').Modal);
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/TextInput', () => 'TextInput');
jest.mock('../../components/Text', () => {
    const { Text } = require('react-native');
    return Text;
});
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../assets/images/SVG/Info.svg', () => 'InfoIcon');
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../../utils/DateTimeUtils', () => ({
    __esModule: true,
    default: {
        formatDate: jest.fn(() => '2026-01-01')
    }
}));
jest.mock('../../utils/ActivityPagingUtils', () => ({
    ActivityExportLimitError: class ActivityExportLimitError extends Error {}
}));
jest.mock('../../utils/ActivityCsvUtils', () => ({
    getFormattedDateTime: jest.fn(() => '20260101'),
    convertActivityToCsv: jest.fn(() => ''),
    saveCsvFile: jest.fn(),
    CSV_KEYS: {
        INVOICE: 'invoice',
        PAYMENT: 'payment',
        TRANSACTION: 'transaction'
    }
}));

jest.mock('../../models/Invoice', () => class Invoice {});
jest.mock('../../models/Payment', () => class Payment {});
jest.mock('../../models/Transaction', () => class Transaction {});
jest.mock('../../models/CashuInvoice', () => class CashuInvoice {});
jest.mock('../../models/CashuPayment', () => class CashuPayment {});

import * as React from 'react';
import { render, screen } from '@testing-library/react-native';

import ActivityExport from './ActivityExport';

describe('ActivityExport', () => {
    it('renders an accessible Info SVG button instead of Unicode U+24D8 in the header', async () => {
        const ActivityStore = {
            getActivityAndFilter: jest.fn().mockResolvedValue(undefined),
            filteredActivity: []
        } as any;
        const SettingsStore = {
            settings: { locale: 'en' }
        } as any;

        await render(
            <ActivityExport
                navigation={{ navigate: jest.fn() }}
                ActivityStore={ActivityStore}
                SettingsStore={SettingsStore}
            />
        );

        const header = screen.container.queryAll(
            (n: any) => n.type === 'Header'
        )[0];
        await render(header.props.rightComponent);

        expect(screen.queryByText(/ⓘ/)).toBeNull();
        expect(
            screen.getByRole('button', { name: 'general.info' })
        ).toBeTruthy();

        const infoIcons = screen.container.queryAll(
            (n: any) => n.type === 'InfoIcon'
        );
        expect(infoIcons).toHaveLength(1);
        expect(infoIcons[0].props).toMatchObject({
            width: 24,
            height: 24,
            color: 'theme:text'
        });
    });
});
