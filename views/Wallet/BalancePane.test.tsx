jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('react-native-restart', () => ({ Restart: jest.fn() }));
jest.mock('../../storage', () => ({
    __esModule: true,
    default: { getItem: jest.fn() }
}));
jest.mock('../../utils/MigrationUtils', () => ({
    IS_BACKED_UP_KEY: 'backup-complete-v2'
}));
jest.mock('../../utils/ChannelMigrationUtils', () => ({
    unlockWalletFromMigration: jest.fn(async () => {})
}));
jest.mock('../../utils/NavigationUtils', () => ({
    reAuthNavigation: jest.fn()
}));
jest.mock('../../utils/UrlUtils', () => ({}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../components/WalletHeader', () => 'WalletHeader');
jest.mock('../../components/Amount', () => 'Amount');
jest.mock('../../components/Conversion', () => 'Conversion');
// the app's Modal reads the login state from SettingsStore, which the
// Stores mock does not have
jest.mock('../../components/Modal', () => require('react-native').Modal);
jest.mock('../../components/LurkerToggle', () => ({
    __esModule: true,
    default: 'LurkerToggle',
    LURKER_TOGGLE_SIZE: 24
}));
jest.mock('../../components/SyncingStatus', () => 'SyncingStatus');
jest.mock('../../components/RecoveryStatus', () => 'RecoveryStatus');
jest.mock('../../components/RescanStatus', () => 'RescanStatus');
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress }: any) => (
        <Pressable role="button" onPress={onPress}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../assets/images/SVG/Alert.svg', () => 'AlertIcon');
jest.mock('../../assets/images/SVG/Clock.svg', () => 'ClockIcon');
jest.mock('../../assets/images/SVG/Lock.svg', () => 'LockIcon');

import * as React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import RNRestart from 'react-native-restart';

import BalancePane from './BalancePane';
import Storage from '../../storage';
import { reAuthNavigation } from '../../utils/NavigationUtils';
import { unlockWalletFromMigration } from '../../utils/ChannelMigrationUtils';

const BACKUP_TITLE = 'views.Wallet.BalancePane.backup.title';
const FOLDER_MISSING_TITLE = 'views.Wallet.lndFolderMissing.title';

beforeEach(() => {
    jest.clearAllMocks();
    (Storage.getItem as jest.Mock).mockResolvedValue(false);
});

afterEach(() => jest.restoreAllMocks());

const renderPane = async ({
    implementation = 'embedded-lnd',
    lndFolderMissing = false,
    isSyncing = false,
    isChannelMigrating = false,
    lndDir,
    onUnlock = jest.fn(),
    balances = {}
}: {
    implementation?: string;
    lndFolderMissing?: boolean;
    isSyncing?: boolean;
    isChannelMigrating?: boolean;
    lndDir?: string;
    onUnlock?: jest.Mock;
    balances?: Record<string, any>;
} = {}) => {
    const listeners: { [event: string]: () => void } = {};
    const unsubscribe = jest.fn();
    const navigation = {
        addListener: jest.fn((event: string, listener: () => void) => {
            listeners[event] = listener;
            return unsubscribe;
        }),
        navigate: jest.fn()
    };
    const result = await render(
        <BalancePane
            {...({
                navigation,
                loading: false,
                isChannelMigrating,
                onUnlock,
                BalanceStore: {
                    lightningBalance: 50_000,
                    totalBlockchainBalance: 80_000,
                    settledBlockchainBalance: 80_000,
                    loadingBlockchainBalance: false,
                    loadingLightningBalance: false,
                    ...balances
                },
                CashuStore: {
                    totalBalanceSats: 0,
                    offlinePendingBalance: 0,
                    offlinePendingTokens: [],
                    offlineSpentTokens: []
                },
                NodeInfoStore: {},
                SettingsStore: {
                    implementation,
                    lndFolderMissing,
                    lndDir,
                    settings: {}
                },
                SyncStore: { isSyncing, isBusy: isSyncing },
                ModalStore: {}
            } as any)}
        />
    );
    return { navigation, listeners, unsubscribe, ...result };
};

describe('BalancePane backup card', () => {
    it('reminds an embedded LND wallet with funds to back up its seed', async () => {
        await renderPane();

        expect(Storage.getItem).toHaveBeenCalledWith('backup-complete-v2');
        expect(screen.getByText(BACKUP_TITLE)).toBeOnTheScreen();
    });

    it('opens the seed behind re-authentication when pressed', async () => {
        const { navigation } = await renderPane();

        await fireEvent.press(screen.getByText(BACKUP_TITLE));

        expect(reAuthNavigation).toHaveBeenCalledWith(navigation, 'Seed');
    });

    it('is hidden once the seed is backed up', async () => {
        (Storage.getItem as jest.Mock).mockResolvedValue('true');
        await renderPane();

        expect(screen.queryByText(BACKUP_TITLE)).not.toBeOnTheScreen();
    });

    it('is hidden when the view regains focus after the seed is backed up', async () => {
        const { listeners } = await renderPane();
        expect(screen.getByText(BACKUP_TITLE)).toBeOnTheScreen();

        // the Seed view stores the flag once the backup is confirmed
        (Storage.getItem as jest.Mock).mockResolvedValue('true');
        await act(async () => listeners.focus());

        expect(screen.queryByText(BACKUP_TITLE)).not.toBeOnTheScreen();
    });

    it('stays visible when the view regains focus without a backup', async () => {
        const { listeners } = await renderPane();

        await act(async () => listeners.focus());

        expect(Storage.getItem).toHaveBeenCalledTimes(2);
        expect(screen.getByText(BACKUP_TITLE)).toBeOnTheScreen();
    });

    it('keeps the card when the backup status cannot be read on focus', async () => {
        const consoleError = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        const { listeners } = await renderPane();

        (Storage.getItem as jest.Mock).mockRejectedValue(
            new Error('keychain error')
        );
        await act(async () => listeners.focus());

        expect(consoleError).toHaveBeenCalled();
        expect(screen.getByText(BACKUP_TITLE)).toBeOnTheScreen();
    });

    it('stops listening for focus on unmount', async () => {
        const { unsubscribe, unmount } = await renderPane();

        await unmount();

        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['on other backends', { implementation: 'lnd' }],
        ['while syncing', { isSyncing: true }],
        [
            'without funds',
            {
                balances: { lightningBalance: 0, totalBlockchainBalance: 0 }
            }
        ],
        [
            'while the on-chain balance loads',
            { balances: { loadingBlockchainBalance: true } }
        ],
        [
            'while the Lightning balance loads',
            { balances: { loadingLightningBalance: true } }
        ]
    ])('is hidden %s', async (_label, options) => {
        await renderPane(options);

        expect(screen.queryByText(BACKUP_TITLE)).not.toBeOnTheScreen();
    });

    it.each([
        ['Lightning', { lightningBalance: 50_000, totalBlockchainBalance: 0 }],
        ['on-chain', { lightningBalance: 0, totalBlockchainBalance: 80_000 }]
    ])('is shown with only %s funds', async (_label, balances) => {
        await renderPane({ balances });

        expect(screen.getByText(BACKUP_TITLE)).toBeOnTheScreen();
    });
});

describe('BalancePane missing LND folder card', () => {
    it('shows the card for embedded LND', async () => {
        (Storage.getItem as jest.Mock).mockResolvedValue('true');
        await renderPane({ lndFolderMissing: true });

        expect(screen.getByText(FOLDER_MISSING_TITLE)).toBeOnTheScreen();
    });

    it('is hidden while the folder is present', async () => {
        await renderPane();

        expect(screen.queryByText(FOLDER_MISSING_TITLE)).not.toBeOnTheScreen();
    });

    it('is hidden on other backends', async () => {
        await renderPane({ implementation: 'lnd', lndFolderMissing: true });

        expect(screen.queryByText(FOLDER_MISSING_TITLE)).not.toBeOnTheScreen();
    });
});

describe('BalancePane channel migration lock', () => {
    it('unlocks only the selected wallet when the migration is cancelled', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const onUnlock = jest.fn();
        await renderPane({
            isChannelMigrating: true,
            lndDir: 'wallet-b',
            onUnlock
        });

        await fireEvent.press(
            screen.getByText('views.Wallet.BalancePane.migration.action.unlock')
        );
        const buttons: any[] = alert.mock.calls[0][2]!;
        await act(async () => buttons[1].onPress());

        expect(unlockWalletFromMigration).toHaveBeenCalledWith('wallet-b');
        expect(onUnlock).toHaveBeenCalledTimes(1);
        expect(RNRestart.Restart).toHaveBeenCalledTimes(1);
    });
});

describe('BalancePane lurker toggle', () => {
    // the toggle and the amount it sits next to share a row
    const toggleRowAmounts = () => {
        const toggles = screen.container.queryAll(
            (n: any) => n.type === 'LurkerToggle'
        );
        return toggles.map((toggle: any) =>
            toggle.parent.children
                .filter((n: any) => n.type === 'Amount')
                .map((n: any) => n.props.sats)
        );
    };

    it('sits next to the combined balance', async () => {
        await renderPane({ implementation: 'lnd' });

        expect(toggleRowAmounts()).toEqual([['130000.000']]);
    });

    it('is not repeated next to pending amounts', async () => {
        await renderPane({
            implementation: 'lnd',
            balances: { pendingOpenBalance: 20_000 }
        });

        expect(
            screen.container.queryAll(
                (n: any) => n.type === 'Amount' && n.props.pending
            )
        ).not.toHaveLength(0);
        expect(toggleRowAmounts()).toEqual([['130000.000']]);
    });

    it.each(['lndhub', 'nostr-wallet-connect'])(
        'sits next to the lightning balance on %s',
        async (implementation) => {
            await renderPane({ implementation });

            expect(toggleRowAmounts()).toEqual([[50_000]]);
        }
    );
});
