jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../utils/LegacyExportUtils', () => ({
    listLegacyExportFiles: jest.fn(),
    isLegacyExportPromptPending: jest.fn(),
    markLegacyExportCleanupDone: jest.fn(),
    shareLegacyExportPaths: jest.fn(),
    deleteLegacyExportPaths: jest.fn(),
    totalLegacyExportFiles: (files: {
        config: string[];
        csv: string[];
        otherCsv: string[];
    }) => files.config.length + files.csv.length + files.otherCsv.length
}));
jest.mock('@rneui/themed', () => {
    const { Text, TouchableOpacity } = require('react-native');
    return {
        CheckBox: ({ title, checked, disabled, onPress }: any) => (
            <TouchableOpacity
                accessibilityRole="checkbox"
                accessibilityState={{ checked, disabled }}
                disabled={disabled}
                onPress={onPress}
            >
                <Text>{title}</Text>
            </TouchableOpacity>
        )
    };
});
jest.mock('../../components/Header', () => {
    const { Text } = require('react-native');
    return ({ centerComponent }: any) => <Text>{centerComponent.text}</Text>;
});
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Button', () => {
    const { Text, TouchableOpacity } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <TouchableOpacity disabled={disabled} onPress={onPress}>
            <Text>{title}</Text>
        </TouchableOpacity>
    );
});
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Text', () => {
    const { Text } = require('react-native');
    return ({ children }: any) => <Text>{children}</Text>;
});

import * as React from 'react';
import { Alert, AlertButton } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import LegacyExports from './LegacyExports';
import {
    deleteLegacyExportPaths,
    isLegacyExportPromptPending,
    listLegacyExportFiles,
    markLegacyExportCleanupDone,
    shareLegacyExportPaths
} from '../../utils/LegacyExportUtils';

const KEY = 'views.Tools.legacyExports';

const MIXED_SCAN = {
    config: ['/docs/20260101-120000.zeus-wallet-config-backup'],
    csv: ['/docs/zeus_20250212_140719_ln_invoices.csv'],
    otherCsv: ['/docs/tax2025_ln_payments.csv', '/docs/tax2025.csv']
};

const OTHER_ONLY_SCAN = {
    config: [],
    csv: [],
    otherCsv: ['/docs/tax2025_ln_payments.csv']
};

const EMPTY_SCAN = { config: [], csv: [], otherCsv: [] };

const renderScreen = async ({
    scan = MIXED_SCAN,
    promptPending = true,
    loginRequired = () => false
}: {
    scan?: any;
    promptPending?: boolean;
    loginRequired?: () => boolean;
} = {}) => {
    (listLegacyExportFiles as jest.Mock).mockResolvedValue(scan);
    (isLegacyExportPromptPending as jest.Mock).mockResolvedValue(promptPending);
    await render(
        <LegacyExports
            navigation={{} as any}
            SettingsStore={{ loginRequired } as any}
        />
    );
};

afterEach(() => {
    jest.restoreAllMocks();
});

describe('LegacyExports', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (markLegacyExportCleanupDone as jest.Mock).mockResolvedValue(undefined);
        (shareLegacyExportPaths as jest.Mock).mockResolvedValue({
            shared: true,
            failed: false
        });
        (deleteLegacyExportPaths as jest.Mock).mockResolvedValue({
            deleted: [],
            remaining: []
        });
    });

    it('lists ZEUS exports and other CSVs with nothing selected until the user chooses', async () => {
        await renderScreen();

        expect(
            await screen.findByText(`${KEY}.zeusExportsHeading`)
        ).toBeOnTheScreen();
        expect(screen.getByText(`${KEY}.otherCsvsHeading`)).toBeOnTheScreen();
        expect(
            screen.getByText('20260101-120000.zeus-wallet-config-backup')
        ).toBeOnTheScreen();
        expect(screen.getByText('tax2025_ln_payments.csv')).toBeOnTheScreen();
        expect(screen.getByText('tax2025.csv')).toBeOnTheScreen();

        // nothing happens until at least one file is selected
        await fireEvent.press(screen.getByText(`${KEY}.shareSelected`));
        await fireEvent.press(screen.getByText(`${KEY}.deleteSelected`));
        expect(shareLegacyExportPaths).not.toHaveBeenCalled();
        expect(deleteLegacyExportPaths).not.toHaveBeenCalled();
    });

    it('shares only selected files without deleting originals', async () => {
        await renderScreen({ scan: OTHER_ONLY_SCAN });

        await fireEvent.press(
            await screen.findByText('tax2025_ln_payments.csv')
        );
        await fireEvent.press(screen.getByText(`${KEY}.shareSelected`));

        expect(shareLegacyExportPaths).toHaveBeenCalledWith([
            '/docs/tax2025_ln_payments.csv'
        ]);
        expect(deleteLegacyExportPaths).not.toHaveBeenCalled();
        expect(
            await screen.findByText(`${KEY}.sharedNoticeSingular`)
        ).toBeOnTheScreen();
    });

    it('alerts when sharing selected files fails', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation();
        (shareLegacyExportPaths as jest.Mock).mockResolvedValue({
            shared: false,
            failed: true
        });
        await renderScreen({ scan: OTHER_ONLY_SCAN });

        await fireEvent.press(
            await screen.findByText('tax2025_ln_payments.csv')
        );
        await fireEvent.press(screen.getByText(`${KEY}.shareSelected`));

        expect(alert).toHaveBeenCalledWith(
            'general.error',
            'views.Wallet.legacyExports.shareFailed'
        );
    });

    it('confirms before deleting selected files and marks cleanup done when all files are removed', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation();
        (deleteLegacyExportPaths as jest.Mock).mockResolvedValue({
            deleted: ['/docs/tax2025_ln_payments.csv'],
            remaining: []
        });
        await renderScreen({ scan: OTHER_ONLY_SCAN, promptPending: true });

        await fireEvent.press(
            await screen.findByText('tax2025_ln_payments.csv')
        );
        await fireEvent.press(screen.getByText(`${KEY}.deleteSelected`));

        expect(deleteLegacyExportPaths).not.toHaveBeenCalled();
        const buttons = alert.mock.calls[0][2] as AlertButton[];
        const confirm = buttons.find((b) => b.style === 'destructive')!
            .onPress as () => Promise<void>;

        (listLegacyExportFiles as jest.Mock).mockResolvedValue(EMPTY_SCAN);
        await act(async () => {
            await confirm();
        });

        expect(deleteLegacyExportPaths).toHaveBeenCalledWith([
            '/docs/tax2025_ln_payments.csv'
        ]);
        expect(markLegacyExportCleanupDone).toHaveBeenCalledTimes(1);
        expect(
            screen.getByText(`${KEY}.deletedNoticeSingular`)
        ).toBeOnTheScreen();
        expect(screen.getByText(`${KEY}.nothingFound`)).toBeOnTheScreen();
    });

    it('alerts and keeps remaining files when deletion fails', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation();
        (deleteLegacyExportPaths as jest.Mock).mockResolvedValue({
            deleted: [],
            remaining: ['/docs/tax2025_ln_payments.csv']
        });
        await renderScreen({ scan: OTHER_ONLY_SCAN, promptPending: true });

        await fireEvent.press(
            await screen.findByText('tax2025_ln_payments.csv')
        );
        await fireEvent.press(screen.getByText(`${KEY}.deleteSelected`));

        const buttons = alert.mock.calls[0][2] as AlertButton[];
        const confirm = buttons.find((b) => b.style === 'destructive')!
            .onPress as () => Promise<void>;
        await act(async () => {
            await confirm();
        });

        expect(alert).toHaveBeenLastCalledWith(
            'general.error',
            'views.Wallet.legacyExports.deleteFailed'
        );
        expect(markLegacyExportCleanupDone).not.toHaveBeenCalled();
        expect(screen.getByText('tax2025_ln_payments.csv')).toBeOnTheScreen();
    });

    it("offers Don't ask again only when only other CSVs remain and reminder is pending", async () => {
        await renderScreen({ scan: MIXED_SCAN, promptPending: true });
        await screen.findByText(`${KEY}.zeusExportsHeading`);
        expect(
            screen.queryByText('views.Wallet.legacyExports.dontAskAgain')
        ).toBeNull();
    });

    it('dismisses the startup reminder when only other CSVs remain', async () => {
        await renderScreen({ scan: OTHER_ONLY_SCAN, promptPending: true });

        await fireEvent.press(
            await screen.findByText('views.Wallet.legacyExports.dontAskAgain')
        );

        expect(markLegacyExportCleanupDone).toHaveBeenCalledTimes(1);
        expect(
            await screen.findByText(`${KEY}.reminderDismissed`)
        ).toBeOnTheScreen();
    });

    it('blocks Share and Delete if the app locks', async () => {
        let locked = false;
        const alert = jest.spyOn(Alert, 'alert').mockImplementation();
        await renderScreen({
            scan: OTHER_ONLY_SCAN,
            loginRequired: () => locked
        });

        await fireEvent.press(
            await screen.findByText('tax2025_ln_payments.csv')
        );
        locked = true;
        await fireEvent.press(screen.getByText(`${KEY}.shareSelected`));
        await fireEvent.press(screen.getByText(`${KEY}.deleteSelected`));

        expect(shareLegacyExportPaths).not.toHaveBeenCalled();
        expect(alert).not.toHaveBeenCalled();
    });
});
