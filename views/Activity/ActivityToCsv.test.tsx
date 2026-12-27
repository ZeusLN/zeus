jest.mock('react-native-fs', () => ({
    DownloadDirectoryPath: '/download',
    DocumentDirectoryPath: '/documents',
    writeFile: jest.fn().mockResolvedValue(undefined),
    exists: jest.fn().mockResolvedValue(false)
}));
jest.mock('../../storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn().mockResolvedValue(null),
        setItem: jest.fn().mockResolvedValue(undefined)
    }
}));
jest.mock('../../stores/Stores', () => ({ notesStore: { notes: {} } }));
jest.mock('../../stores/LSPStore', () => ({ LSPS_ORDERS_KEY: 'lsps-orders' }));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (value: string) => value
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000'
}));
jest.mock('../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        isLNDBased: jest.fn(() => false),
        supportsOnchainReceiving: jest.fn(() => true),
        supportsOnchainSends: jest.fn(() => true),
        supportsCashuWallet: jest.fn(() => false),
        supportsLSPS1native: jest.fn(() => false),
        supportsLSPScustomMessage: jest.fn(() => false),
        supportsLSPS1rest: jest.fn(() => false),
        supportsLSPS7native: jest.fn(() => false),
        supportsAMP: jest.fn(() => false),
        supportsLightningAddress: jest.fn(() => false),
        supportsKeysend: jest.fn(() => false),
        supportsCircularRebalancing: jest.fn(() => false),
        supportsSplicing: jest.fn(() => true),
        supportsIncompletePayments: jest.fn(() => true)
    }
}));
jest.mock('../../components/Modal', () => {
    const { View } = require('react-native');
    return ({ visible, children }: any) =>
        visible ? <View>{children}</View> : null;
});
jest.mock('../../components/Button', () => {
    const { Text } = require('react-native');
    return ({ title, onPress }: any) => <Text onPress={onPress}>{title}</Text>;
});
jest.mock('../../components/TextInput', () => () => null);
jest.mock('../../components/LoadingIndicator', () => () => null);

import React from 'react';
import { Alert } from 'react-native';
import RNFS from 'react-native-fs';
import {
    fireEvent,
    render,
    screen,
    waitFor
} from '@testing-library/react-native';

import ActivityStore, { DEFAULT_FILTERS } from '../../stores/ActivityStore';
import { ActivityExportLimitError } from '../../utils/ActivityPagingUtils';
import Splice from '../../models/Splice';
import Transaction from '../../models/Transaction';
import ActivityToCsv from './ActivityToCsv';

describe('ActivityToCsv', () => {
    it("exports a splice-in's wallet transaction in the on-chain CSV", async () => {
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const spliceTx = new Transaction({
            tx_hash: 'splice-txid',
            amount: -100250,
            total_fees: 250,
            time_stamp: '1700000000'
        });
        const store = new ActivityStore(
            { implementation: 'ldk-node', settings: {} } as any,
            { payments: [], getPayments: jest.fn() } as any,
            { invoices: [], getInvoices: jest.fn() } as any,
            { transactions: [spliceTx], getTransactions: jest.fn() } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            {
                splices: [
                    new Splice({
                        txid: 'splice-txid',
                        initiator: 'local',
                        direction: 'in',
                        amountSats: 100000,
                        startedAt: 1700000000,
                        status: 'locked'
                    })
                ]
            } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter(undefined, DEFAULT_FILTERS);

        // The splice's row stands in for its transaction in the list
        expect(store.displayedActivity).toHaveLength(1);
        expect(store.displayedActivity[0]).toBeInstanceOf(Splice);

        await render(
            <ActivityToCsv
                filteredActivity={store.filteredActivity}
                isVisible
                closeModal={jest.fn()}
            />
        );
        fireEvent.press(screen.getByText('views.ActivityToCsv.downloadButton'));

        await waitFor(() => expect(RNFS.writeFile).toHaveBeenCalled());
        const [path, csv] = (RNFS.writeFile as jest.Mock).mock.calls[0];
        expect(path).toMatch(/_onchain\.csv$/);
        expect(csv).toContain('splice-txid');
        expect(csv).toContain('250');
    });

    it('uses fetchActivityForExport when provided to export all paged items', async () => {
        (RNFS.writeFile as jest.Mock).mockClear();
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const page1Tx = new Transaction({
            tx_hash: 'tx-page-1',
            amount: 1000,
            total_fees: 10,
            time_stamp: '1700000100'
        });
        const page2Tx = new Transaction({
            tx_hash: 'tx-page-2',
            amount: 2000,
            total_fees: 20,
            time_stamp: '1700000000'
        });
        const fetchActivityForExport = jest
            .fn()
            .mockResolvedValue([page1Tx, page2Tx]);

        await render(
            <ActivityToCsv
                filteredActivity={[page1Tx]}
                fetchActivityForExport={fetchActivityForExport}
                isVisible
                closeModal={jest.fn()}
            />
        );
        fireEvent.press(screen.getByText('views.ActivityToCsv.downloadButton'));

        await waitFor(() => expect(RNFS.writeFile).toHaveBeenCalled());
        expect(fetchActivityForExport).toHaveBeenCalledTimes(1);
        const [, csv] = (RNFS.writeFile as jest.Mock).mock.calls[0];
        expect(csv).toContain('tx-page-1');
        expect(csv).toContain('tx-page-2');
    });

    it('alerts the user when fetchActivityForExport fails', async () => {
        (RNFS.writeFile as jest.Mock).mockClear();
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation(() => {});
        alertSpy.mockClear();
        const consoleSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        const fetchActivityForExport = jest
            .fn()
            .mockRejectedValue(new Error('backend failed'));

        await render(
            <ActivityToCsv
                filteredActivity={[]}
                fetchActivityForExport={fetchActivityForExport}
                isVisible
                closeModal={jest.fn()}
            />
        );
        fireEvent.press(screen.getByText('views.ActivityToCsv.downloadButton'));

        await waitFor(() =>
            expect(alertSpy).toHaveBeenCalledWith(
                'general.error',
                'views.ActivityToCsv.csvDownloadFailed'
            )
        );
        expect(RNFS.writeFile).not.toHaveBeenCalled();
        alertSpy.mockRestore();
        consoleSpy.mockRestore();
    });

    it('alerts about incomplete export when fetchActivityForExport hits the drain limit', async () => {
        (RNFS.writeFile as jest.Mock).mockClear();
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation(() => {});
        alertSpy.mockClear();
        const consoleSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        const fetchActivityForExport = jest
            .fn()
            .mockRejectedValue(new ActivityExportLimitError(200));

        await render(
            <ActivityToCsv
                filteredActivity={[]}
                fetchActivityForExport={fetchActivityForExport}
                isVisible
                closeModal={jest.fn()}
            />
        );
        fireEvent.press(screen.getByText('views.ActivityToCsv.downloadButton'));

        await waitFor(() =>
            expect(alertSpy).toHaveBeenCalledWith(
                'general.error',
                'views.ActivityExport.incompleteExport'
            )
        );
        expect(RNFS.writeFile).not.toHaveBeenCalled();
        alertSpy.mockRestore();
        consoleSpy.mockRestore();
    });

    it('prompts on export limit and writes a partial CSV when the user selects Save partial', async () => {
        (RNFS.writeFile as jest.Mock).mockClear();
        const tx = new Transaction({
            tx_hash: 'tx-partial',
            amount: 1000,
            total_fees: 10,
            time_stamp: '1700000100'
        });
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation((title, _msg, buttons) => {
                if (
                    title === 'views.ActivityExport.limitReachedTitle' &&
                    buttons
                ) {
                    const partialBtn = buttons.find(
                        (b) => b.text === 'views.ActivityExport.savePartial'
                    );
                    partialBtn?.onPress?.();
                }
            });
        const fetchActivityForExport = jest.fn(async (onLimitReached) => {
            const action = await onLimitReached(10000);
            expect(action).toBe('partial');
            return { items: [tx], truncated: true, cancelled: false };
        });

        await render(
            <ActivityToCsv
                filteredActivity={[]}
                fetchActivityForExport={fetchActivityForExport}
                isVisible
                closeModal={jest.fn()}
            />
        );
        fireEvent.press(screen.getByText('views.ActivityToCsv.downloadButton'));

        await waitFor(() => expect(RNFS.writeFile).toHaveBeenCalledTimes(1));
        expect(alertSpy).toHaveBeenCalledWith(
            'views.ActivityExport.partialExportTitle',
            'views.ActivityExport.partialExportSaved'
        );
        alertSpy.mockRestore();
    });

    it('prompts on export limit and writes a complete CSV when the user selects Continue', async () => {
        (RNFS.writeFile as jest.Mock).mockClear();
        const tx1 = new Transaction({
            tx_hash: 'tx-chunk-1',
            amount: 1000,
            total_fees: 10,
            time_stamp: '1700000200'
        });
        const tx2 = new Transaction({
            tx_hash: 'tx-chunk-2',
            amount: 2000,
            total_fees: 20,
            time_stamp: '1700000100'
        });
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation((title, _msg, buttons) => {
                if (
                    title === 'views.ActivityExport.limitReachedTitle' &&
                    buttons
                ) {
                    const continueBtn = buttons.find(
                        (b) => b.text === 'views.ActivityExport.continue'
                    );
                    continueBtn?.onPress?.();
                }
            });
        const fetchActivityForExport = jest.fn(async (onLimitReached) => {
            const action = await onLimitReached(10000);
            expect(action).toBe('continue');
            return { items: [tx1, tx2], truncated: false, cancelled: false };
        });

        await render(
            <ActivityToCsv
                filteredActivity={[]}
                fetchActivityForExport={fetchActivityForExport}
                isVisible
                closeModal={jest.fn()}
            />
        );
        fireEvent.press(screen.getByText('views.ActivityToCsv.downloadButton'));

        await waitFor(() => expect(RNFS.writeFile).toHaveBeenCalledTimes(1));
        const [, csv] = (RNFS.writeFile as jest.Mock).mock.calls[0];
        expect(csv).toContain('tx-chunk-1');
        expect(csv).toContain('tx-chunk-2');
        expect(alertSpy).toHaveBeenCalledWith(
            'general.success',
            'views.ActivityToCsv.csvDownloaded'
        );
        alertSpy.mockRestore();
    });

    it('cancels without writing when the user dismisses the export limit prompt', async () => {
        (RNFS.writeFile as jest.Mock).mockClear();
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation((title, _msg, buttons) => {
                if (
                    title === 'views.ActivityExport.limitReachedTitle' &&
                    buttons
                ) {
                    const cancelBtn = buttons.find(
                        (b) => b.text === 'general.cancel'
                    );
                    cancelBtn?.onPress?.();
                }
            });
        const fetchActivityForExport = jest.fn(async (onLimitReached) => {
            const action = await onLimitReached(10000);
            expect(action).toBe('cancel');
            return { items: [], truncated: true, cancelled: true };
        });

        await render(
            <ActivityToCsv
                filteredActivity={[]}
                fetchActivityForExport={fetchActivityForExport}
                isVisible
                closeModal={jest.fn()}
            />
        );
        fireEvent.press(screen.getByText('views.ActivityToCsv.downloadButton'));

        await waitFor(() =>
            expect(fetchActivityForExport).toHaveBeenCalledTimes(1)
        );
        expect(RNFS.writeFile).not.toHaveBeenCalled();
        expect(alertSpy).toHaveBeenCalledTimes(1);
        alertSpy.mockRestore();
    });
});
