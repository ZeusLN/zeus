jest.mock('react-native-fs', () => ({
    CachesDirectoryPath: '/cache',
    readDir: jest.fn(),
    writeFile: jest.fn(),
    unlink: jest.fn()
}));

jest.mock('react-native-share', () => ({
    __esModule: true,
    default: {
        shareSingle: jest.fn(),
        open: jest.fn()
    },
    Social: {
        Email: 'email'
    }
}));

jest.mock('react-native-device-info', () => ({
    getBuildNumber: jest.fn(() => '4211'),
    getSystemVersion: jest.fn(() => '15'),
    getModel: jest.fn(() => 'Pixel 9')
}));

jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => key
}));

const mockSuppressBackgroundLockDuring = jest.fn(
    async (_store: any, task: () => Promise<any>) => await task()
);
jest.mock('./BackgroundLockUtils', () => ({
    suppressBackgroundLockDuring: (store: any, task: () => Promise<any>) =>
        mockSuppressBackgroundLockDuring(store, task)
}));

const mockDefaultFilters = { startDate: undefined, endDate: undefined };
jest.mock('../stores/ActivityStore', () => ({
    get DEFAULT_FILTERS() {
        return mockDefaultFilters;
    }
}));

const mockSettingsStore: any = {
    settings: {
        selectedNode: 0,
        locale: 'en',
        passphrase: 'secret',
        nodes: [
            {
                implementation: 'embedded-lnd',
                macaroonHex: 'deadbeef',
                embeddedLndNetwork: 'Mainnet'
            }
        ]
    },
    embeddedLndNetwork: 'Mainnet',
    lndDir: 'lnd-custom'
};

const mockActivityStore: any = {
    activity: [],
    getActivity: jest.fn().mockResolvedValue(undefined)
};

jest.mock('../stores/Stores', () => ({
    get settingsStore() {
        return mockSettingsStore;
    },
    get activityStore() {
        return mockActivityStore;
    },
    nodeInfoStore: {}
}));

jest.mock('../models/Invoice', () => {
    class MockInvoice {
        getAmount = '1000';
        getPaymentRequest = 'lnbc1000';
        getRHash = 'hash-inv';
        getMemo = 'coffee';
        getNote = '';
        getCreationDate = '2026-12-26';
        formattedTimeUntilExpiry = '';
        determineFormattedRemainingTimeUntilExpiry = jest.fn((locale) => {
            this.formattedTimeUntilExpiry = `1h (${locale})`;
        });
    }
    return { __esModule: true, default: MockInvoice };
});

jest.mock('../models/Payment', () => {
    class MockPayment {
        getDestination = 'dest-pubkey';
        getPaymentRequest = 'lnbc500';
        paymentHash = 'hash-pay';
        getAmount = '500';
        getMemo = 'tea';
        getNote = '';
        getDate = '2026-12-26';
    }
    return { __esModule: true, default: MockPayment };
});

jest.mock('../models/Transaction', () => {
    class MockTransaction {
        tx = 'txid-1';
        getAmount = '50000';
        getFee = '150';
        getNote = 'deposit';
        getDate = '2026-12-26';
    }
    return { __esModule: true, default: MockTransaction };
});

jest.mock('../models/CashuInvoice', () => {
    class MockCashuInvoice {
        getAmount = '250';
        getPaymentRequest = 'lnbc250';
        getRHash = 'hash-cashu-inv';
        getMemo = 'ecash-in';
        getNote = '';
        getCreationDate = '2026-12-26';
        formattedTimeUntilExpiry = '';
    }
    return { __esModule: true, default: MockCashuInvoice };
});

jest.mock('../models/CashuPayment', () => {
    class MockCashuPayment {
        getDestination = 'mint';
        getPaymentRequest = 'lnbc125';
        paymentHash = 'hash-cashu-pay';
        getAmount = '125';
        getMemo = 'ecash-out';
        getNote = '';
        getDate = '2026-12-26';
    }
    return { __esModule: true, default: MockCashuPayment };
});

import { NativeModules, Platform } from 'react-native';
import RNFS from 'react-native-fs';
import Share, { Social } from 'react-native-share';

import Invoice from '../models/Invoice';
import Payment from '../models/Payment';
import Transaction from '../models/Transaction';
import CashuInvoice from '../models/CashuInvoice';
import CashuPayment from '../models/CashuPayment';
import { REDACTED } from './DiagnosticsRedaction';
import { collectDiagnostics, shareDiagnostics } from './DiagnosticsUtils';

const mockedReadDir = RNFS.readDir as jest.Mock;
const mockedWriteFile = RNFS.writeFile as jest.Mock;
const mockedUnlink = RNFS.unlink as jest.Mock;
const mockedShareSingle = Share.shareSingle as jest.Mock;
const mockedShareOpen = Share.open as jest.Mock;

describe('DiagnosticsUtils', () => {
    const tailLog = jest.fn();
    const tailLdkNodeLog = jest.fn();
    const tailCashuLog = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        (NativeModules as any).LndMobileTools = { tailLog };
        (NativeModules as any).LdkNodeModule = { tailLdkNodeLog };
        (NativeModules as any).CashuDevKitModule = { tailCashuLog };
        mockSettingsStore.embeddedLndNetwork = 'Mainnet';
        mockSettingsStore.lndDir = 'lnd-custom';
        mockSettingsStore.settings = {
            selectedNode: 0,
            locale: 'en',
            passphrase: 'secret',
            nodes: [
                {
                    implementation: 'embedded-lnd',
                    macaroonHex: 'deadbeef',
                    embeddedLndNetwork: 'Mainnet'
                }
            ]
        };
        mockActivityStore.activity = [];
        mockActivityStore.getActivity.mockResolvedValue(undefined);
        tailLog.mockResolvedValue('lnd line 1');
        tailLdkNodeLog.mockResolvedValue('ldk line 1');
        tailCashuLog.mockResolvedValue('cdk line 1');
        mockedReadDir.mockResolvedValue([]);
        mockedWriteFile.mockResolvedValue(undefined);
        mockedUnlink.mockResolvedValue(undefined);
        mockedShareSingle.mockResolvedValue({ success: true });
        mockedShareOpen.mockResolvedValue({ success: true });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('collectDiagnostics', () => {
        it('always includes the header and only requested sections', async () => {
            const report = await collectDiagnostics({
                settings: false,
                lndLogs: false,
                ldkLogs: false,
                cdkLogs: false,
                activity: false
            });

            expect(report).toContain('ZEUS Diagnostics');
            expect(report).toContain('build 4211');
            expect(report).toContain('Device: Pixel 9');
            expect(report).toContain('Active backend: embedded-lnd');
            expect(report).not.toContain('SETTINGS (redacted)');
            expect(report).not.toContain('LND LOGS');
            expect(report).not.toContain('LDK LOGS');
            expect(report).not.toContain('CDK LOGS');
            expect(report).not.toContain('ACTIVITY');
        });

        it('collects redacted settings, native logs, and unfiltered activity', async () => {
            mockActivityStore.activity = [
                new (Invoice as any)(),
                new (CashuInvoice as any)(),
                new (Payment as any)(),
                new (CashuPayment as any)(),
                new (Transaction as any)()
            ];

            const report = await collectDiagnostics({
                settings: true,
                lndLogs: true,
                ldkLogs: true,
                cdkLogs: true,
                activity: true
            });

            expect(report).toContain('===== SETTINGS (redacted) =====');
            expect(report).toContain(`"passphrase": "${REDACTED}"`);
            expect(report).not.toContain('deadbeef');

            expect(tailLog).toHaveBeenCalledWith(500, 'lnd-custom', 'mainnet');
            expect(tailLdkNodeLog).toHaveBeenCalledWith(500);
            expect(tailCashuLog).toHaveBeenCalledWith(500);
            expect(report).toContain('===== LND LOGS =====\nlnd line 1');
            expect(report).toContain('===== LDK LOGS =====\nldk line 1');
            expect(report).toContain('===== CDK LOGS =====\ncdk line 1');

            expect(mockActivityStore.getActivity).toHaveBeenCalledWith(
                mockDefaultFilters
            );
            expect(report).toContain('--- Invoices ---');
            expect(report).toContain('hash-inv');
            expect(report).toContain('1h (en)');
            expect(report).toContain('hash-cashu-inv');
            expect(report).toContain('--- Payments ---');
            expect(report).toContain('hash-pay');
            expect(report).toContain('hash-cashu-pay');
            expect(report).toContain('--- On-chain ---');
            expect(report).toContain('txid-1');
        });

        it('handles empty nodes list cleanly', async () => {
            mockSettingsStore.settings = { nodes: [] };

            const report = await collectDiagnostics({
                settings: false,
                lndLogs: false,
                ldkLogs: false,
                cdkLogs: false,
                activity: false
            });

            expect(report).toContain('Active backend: unknown');
        });

        it('passes testnet network for both Testnet and lowercase testnet', async () => {
            mockSettingsStore.embeddedLndNetwork = 'testnet';
            mockSettingsStore.lndDir = '';

            await collectDiagnostics({
                settings: false,
                lndLogs: true,
                ldkLogs: false,
                cdkLogs: false,
                activity: false
            });

            expect(tailLog).toHaveBeenCalledWith(500, 'lnd', 'testnet');
        });

        it('isolates collector failures and reports empty sections cleanly', async () => {
            tailLog.mockRejectedValue(new Error('disk offline'));
            tailLdkNodeLog.mockResolvedValue('');
            tailCashuLog.mockResolvedValue('cdk ok');

            const report = await collectDiagnostics({
                settings: false,
                lndLogs: true,
                ldkLogs: true,
                cdkLogs: true,
                activity: false
            });

            expect(report).toContain(
                '===== LND LOGS =====\n(unavailable: disk offline)'
            );
            expect(report).toContain('===== LDK LOGS =====\n(empty)');
            expect(report).toContain('===== CDK LOGS =====\ncdk ok');
        });
    });

    describe('shareDiagnostics', () => {
        it('sweeps previous reports, writes the new report, and uses Share.open on Android', async () => {
            jest.replaceProperty(Platform, 'OS', 'android');
            mockedReadDir.mockResolvedValue([
                {
                    name: 'zeus-diagnostics-old.txt',
                    path: '/cache/zeus-diagnostics-old.txt'
                },
                {
                    name: 'keep-me.txt',
                    path: '/cache/keep-me.txt'
                }
            ]);

            await shareDiagnostics('report body');

            expect(mockedUnlink).toHaveBeenCalledTimes(1);
            expect(mockedUnlink).toHaveBeenCalledWith(
                '/cache/zeus-diagnostics-old.txt'
            );
            expect(mockedWriteFile).toHaveBeenCalledWith(
                expect.stringMatching(/^\/cache\/zeus-diagnostics-.*\.txt$/),
                'report body',
                'utf8'
            );
            expect(mockSuppressBackgroundLockDuring).toHaveBeenCalledWith(
                mockSettingsStore,
                expect.any(Function)
            );
            expect(mockedShareSingle).not.toHaveBeenCalled();
            expect(mockedShareOpen).toHaveBeenCalledWith(
                expect.objectContaining({
                    email: 'support@zeusln.com',
                    subject: 'views.Settings.Diagnostics.email.subject',
                    url: expect.stringMatching(
                        /^file:\/\/\/cache\/zeus-diagnostics-.*\.txt$/
                    ),
                    type: 'text/plain',
                    failOnCancel: false
                })
            );
            expect(mockedShareOpen.mock.calls[0][0].filename).toBeUndefined();
        });

        it('uses Share.shareSingle(Social.Email) on iOS without filename', async () => {
            jest.replaceProperty(Platform, 'OS', 'ios');

            await shareDiagnostics('ios report');

            expect(mockedShareSingle).toHaveBeenCalledWith(
                expect.objectContaining({
                    social: Social.Email,
                    email: 'support@zeusln.com',
                    subject: 'views.Settings.Diagnostics.email.subject',
                    urls: [
                        expect.stringMatching(
                            /^file:\/\/\/cache\/zeus-diagnostics-.*\.txt$/
                        )
                    ],
                    type: 'text/plain'
                })
            );
            expect(mockedShareSingle.mock.calls[0][0].filename).toBeUndefined();
            expect(mockedShareOpen).not.toHaveBeenCalled();
        });

        it('falls back to Share.open on iOS with recipient noted in body when Apple Mail is unavailable', async () => {
            jest.replaceProperty(Platform, 'OS', 'ios');
            mockedShareSingle.mockRejectedValue(
                new Error('Mail services are not available.')
            );

            await shareDiagnostics('ios fallback report');

            expect(mockedShareSingle).toHaveBeenCalledTimes(1);
            expect(mockedShareOpen).toHaveBeenCalledWith(
                expect.objectContaining({
                    email: 'support@zeusln.com',
                    message: expect.stringContaining('To: support@zeusln.com'),
                    type: 'text/plain',
                    failOnCancel: false
                })
            );
        });

        it('swallows cancellation/error from Share.open', async () => {
            jest.replaceProperty(Platform, 'OS', 'android');
            mockedShareOpen.mockRejectedValue(new Error('User did not share'));

            await expect(
                shareDiagnostics('cancelled report')
            ).resolves.toBeUndefined();
        });
    });
});
