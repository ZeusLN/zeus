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
        supportsSplicing: jest.fn(() => true)
    }
}));
jest.mock('../../utils/ActivityCsvUtils', () => {
    const actual = jest.requireActual('../../utils/ActivityCsvUtils');
    return {
        ...actual,
        getFormattedDateTime: () => '20261105_120000',
        convertActivityToCsv: jest.fn(),
        shareCsvFiles: jest.fn()
    };
});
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
import {
    convertActivityToCsv,
    shareCsvFiles
} from '../../utils/ActivityCsvUtils';
import ActivityToCsv from './ActivityToCsv';

const actualActivityCsvUtils = jest.requireActual(
    '../../utils/ActivityCsvUtils'
);
const mockConvert = convertActivityToCsv as jest.Mock;
const mockShare = shareCsvFiles as jest.Mock;

const renderModal = async (closeModal = jest.fn()) => {
    await render(
        <ActivityToCsv
            filteredActivity={[]}
            isVisible
            closeModal={closeModal}
        />
    );
    return closeModal;
};

describe('ActivityToCsv', () => {
    let alertSpy: jest.SpyInstance;

    beforeEach(() => {
        jest.clearAllMocks();
        mockConvert.mockResolvedValue('csv');
        alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    });

    afterEach(() => {
        alertSpy.mockRestore();
    });

    it("exports a splice-in's wallet transaction in the on-chain CSV", async () => {
        mockConvert.mockImplementation(
            actualActivityCsvUtils.convertActivityToCsv
        );
        mockShare.mockResolvedValue(undefined);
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

        await waitFor(() => expect(mockShare).toHaveBeenCalled());
        const [files] = mockShare.mock.calls[0];
        expect(files).toHaveLength(1);
        expect(files[0].fileName).toMatch(/_onchain\.csv$/);
        expect(files[0].csvData).toContain('splice-txid');
        expect(files[0].csvData).toContain('250');
    });

    it('shares the CSVs and closes without an alert', async () => {
        const closeModal = await renderModal();
        mockShare.mockResolvedValue(undefined);

        await fireEvent.press(
            screen.getByText('views.ActivityToCsv.downloadButton')
        );

        await waitFor(() => expect(closeModal).toHaveBeenCalledTimes(1));
        expect(mockShare).toHaveBeenCalledWith([
            {
                fileName: 'zeus_20261105_120000_ln_invoices.csv',
                csvData: 'csv'
            },
            {
                fileName: 'zeus_20261105_120000_ln_payments.csv',
                csvData: 'csv'
            },
            {
                fileName: 'zeus_20261105_120000_onchain.csv',
                csvData: 'csv'
            }
        ]);
        expect(alertSpy).not.toHaveBeenCalled();
    });

    it('shows an error and stays open when the share fails', async () => {
        const consoleErrorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        const closeModal = await renderModal();
        mockShare.mockRejectedValue(new Error('share failed'));

        await fireEvent.press(
            screen.getByText('views.ActivityToCsv.downloadButton')
        );

        await waitFor(() =>
            expect(alertSpy).toHaveBeenCalledWith(
                'general.error',
                'views.ActivityToCsv.csvDownloadFailed'
            )
        );
        expect(closeModal).not.toHaveBeenCalled();
        // the spinner is gone, so the user can retry
        expect(
            screen.getByText('views.ActivityToCsv.downloadButton')
        ).toBeTruthy();
        consoleErrorSpy.mockRestore();
    });

    it('does nothing when there is no data to export', async () => {
        const closeModal = await renderModal();
        mockConvert.mockResolvedValue('');

        await fireEvent.press(
            screen.getByText('views.ActivityToCsv.downloadButton')
        );

        await waitFor(() => expect(mockConvert).toHaveBeenCalledTimes(3));
        await waitFor(() =>
            expect(
                screen.getByText('views.ActivityToCsv.downloadButton')
            ).toBeTruthy()
        );
        expect(mockShare).not.toHaveBeenCalled();
        expect(alertSpy).not.toHaveBeenCalled();
        expect(closeModal).not.toHaveBeenCalled();
    });

    it('uses fetchActivityForExport when provided to export all paged items', async () => {
        mockConvert.mockImplementation(
            actualActivityCsvUtils.convertActivityToCsv
        );
        mockShare.mockResolvedValue(undefined);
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

        await waitFor(() => expect(mockShare).toHaveBeenCalled());
        expect(fetchActivityForExport).toHaveBeenCalledTimes(1);
        const [files] = mockShare.mock.calls[0];
        expect(files[0].csvData).toContain('tx-page-1');
        expect(files[0].csvData).toContain('tx-page-2');
    });

    it('alerts the user when fetchActivityForExport fails', async () => {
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
        expect(mockShare).not.toHaveBeenCalled();
        consoleSpy.mockRestore();
    });

    it('alerts about incomplete export when fetchActivityForExport hits the drain limit', async () => {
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
        expect(mockShare).not.toHaveBeenCalled();
        consoleSpy.mockRestore();
    });

    it('prompts on export limit and shares a partial CSV when the user selects Save partial', async () => {
        mockConvert.mockImplementation(
            actualActivityCsvUtils.convertActivityToCsv
        );
        mockShare.mockResolvedValue(undefined);
        const tx = new Transaction({
            tx_hash: 'tx-partial',
            amount: 1000,
            total_fees: 10,
            time_stamp: '1700000100'
        });
        alertSpy.mockImplementation((title, _msg, buttons) => {
            if (title === 'views.ActivityExport.limitReachedTitle' && buttons) {
                const partialBtn = buttons.find(
                    (b: any) => b.text === 'views.ActivityExport.savePartial'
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

        await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(1));
        expect(alertSpy).toHaveBeenCalledWith(
            'views.ActivityExport.partialExportTitle',
            'views.ActivityExport.partialExportSaved'
        );
    });

    it('prompts on export limit and shares a complete CSV when the user selects Continue', async () => {
        mockConvert.mockImplementation(
            actualActivityCsvUtils.convertActivityToCsv
        );
        mockShare.mockResolvedValue(undefined);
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
        alertSpy.mockImplementation((title, _msg, buttons) => {
            if (title === 'views.ActivityExport.limitReachedTitle' && buttons) {
                const continueBtn = buttons.find(
                    (b: any) => b.text === 'views.ActivityExport.continue'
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

        await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(1));
        const [files] = mockShare.mock.calls[0];
        expect(files[0].csvData).toContain('tx-chunk-1');
        expect(files[0].csvData).toContain('tx-chunk-2');
        expect(alertSpy).toHaveBeenCalledTimes(1);
    });

    it('cancels without sharing when the user dismisses the export limit prompt', async () => {
        alertSpy.mockImplementation((title, _msg, buttons) => {
            if (title === 'views.ActivityExport.limitReachedTitle' && buttons) {
                const cancelBtn = buttons.find(
                    (b: any) => b.text === 'general.cancel'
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
        expect(mockShare).not.toHaveBeenCalled();
        expect(alertSpy).toHaveBeenCalledTimes(1);
    });
});
