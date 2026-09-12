import React from 'react';
import { render, screen } from '@testing-library/react-native';

jest.mock('@rneui/themed', () => {
    const { View, Text } = require('react-native');
    const ListItem: any = ({ children }: any) => <View>{children}</View>;
    ListItem.Content = ({ children }: any) => <View>{children}</View>;
    ListItem.Title = ({ children }: any) => <Text>{children}</Text>;
    ListItem.Subtitle = ({ children }: any) => <Text>{children}</Text>;
    return { ListItem };
});
// mobx-react's main entry needs react-dom; the stores arrive as props here
jest.mock('mobx-react', () => ({
    observer: (component: any) => component
}));
jest.mock('../../components/Amount', () => () => null);
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: jest.fn((key: string) => key)
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));
jest.mock('../../utils/PrivacyUtils', () => ({
    sensitiveValue: ({ input }: any) => input
}));
// the list item only uses the models for instanceof checks
jest.mock('../../models/Invoice', () => class {});
jest.mock('../../models/CashuInvoice', () => class {});
jest.mock('../../models/CashuPayment', () => class {});
jest.mock('../../models/CashuToken', () => class {});
jest.mock('../../models/Splice', () => class {});
jest.mock('../../models/Transaction', () => class {});
jest.mock('../../models/Swap', () => ({
    SwapType: { Submarine: 'Submarine', Reverse: 'Reverse' }
}));
jest.mock('../../stores/SwapStore', () => ({}));
jest.mock('../../assets/images/SVG/Nostrich.svg', () => 'NostrichIcon');
// covered by ActivityIcon.test.ts
jest.mock('./ActivityIcon', () => () => null);

import ActivityListItem from './ActivityListItem';
import Invoice from '../../models/Invoice';

const nostrichIcons = () =>
    screen.container.queryAll((n) => n.type === 'NostrichIcon');

const renderOrder = (model: string, state: any) =>
    render(
        <ActivityListItem
            item={{
                model,
                id: 'order-1',
                state,
                getAmount: 0,
                getDisplayTimeShort: 'Nov 17'
            }}
            onItemPress={jest.fn()}
            swapStore={{} as any}
            imageCache={new Map()}
        />
    );

describe('ActivityListItem LSP orders', () => {
    describe.each(['LSPS1Order', 'LSPS7Order'])('%s', (model) => {
        it('shows the order state', async () => {
            await renderOrder(model, 'COMPLETED');

            expect(
                screen.getByText('general.state: Completed')
            ).toBeOnTheScreen();
        });

        it('renders an order with no state', async () => {
            await renderOrder(model, undefined);

            expect(screen.getByText('general.state:')).toBeOnTheScreen();
        });

        it('renders an order whose state is an object', async () => {
            await renderOrder(model, { state: 'COMPLETED' });

            expect(
                screen.getByText('general.state: [object object]')
            ).toBeOnTheScreen();
        });
    });
});

describe('ActivityListItem invoices', () => {
    const renderInvoice = (fields: object) =>
        render(
            <ActivityListItem
                item={Object.assign(new (Invoice as any)(), {
                    getAmount: 22,
                    getDisplayTimeShort: 'Dec 5',
                    getKeysendMessageOrMemo: 'Great post',
                    ...fields
                })}
                onItemPress={jest.fn()}
                swapStore={{} as any}
                imageCache={new Map()}
            />
        );

    it('shows a received zap as a zap, with the Nostrich icon', async () => {
        await renderInvoice({ isPaid: true, isZap: true });

        expect(screen.getByText('general.zap: Great post')).toBeOnTheScreen();
        expect(nostrichIcons()).toHaveLength(1);
    });

    it('shows other received payments as Lightning', async () => {
        await renderInvoice({ isPaid: true, isZap: false });

        expect(
            screen.getByText('general.lightning: Great post')
        ).toBeOnTheScreen();
        expect(nostrichIcons()).toHaveLength(0);
    });

    it('shows an unpaid zap invoice as a zap, with the Nostrich icon', async () => {
        await renderInvoice({ isPaid: false, isExpired: true, isZap: true });

        expect(screen.getByText('general.zap: Great post')).toBeOnTheScreen();
        expect(nostrichIcons()).toHaveLength(1);
    });
});
