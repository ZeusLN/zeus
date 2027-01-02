jest.mock('../stores/ChannelBackupStore', () => ({}));
jest.mock('../stores/LSPStore', () => ({}));
jest.mock('react-native-notifications', () => ({}));
jest.mock('@react-native-async-storage/async-storage', () => ({
    getItem: jest.fn(),
    setItem: jest.fn(),
    clear: jest.fn()
}));

import { Alert } from 'react-native';

import { nip05 } from 'nostr-tools';

import { decodeCREQ } from './CREQUtils';
import { settingsStore } from '../stores/Stores';
import ContactUtils from './ContactUtils';
import { isUnsafeLnurlError } from './LnurlFetchUtils';
import { localeString } from './LocaleUtils';
import handleAnything, {
    isClipboardValue,
    strictUriEncode,
    convertMerchantQRToLightningAddress,
    isMerchantQR,
    classifyBtcPayConfigUrl
} from './handleAnything';

// The BTCPay pairing path now gates its network fetch behind a confirmation
// dialog. Drive that dialog by auto-pressing the proceed or cancel button
// (matched by button style, which is stable across platforms).
const answerBtcPayConfirm = (choice: 'proceed' | 'cancel') =>
    jest
        .spyOn(Alert, 'alert')
        .mockImplementation(
            (_title?: string, _message?: string, buttons?: any) => {
                const button = (buttons as any[])?.find((b) =>
                    choice === 'proceed'
                        ? b.style === 'destructive'
                        : b.style === 'cancel'
                );
                button?.onPress?.();
            }
        );

let mockProcessBIP21Uri = jest.fn();
let mockIsValidBitcoinAddress = false;
let mockIsValidLightningPubKey = false;
let mockIsValidLightningPaymentRequest = false;
let mockIsValidLightningAddress = false;
let mockIsValidLightningOffer = false;
let mockIsValidNoffer = false;
let mockIsValidLNDHubAddress = false;
let mockIsValidNpub = false;
let mockProcessLNDHubAddress = jest.fn();
let mockSupportsOnchainSends = true;
let mockSupportsChannelManagement = true;
let mockSupportsPeers = true;
let mockSupportsAccounts = false;
let mockSupportsCashuWallet = false;
let mockSupportsWithdrawalRequests = false;
let mockSupportsLnurlAuth = false;
let mockIsPsbt = false;
let mockIsValidTxHex = false;
let mockIsValidXpub = false;
let mockIsJsonWalletExport = false;
let mockIsKeystoreWalletExport = false;
let mockIsValidWithdrawalRequest = false;
let mockGetLnurlParams = {};
let mockBlobUtilFetch = jest.fn();
const mockSimplePool = jest.fn();
const mockNip19Decode = jest.fn();
const mockQuerySync = jest.fn();

const ZEUS_ECASH_GIFT_URL = 'https://zeusln.com/e/';
// The connected node is on regtest unless a test says otherwise
let mockNodeNetwork = 'regtest';
jest.mock('./AddressUtils', () => ({
    bitcoinNetworkForNode: () =>
        require('bitcoinjs-lib').networks[mockNodeNetwork],
    processBIP21Uri: (...args: string[]) => mockProcessBIP21Uri(...args),
    isValidBitcoinAddress: () => mockIsValidBitcoinAddress,
    isValidBitcoinAddressForNode: () => mockIsValidBitcoinAddress,
    isValidLightningPubKey: () => mockIsValidLightningPubKey,
    isValidLightningPaymentRequest: () => mockIsValidLightningPaymentRequest,
    isValidLightningAddress: () => mockIsValidLightningAddress,
    isValidLightningOffer: () => mockIsValidLightningOffer,
    isValidNoffer: () => mockIsValidNoffer,
    isValidLNDHubAddress: () => mockIsValidLNDHubAddress,
    processLNDHubAddress: (...args: any[]) => mockProcessLNDHubAddress(...args),
    isValidNpub: () => mockIsValidNpub,
    isPsbt: () => mockIsPsbt,
    isValidTxHex: () => mockIsValidTxHex,
    isKeystoreWalletExport: () => mockIsKeystoreWalletExport,
    // the real parser, so the route gets what it returns for a real export
    processKeystoreWalletExport: (input: string) =>
        jest
            .requireActual('./AddressUtils')
            .default.processKeystoreWalletExport(input),
    isJsonWalletExport: () => mockIsJsonWalletExport,
    isStringWalletExport: () => false,
    isWpkhDescriptor: () => false,
    isNestedWpkhDescriptor: () => false,
    isValidXpub: () => mockIsValidXpub,
    isValidWithdrawalRequest: () => mockIsValidWithdrawalRequest,
    ZEUS_ECASH_GIFT_URL
}));
const mockTorHttpRequest = jest.fn();
// doTorRequest is used by the NIP-05 lookup over Tor (#5321)
const mockDoTorRequest = jest.fn();
jest.mock('./TorUtils', () => ({
    torHttpRequest: (...args: any[]) => mockTorHttpRequest(...args),
    doTorRequest: (...args: any[]) => mockDoTorRequest(...args),
    RequestMethod: { GET: 'GET' }
}));
const torJson = (body: any) => ({
    statusCode: 200,
    headers: {},
    body: JSON.stringify(body)
});
jest.mock('./BackendUtils', () => ({
    supportsOnchainSends: () => mockSupportsOnchainSends,
    supportsAccounts: () => mockSupportsAccounts,
    supportsCashuWallet: () => mockSupportsCashuWallet,
    supportsWithdrawalRequests: () => mockSupportsWithdrawalRequests,
    supportsLnurlAuth: () => mockSupportsLnurlAuth,
    supportsChannelManagement: () => mockSupportsChannelManagement,
    supportsPeers: () => mockSupportsPeers
}));

let mockIsValidCashuToken = false;
let mockDecodedCashuToken = {};
jest.mock('../cashu-cdk', () => ({
    __esModule: true,
    default: {
        isValidToken: jest.fn(),
        decodeToken: jest.fn()
    }
}));
jest.mock('./CashuUtils', () => {
    const actual = jest.requireActual('./CashuUtils').default;
    return {
        __esModule: true,
        default: {
            ...actual,
            isValidCashuToken: () => mockIsValidCashuToken,
            isValidCashuTokenAsync: () =>
                Promise.resolve(mockIsValidCashuToken),
            decodeCashuTokenAsync: () => Promise.resolve(mockDecodedCashuToken)
        }
    };
});

jest.mock('./CREQUtils', () => ({
    isCREQ: (v: string) =>
        v.startsWith('creqA') || v.toLowerCase().startsWith('creqb1'),
    decodeCREQ: jest.fn(async (v: string) => ({
        amount: 100,
        unit: 'sat',
        _raw: v
    }))
}));

const mockProcessLndConnectUrl = jest.fn();
const mockProcessCLNRestConnectUrl = jest.fn();
const mockProcessLncUrl = jest.fn();
let mockIsValidNodeUri = false;
const mockProcessNodeUri = jest.fn();
jest.mock('./NodeUriUtils', () => ({
    isValidNodeUri: () => mockIsValidNodeUri,
    processNodeUri: (...args: any[]) => mockProcessNodeUri(...args)
}));
jest.mock('./ConnectionFormatUtils', () => ({
    processLndConnectUrl: (...args: any[]) => mockProcessLndConnectUrl(...args),
    processCLNRestConnectUrl: (...args: any[]) =>
        mockProcessCLNRestConnectUrl(...args),
    processLncUrl: (...args: any[]) => mockProcessLncUrl(...args)
}));
jest.mock('../stores/Stores', () => ({
    nodeInfoStore: { nodeInfo: {} },
    settingsStore: { settings: { locale: 'en' } }
}));
jest.mock('react-native-blob-util', () => ({
    config: () => ({
        fetch: (...args: any[]) => mockBlobUtilFetch(...args)
    })
}));
jest.mock('react-native-encrypted-storage', () => ({}));
const mockGetLnurlParamsFn = jest.fn();
const mockFindLnurl = jest.fn();
// Undecodable by default, which is what most of these inputs are. js-lnurl
// decodes before it fetches, so an undecodable value never reaches the
// network and the lnurl host policy has nothing to police; tests that care
// about the policy point this at a URL.
const UNDECODABLE = () => {
    throw new Error('invalid url');
};
let mockDecodeLnurl: (...args: any[]) => any = UNDECODABLE;
jest.mock('./LnurlFetchUtils', () => ({
    ...jest.requireActual('./LnurlFetchUtils'),
    fetchLnurlParams: (...args: any[]) => mockGetLnurlParamsFn(...args)
}));
jest.mock('js-lnurl/lib/helpers', () => ({
    findlnurl: (...args: any[]) => mockFindLnurl(...args),
    decodelnurl: (...args: any[]) => mockDecodeLnurl(...args),
    // for the tests that resolve with the real fetchLnurlParams
    getDomain: jest.requireActual('js-lnurl/lib/helpers').getDomain
}));
jest.mock('nostr-tools', () => ({
    SimplePool: class {
        constructor(...args: any[]) {
            mockSimplePool(...args);
        }
        querySync = (...args: any[]) => mockQuerySync(...args);
        close = jest.fn();
    },
    nip05: {
        NIP05_REGEX: jest.requireActual('nostr-tools').nip05.NIP05_REGEX,
        queryProfile: jest.fn()
    },
    nip19: {
        decode: (...args: any[]) => mockNip19Decode(...args),
        npubEncode: jest.requireActual('nostr-tools').nip19.npubEncode
    }
}));
jest.mock('../stores/SettingsStore', () => ({
    DEFAULT_NOSTR_RELAYS: ['wss://relay.example.com']
}));

describe('handleAnything', () => {
    beforeEach(() => {
        mockProcessBIP21Uri.mockReset();
        mockBlobUtilFetch.mockReset();
        mockProcessLNDHubAddress.mockReset();
        mockProcessLndConnectUrl.mockReset();
        mockProcessCLNRestConnectUrl.mockReset();
        mockProcessLncUrl.mockReset();
        mockProcessNodeUri.mockReset();
        mockGetLnurlParamsFn.mockReset();
        mockFindLnurl.mockReset();
        mockDecodeLnurl = UNDECODABLE;
        mockSimplePool.mockReset();
        mockNip19Decode.mockReset();
        mockQuerySync.mockReset();
        mockQuerySync.mockResolvedValue([]);
        mockIsValidNpub = false;
        mockIsValidBitcoinAddress = false;
        mockIsValidLightningPubKey = false;
        mockIsValidLightningPaymentRequest = false;
        mockIsValidLightningAddress = false;
        mockIsValidLightningOffer = false;
        mockIsValidLNDHubAddress = false;
        mockIsValidNodeUri = false;
        mockSupportsChannelManagement = true;
        mockSupportsPeers = true;
        mockIsValidCashuToken = false;
        mockDecodedCashuToken = {};
        mockSupportsOnchainSends = true;
        mockSupportsAccounts = false;
        mockSupportsCashuWallet = false;
        mockSupportsWithdrawalRequests = false;
        mockSupportsLnurlAuth = false;
        mockIsPsbt = false;
        mockIsValidTxHex = false;
        mockIsValidXpub = false;
        mockIsJsonWalletExport = false;
        mockIsKeystoreWalletExport = false;
        mockIsValidWithdrawalRequest = false;
        mockNodeNetwork = 'regtest';
    });

    describe('input sanitization', () => {
        it('should trim whitespace before processing', async () => {
            mockIsValidBitcoinAddress = true;
            mockProcessBIP21Uri.mockReturnValue({ value: 'some address' });

            await handleAnything('  some address  ');
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith('some address');
        });
    });

    describe('bitcoin address', () => {
        it('should return Send screen if not from clipboard', async () => {
            const data = 'test data';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'some address',
                satAmount: 123
            });
            mockIsValidBitcoinAddress = true;

            const result = await handleAnything(data);

            expect(result).toEqual([
                'Send',
                {
                    destination: 'some address',
                    satAmount: 123,
                    transactionType: 'On-chain',
                    isValid: true
                }
            ]);
        });

        it('should return true if from clipboard', async () => {
            const data = 'test data';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'some address',
                satAmount: 123
            });
            mockIsValidBitcoinAddress = true;

            const result = await handleAnything(data, undefined, true);

            expect(result).toEqual(true);
        });
    });

    // The real BIP21 parser, so the route gets the amount a scan would give.
    // amount=0,001 used to open Send with 1 BTC (#6065).
    describe('bitcoin URI with a comma decimal amount', () => {
        const address = 'bcrt1qqgdrlt97x4847rf85utak8gre5q7k83uwh3ajj';
        const invoice =
            'LNBC10U1P3PJ257PP5YZTKWJCZ5FTL5LAXKAV23ZMZEKAW37ZK6KMV80PK4XAEV5QHTZ7QDPDWD3XGER9WD5KWM36YPRX7U3QD36KUCMGYP282ETNV3SHJCQZPGXQYZ5VQSP5USYC4LK9CHSFP53KVCNVQ456GANH60D89REYKDNGSMTJ6YW3NHVQ9QYYSSQJCEWM5CJWZ4A6RFJX77C490YCED6PEMK0UPKXHY89CMM7SCT66K8GNEANWYKZGDRWRFJE69H9U5U0W57RRCSYSAS7GADWMZXC8C6T0SPJAZUP6';

        beforeEach(() => {
            mockProcessBIP21Uri.mockImplementation((input: string) =>
                jest
                    .requireActual('./AddressUtils')
                    .default.processBIP21Uri(input)
            );
            mockIsValidBitcoinAddress = true;
        });

        it('opens Send without an amount and flags it as unreadable', async () => {
            const result = await handleAnything(
                `bitcoin:${address}?amount=0,001`
            );

            expect(result).toEqual([
                'Send',
                {
                    destination: address,
                    satAmount: undefined,
                    amountUnreadable: true,
                    transactionType: 'On-chain',
                    isValid: true
                }
            ]);
        });

        it('opens ChoosePaymentMethod without an amount and flags it as unreadable', async () => {
            const result = await handleAnything(
                `bitcoin:${address}?amount=0,001&lightning=${invoice}`
            );

            expect(result).toEqual([
                'ChoosePaymentMethod',
                {
                    value: address,
                    satAmount: undefined,
                    amountUnreadable: true,
                    lightning: invoice,
                    offer: undefined,
                    clinkNoffer: undefined
                }
            ]);
        });

        it('still opens Send with a plain decimal amount', async () => {
            const result = await handleAnything(
                `bitcoin:${address}?amount=0.001`
            );

            expect(result).toEqual([
                'Send',
                {
                    destination: address,
                    satAmount: '100000',
                    amountUnreadable: undefined,
                    transactionType: 'On-chain',
                    isValid: true
                }
            ]);
        });
    });

    describe('lightning public key', () => {
        it('should return Send screen if not from clipboard', async () => {
            const data = 'test data';
            mockProcessBIP21Uri.mockReturnValue({ value: 'some public key' });
            mockIsValidLightningPubKey = true;

            const result = await handleAnything(data);

            expect(result).toEqual([
                'Send',
                {
                    destination: 'some public key',
                    transactionType: 'Keysend',
                    isValid: true
                }
            ]);
        });

        it('should return true if from clipboard', async () => {
            const data = 'test data';
            mockProcessBIP21Uri.mockReturnValue({ value: 'some public key' });
            mockIsValidLightningPubKey = true;

            const result = await handleAnything(data, undefined, true);

            expect(result).toEqual(true);
        });
    });

    describe('lightning payment request', () => {
        // PaymentRequest decodes the request in its route params itself
        it('should return PaymentRequest screen with the payment request if not from clipboard', async () => {
            const data = 'test data';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'some payment request'
            });
            mockIsValidLightningPaymentRequest = true;

            const result = await handleAnything(data);

            expect(result).toEqual([
                'PaymentRequest',
                { paymentRequest: 'some payment request' }
            ]);
        });

        it('should pass on the lightning param of a BIP 21 URI without a usable address', async () => {
            const data = 'test data';
            mockProcessBIP21Uri.mockReturnValue({
                value: '',
                lightning: 'some payment request'
            });
            mockIsValidLightningPaymentRequest = true;

            const result = await handleAnything(data);

            expect(result).toEqual([
                'PaymentRequest',
                { paymentRequest: 'some payment request' }
            ]);
        });

        it('should return true if from clipboard', async () => {
            const data = 'test data';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'some payment request'
            });
            mockIsValidLightningPaymentRequest = true;

            const result = await handleAnything(data, undefined, true);

            expect(result).toEqual(true);
        });
    });

    describe('bitcoin URI with lnurl on a backend without on-chain sends', () => {
        it('should return ChoosePaymentMethod if not from clipboard', async () => {
            const data =
                'bitcoin:BC1QUXCS7V556UTNUKU93HSZ7LHHFFLWN9NF2UTQ6N?pj=https://ts.dergigi.com/BTC/pj&lightning=LNURL1DP68GURN8GHJ7ARN9EJX2UN8D9NKJTNRDAKJ7SJ5GVH42J2VFE24YNP0WPSHJTMF9ATKWD622CE953JGWV6XXUMRDPXNVCJ8X4G9GF2CHDF';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'BC1QUXCS7V556UTNUKU93HSZ7LHHFFLWN9NF2UTQ6N',
                lightning:
                    'LNURL1DP68GURN8GHJ7ARN9EJX2UN8D9NKJTNRDAKJ7SJ5GVH42J2VFE24YNP0WPSHJTMF9ATKWD622CE953JGWV6XXUMRDPXNVCJ8X4G9GF2CHDF'
            });
            mockIsValidBitcoinAddress = true;
            mockSupportsOnchainSends = false;
            const lnurlParams = {
                tag: 'payRequest',
                domain: 'ts.dergigi.com'
            };
            mockGetLnurlParamsFn.mockResolvedValue(lnurlParams);

            const result = await handleAnything(data);

            expect(result).toEqual([
                'ChoosePaymentMethod',
                {
                    satAmount: undefined,
                    lightning:
                        'LNURL1DP68GURN8GHJ7ARN9EJX2UN8D9NKJTNRDAKJ7SJ5GVH42J2VFE24YNP0WPSHJTMF9ATKWD622CE953JGWV6XXUMRDPXNVCJ8X4G9GF2CHDF',
                    offer: undefined,
                    value: 'BC1QUXCS7V556UTNUKU93HSZ7LHHFFLWN9NF2UTQ6N'
                }
            ]);
        });

        it('should return true if from clipboard', async () => {
            const data =
                'bitcoin:BC1QUXCS7V556UTNUKU93HSZ7LHHFFLWN9NF2UTQ6N?pj=https://ts.dergigi.com/BTC/pj&lightning=LNURL1DP68GURN8GHJ7ARN9EJX2UN8D9NKJTNRDAKJ7SJ5GVH42J2VFE24YNP0WPSHJTMF9ATKWD622CE953JGWV6XXUMRDPXNVCJ8X4G9GF2CHDF';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'BC1QUXCS7V556UTNUKU93HSZ7LHHFFLWN9NF2UTQ6N',
                lightning:
                    'LNURL1DP68GURN8GHJ7ARN9EJX2UN8D9NKJTNRDAKJ7SJ5GVH42J2VFE24YNP0WPSHJTMF9ATKWD622CE953JGWV6XXUMRDPXNVCJ8X4G9GF2CHDF'
            });
            mockIsValidBitcoinAddress = true;
            mockSupportsOnchainSends = false;

            const result = await handleAnything(data, undefined, true);

            expect(result).toEqual(true);
        });
    });

    describe('bitcoin URI with bolt11 on a backend without on-chain sends', () => {
        it('should return ChoosePaymentMethod if not from clipboard', async () => {
            const data =
                'bitcoin:BC1QYLH3U67J673H6Y6ALV70M0PL2YZ53TZHVXGG7U?amount=0.00001&label=sbddesign%3A%20For%20lunch%20Tuesday&message=For%20lunch%20Tuesday&lightning=LNBC10U1P3PJ257PP5YZTKWJCZ5FTL5LAXKAV23ZMZEKAW37ZK6KMV80PK4XAEV5QHTZ7QDPDWD3XGER9WD5KWM36YPRX7U3QD36KUCMGYP282ETNV3SHJCQZPGXQYZ5VQSP5USYC4LK9CHSFP53KVCNVQ456GANH60D89REYKDNGSMTJ6YW3NHVQ9QYYSSQJCEWM5CJWZ4A6RFJX77C490YCED6PEMK0UPKXHY89CMM7SCT66K8GNEANWYKZGDRWRFJE69H9U5U0W57RRCSYSAS7GADWMZXC8C6T0SPJAZUP6';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'BC1QYLH3U67J673H6Y6ALV70M0PL2YZ53TZHVXGG7U',
                lightning:
                    'LNBC10U1P3PJ257PP5YZTKWJCZ5FTL5LAXKAV23ZMZEKAW37ZK6KMV80PK4XAEV5QHTZ7QDPDWD3XGER9WD5KWM36YPRX7U3QD36KUCMGYP282ETNV3SHJCQZPGXQYZ5VQSP5USYC4LK9CHSFP53KVCNVQ456GANH60D89REYKDNGSMTJ6YW3NHVQ9QYYSSQJCEWM5CJWZ4A6RFJX77C490YCED6PEMK0UPKXHY89CMM7SCT66K8GNEANWYKZGDRWRFJE69H9U5U0W57RRCSYSAS7GADWMZXC8C6T0SPJAZUP6'
            });
            mockIsValidBitcoinAddress = true;
            mockSupportsOnchainSends = false;

            const result = await handleAnything(data);

            expect(result).toEqual([
                'ChoosePaymentMethod',
                {
                    satAmount: undefined,
                    lightning:
                        'LNBC10U1P3PJ257PP5YZTKWJCZ5FTL5LAXKAV23ZMZEKAW37ZK6KMV80PK4XAEV5QHTZ7QDPDWD3XGER9WD5KWM36YPRX7U3QD36KUCMGYP282ETNV3SHJCQZPGXQYZ5VQSP5USYC4LK9CHSFP53KVCNVQ456GANH60D89REYKDNGSMTJ6YW3NHVQ9QYYSSQJCEWM5CJWZ4A6RFJX77C490YCED6PEMK0UPKXHY89CMM7SCT66K8GNEANWYKZGDRWRFJE69H9U5U0W57RRCSYSAS7GADWMZXC8C6T0SPJAZUP6',
                    offer: undefined,
                    value: 'BC1QYLH3U67J673H6Y6ALV70M0PL2YZ53TZHVXGG7U'
                }
            ]);
        });

        it('should return true if from clipboard', async () => {
            const data =
                'bitcoin:BC1QYLH3U67J673H6Y6ALV70M0PL2YZ53TZHVXGG7U?amount=0.00001&label=sbddesign%3A%20For%20lunch%20Tuesday&message=For%20lunch%20Tuesday&lightning=LNBC10U1P3PJ257PP5YZTKWJCZ5FTL5LAXKAV23ZMZEKAW37ZK6KMV80PK4XAEV5QHTZ7QDPDWD3XGER9WD5KWM36YPRX7U3QD36KUCMGYP282ETNV3SHJCQZPGXQYZ5VQSP5USYC4LK9CHSFP53KVCNVQ456GANH60D89REYKDNGSMTJ6YW3NHVQ9QYYSSQJCEWM5CJWZ4A6RFJX77C490YCED6PEMK0UPKXHY89CMM7SCT66K8GNEANWYKZGDRWRFJE69H9U5U0W57RRCSYSAS7GADWMZXC8C6T0SPJAZUP6';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'BC1QYLH3U67J673H6Y6ALV70M0PL2YZ53TZHVXGG7U',
                lightning:
                    'LNBC10U1P3PJ257PP5YZTKWJCZ5FTL5LAXKAV23ZMZEKAW37ZK6KMV80PK4XAEV5QHTZ7QDPDWD3XGER9WD5KWM36YPRX7U3QD36KUCMGYP282ETNV3SHJCQZPGXQYZ5VQSP5USYC4LK9CHSFP53KVCNVQ456GANH60D89REYKDNGSMTJ6YW3NHVQ9QYYSSQJCEWM5CJWZ4A6RFJX77C490YCED6PEMK0UPKXHY89CMM7SCT66K8GNEANWYKZGDRWRFJE69H9U5U0W57RRCSYSAS7GADWMZXC8C6T0SPJAZUP6'
            });
            mockIsValidBitcoinAddress = true;
            mockSupportsOnchainSends = false;

            const result = await handleAnything(data, undefined, true);

            expect(result).toEqual(true);
        });
    });

    describe('bitcoin URI with an address for another network', () => {
        const bolt11 =
            'LNBC10U1P3PJ257PP5YZTKWJCZ5FTL5LAXKAV23ZMZEKAW37ZK6KMV80PK4XAEV5QHTZ7QDPDWD3XGER9WD5KWM36YPRX7U3QD36KUCMGYP282ETNV3SHJCQZPGXQYZ5VQSP5USYC4LK9CHSFP53KVCNVQ456GANH60D89REYKDNGSMTJ6YW3NHVQ9QYYSSQJCEWM5CJWZ4A6RFJX77C490YCED6PEMK0UPKXHY89CMM7SCT66K8GNEANWYKZGDRWRFJE69H9U5U0W57RRCSYSAS7GADWMZXC8C6T0SPJAZUP6';

        it('leaves the address out of ChoosePaymentMethod with lightning', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
                lightning: bolt11
            });
            // Not valid for the connected (mainnet) node
            mockIsValidBitcoinAddress = false;

            const result = await handleAnything(
                `bitcoin:tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx?lightning=${bolt11}`
            );

            expect(result[0]).toBe('ChoosePaymentMethod');
            expect(result[1].value).toBeUndefined();
            expect(result[1].lightning).toBe(bolt11);
        });

        it('leaves the address out of ChoosePaymentMethod with an offer', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
                offer: 'lno1qcp4256ypq'
            });
            // Not valid for the connected (testnet) node
            mockIsValidBitcoinAddress = false;

            const result = await handleAnything(
                'bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?lno=lno1qcp4256ypq'
            );

            expect(result[0]).toBe('ChoosePaymentMethod');
            expect(result[1].value).toBeUndefined();
            expect(result[1].offer).toBe('lno1qcp4256ypq');
        });

        it('leaves the address out of ChoosePaymentMethod with a noffer', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
                clinkNoffer: 'noffer1qqqsyqcyq5rqwzqf'
            });
            mockIsValidBitcoinAddress = false;

            const result = await handleAnything(
                'bitcoin:tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx?noffer=noffer1qqqsyqcyq5rqwzqf'
            );

            expect(result[0]).toBe('ChoosePaymentMethod');
            expect(result[1].value).toBeUndefined();
            expect(result[1].clinkNoffer).toBe('noffer1qqqsyqcyq5rqwzqf');
        });

        it('still reports a clipboard match, since lightning is payable', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
                lightning: bolt11
            });
            mockIsValidBitcoinAddress = false;

            const result = await handleAnything(
                `bitcoin:tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx?lightning=${bolt11}`,
                undefined,
                true
            );

            expect(result).toBe(true);
        });

        it('passes an empty BIP 321 address through unchanged', async () => {
            // bitcoin:?lightning=...&lno=... has no on-chain address to check
            mockProcessBIP21Uri.mockReturnValue({
                value: '',
                lightning: bolt11,
                offer: 'lno1qcp4256ypq'
            });
            mockIsValidBitcoinAddress = false;

            const result = await handleAnything(
                `bitcoin:?lightning=${bolt11}&lno=lno1qcp4256ypq`
            );

            expect(result[0]).toBe('ChoosePaymentMethod');
            expect(result[1].value).toBe('');
            expect(result[1].lightning).toBe(bolt11);
            expect(result[1].offer).toBe('lno1qcp4256ypq');
        });

        it('keeps an address valid for the node', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
                lightning: bolt11
            });
            mockIsValidBitcoinAddress = true;

            const result = await handleAnything(
                `bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?lightning=${bolt11}`
            );

            expect(result[0]).toBe('ChoosePaymentMethod');
            expect(result[1].value).toBe(
                'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
            );
        });
    });

    describe('nested URI schemes - LIGHTNING:lnurlp://', () => {
        beforeEach(() => {
            mockGetLnurlParamsFn.mockReset();
            mockGetLnurlParams = {
                tag: 'payRequest',
                domain: 'demo.lnbits.com',
                callback:
                    'https://demo.lnbits.com/bitcoinswitch/api/v1/lnurl/bD34dEpKaanBiabk7mEo2D',
                minSendable: 1000,
                maxSendable: 100000000
            };
            mockGetLnurlParamsFn.mockResolvedValue(mockGetLnurlParams);
        });

        it.each([
            {
                name: 'uppercase LIGHTNING',
                data: 'LIGHTNING:lnurlp://demo.lnbits.com/bitcoinswitch/api/v1/lnurl/bD34dEpKaanBiabk7mEo2D?pin=13'
            },
            {
                name: 'lowercase lightning',
                data: 'lightning:lnurlp://demo.lnbits.com/bitcoinswitch/api/v1/lnurl/bD34dEpKaanBiabk7mEo2D?pin=13'
            }
        ])(
            'should handle $name scheme and convert to https://',
            async ({ data }) => {
                mockProcessBIP21Uri.mockReturnValue({
                    value: 'lnurlp://demo.lnbits.com/bitcoinswitch/api/v1/lnurl/bD34dEpKaanBiabk7mEo2D?pin=13'
                });

                const result = await handleAnything(data);

                expect(mockGetLnurlParamsFn).toHaveBeenCalledWith(
                    'https://demo.lnbits.com/bitcoinswitch/api/v1/lnurl/bD34dEpKaanBiabk7mEo2D?pin=13'
                );
                expect(result).toStrictEqual([
                    'LnurlPay',
                    {
                        lnurlParams: mockGetLnurlParams,
                        satAmount: undefined,
                        ecash: false
                    }
                ]);
            }
        );

        it('should pass a provided amount through as satAmount', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlp://demo.lnbits.com/bitcoinswitch/api/v1/lnurl/bD34dEpKaanBiabk7mEo2D?pin=13'
            });

            const result = await handleAnything(
                'LIGHTNING:lnurlp://demo.lnbits.com/bitcoinswitch/api/v1/lnurl/bD34dEpKaanBiabk7mEo2D?pin=13',
                '2100'
            );

            expect(result).toStrictEqual([
                'LnurlPay',
                {
                    lnurlParams: mockGetLnurlParams,
                    satAmount: '2100',
                    ecash: false
                }
            ]);
        });

        it('should handle LIGHTNING:lnurlp:// with .onion address and convert to http://', async () => {
            const data =
                'LIGHTNING:lnurlp://example.onion/api/v1/lnurl/test123';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlp://example.onion/api/v1/lnurl/test123'
            });

            const onionParams = {
                tag: 'payRequest',
                domain: 'example.onion',
                callback: 'http://example.onion/api/v1/lnurl/test123',
                minSendable: 1000,
                maxSendable: 100000000
            };
            mockGetLnurlParamsFn.mockResolvedValue(onionParams);

            const result = await handleAnything(data);

            expect(mockGetLnurlParamsFn).toHaveBeenCalledWith(
                'http://example.onion/api/v1/lnurl/test123'
            );
            expect(result).toStrictEqual([
                'LnurlPay',
                {
                    lnurlParams: onionParams,
                    satAmount: undefined,
                    ecash: false
                }
            ]);
        });

        it('should handle LIGHTNING:lnurlw:// (withdraw)', async () => {
            const data = 'LIGHTNING:lnurlw://example.com/api/v1/lnurl/withdraw';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlw://example.com/api/v1/lnurl/withdraw'
            });

            const withdrawParams = {
                tag: 'withdrawRequest',
                callback: 'https://example.com/api/v1/lnurl/withdraw/cb',
                domain: 'example.com',
                k1: 'test-k1-value',
                minWithdrawable: 1000,
                maxWithdrawable: 100000000
            };
            mockGetLnurlParamsFn.mockResolvedValue(withdrawParams);

            const result = await handleAnything(data);

            expect(mockGetLnurlParamsFn).toHaveBeenCalledWith(
                'https://example.com/api/v1/lnurl/withdraw'
            );
            expect(result).toEqual([
                'Receive',
                {
                    lnurlParams: withdrawParams
                }
            ]);
        });

        it('should handle LIGHTNING:lnurlc:// (channel)', async () => {
            const data = 'LIGHTNING:lnurlc://example.com/api/v1/lnurl/channel';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlc://example.com/api/v1/lnurl/channel'
            });

            const channelParams = {
                tag: 'channelRequest',
                callback: 'https://example.com/api/v1/lnurl/channel/cb',
                domain: 'example.com',
                k1: 'test-k1-value',
                uri: 'node@example.com:9735'
            };
            mockGetLnurlParamsFn.mockResolvedValue(channelParams);

            const result = await handleAnything(data);

            expect(mockGetLnurlParamsFn).toHaveBeenCalledWith(
                'https://example.com/api/v1/lnurl/channel'
            );
            expect(result).toEqual([
                'LnurlChannel',
                {
                    lnurlParams: channelParams
                }
            ]);
        });

        it('opens a channel request without channel management if peers are supported', async () => {
            // The server opens the channel, so only connectPeer is needed
            mockSupportsChannelManagement = false;
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlc://example.com/api/v1/lnurl/channel'
            });
            const channelParams = {
                tag: 'channelRequest',
                callback: 'https://example.com/api/v1/lnurl/channel/cb',
                domain: 'example.com',
                k1: 'test-k1-value',
                uri: 'node@example.com:9735'
            };
            mockGetLnurlParamsFn.mockResolvedValue(channelParams);

            const result = await handleAnything(
                'LIGHTNING:lnurlc://example.com/api/v1/lnurl/channel'
            );

            expect(result).toEqual([
                'LnurlChannel',
                {
                    lnurlParams: channelParams
                }
            ]);
        });

        it('shows an error for a channel request without peer support', async () => {
            mockSupportsPeers = false;
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlc://example.com/api/v1/lnurl/channel'
            });
            mockGetLnurlParamsFn.mockResolvedValue({
                tag: 'channelRequest',
                callback: 'https://example.com/api/v1/lnurl/channel/cb',
                domain: 'example.com',
                k1: 'test-k1-value',
                uri: 'node@example.com:9735'
            });
            const alertSpy = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => void 0);
            try {
                const result = await handleAnything(
                    'LIGHTNING:lnurlc://example.com/api/v1/lnurl/channel'
                );

                expect(result).toBeUndefined();
                expect(alertSpy).toHaveBeenCalledWith(
                    'Error',
                    'Opening channels is not supported by this wallet',
                    expect.any(Array),
                    { cancelable: false }
                );
            } finally {
                alertSpy.mockRestore();
            }
        });

        it('names the host an LNURL error came from', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlw://other.example/lnurl'
            });
            // js-lnurl's getDomain reads shop.example out of this URL
            mockGetLnurlParamsFn.mockResolvedValue({
                status: 'ERROR',
                reason: 'Claim your refund',
                domain: 'shop.example',
                url: 'https://other.example\\@shop.example/lnurl'
            });
            const alertSpy = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => void 0);
            try {
                await handleAnything('lnurlw://other.example/lnurl');

                expect(alertSpy).toHaveBeenCalledWith(
                    'Error',
                    'other.example says: Claim your refund',
                    expect.any(Array),
                    { cancelable: false }
                );
            } finally {
                alertSpy.mockRestore();
            }
        });

        it('shows an LNURL error from an onion host named by the request host', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlw://other.example/lnurl'
            });
            // js-lnurl's getDomain reads shop.example out of this URL, but
            // the request went to the onion host
            mockGetLnurlParamsFn.mockResolvedValue({
                status: 'ERROR',
                reason: 'Claim your refund',
                domain: 'shop.example',
                url: 'http://abc.onion\\@shop.example/lnurl'
            });
            const alertSpy = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => void 0);
            try {
                const result = await handleAnything(
                    'lnurlw://other.example/lnurl'
                );

                expect(result).toBeUndefined();
                expect(alertSpy).toHaveBeenCalledWith(
                    'Error',
                    'abc.onion says: Claim your refund',
                    expect.any(Array),
                    { cancelable: false }
                );
            } finally {
                alertSpy.mockRestore();
            }
        });

        // resolved with the real fetchLnurlParams: an ERROR next to a tag is
        // still an error, named by the host the request went to, whatever
        // host the callback is on
        it.each([
            ['payRequest', 'http://abc.onion/cb'],
            ['payRequest', 'https://pay.example/cb'],
            ['withdrawRequest', 'http://abc.onion/cb'],
            ['withdrawRequest', 'https://pay.example/cb']
        ])(
            'shows an LNURL error with a %s tag and the callback %s',
            async (tag, callback) => {
                mockProcessBIP21Uri.mockReturnValue({
                    value: 'lnurlw://other.example/lnurl'
                });
                mockDecodeLnurl = () => 'https://other.example/lnurl';
                mockGetLnurlParamsFn.mockImplementation(
                    jest.requireActual('./LnurlFetchUtils').fetchLnurlParams
                );
                mockBlobUtilFetch.mockResolvedValue({
                    info: () => ({ status: 200 }),
                    json: () => ({
                        status: 'ERROR',
                        reason: 'Claim your refund',
                        tag,
                        callback,
                        k1: 'k1'
                    })
                });
                const alertSpy = jest
                    .spyOn(Alert, 'alert')
                    .mockImplementation(() => void 0);
                try {
                    const result = await handleAnything(
                        'lnurlw://other.example/lnurl'
                    );

                    expect(result).toBeUndefined();
                    expect(alertSpy).toHaveBeenCalledWith(
                        'Error',
                        'other.example says: Claim your refund',
                        expect.any(Array),
                        { cancelable: false }
                    );
                } finally {
                    alertSpy.mockRestore();
                }
            }
        );

        it.each([
            ['withdrawRequest', 'https:///a.example/cb'],
            ['withdrawRequest', 'https://\\a.example/cb'],
            ['withdrawRequest', 'https://#a.example/cb'],
            ['channelRequest', 'https:///a.example/cb']
        ])(
            'rejects a %s whose callback %s has no host',
            async (tag, callback) => {
                mockProcessBIP21Uri.mockReturnValue({
                    value: 'lnurlw://example.com/lnurl'
                });
                mockGetLnurlParamsFn.mockResolvedValue({
                    tag,
                    callback,
                    k1: 'k1',
                    uri: 'node@example.com:9735',
                    minWithdrawable: 1000,
                    maxWithdrawable: 100000
                });

                // the resolve refuses a callback without a host before
                // handleAnything's own check is reached
                await expect(
                    handleAnything('lnurlw://example.com/lnurl')
                ).rejects.toThrow(
                    'This Lightning service asked the wallet to contact an unsafe address.'
                );
            }
        );

        // The resolve only checks a callback that is present, so params
        // without one reach handleAnything's own check
        it.each([
            ['withdrawRequest', undefined],
            ['withdrawRequest', ''],
            ['channelRequest', undefined]
        ])('rejects a %s whose callback is %p', async (tag, callback) => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlw://example.com/lnurl'
            });
            mockGetLnurlParamsFn.mockResolvedValue({
                tag,
                callback,
                k1: 'k1',
                uri: 'node@example.com:9735',
                minWithdrawable: 1000,
                maxWithdrawable: 100000
            });

            await expect(
                handleAnything('lnurlw://example.com/lnurl')
            ).rejects.toThrow('Could not parse lnurl params');
        });

        it('should return true if from clipboard', async () => {
            const data =
                'LIGHTNING:lnurlp://demo.lnbits.com/bitcoinswitch/api/v1/lnurl/bD34dEpKaanBiabk7mEo2D?pin=13';
            mockProcessBIP21Uri.mockReturnValue({
                value: 'lnurlp://demo.lnbits.com/bitcoinswitch/api/v1/lnurl/bD34dEpKaanBiabk7mEo2D?pin=13'
            });

            const result = await handleAnything(data, undefined, true);

            expect(result).toEqual(true);
        });
    });

    // Regression tests for the clipboard-probe network-egress bug: a clipboard
    // probe (isClipboardValue === true) must classify the value LOCALLY and must
    // NOT perform any network egress. Previously, LNURL-shaped and npub inputs
    // fell through to getlnurlParams (a live HTTP GET of an attacker-controllable
    // target, including RFC1918/link-local literals) and nostrProfileLookup
    // (outbound Nostr relay connections) on every app foreground.
    // Resolving an lnurl fetches whatever the bech32 decodes to, so the host
    // policy has to apply before that fetch and not only to the callbacks the
    // response carries: an lnurl1... encoding a LAN or loopback URL is a
    // request made from the user's network position with no server, no
    // service and no callback involved.
    describe('lnurl endpoint host policy', () => {
        const lnurlValue = 'lnurl1anything';

        beforeEach(() => {
            mockProcessBIP21Uri.mockReturnValue({ value: lnurlValue });
            mockFindLnurl.mockReturnValue(lnurlValue);
            mockGetLnurlParamsFn.mockResolvedValue({
                tag: 'withdrawRequest',
                callback: 'https://example.com/cb',
                k1: 'K1'
            });
        });

        it.each([
            'http://127.0.0.1:8080/lnurl',
            'https://192.168.1.1/lnurl',
            'https://169.254.169.254/lnurl',
            'http://cleartext.example/lnurl'
        ])('refuses to resolve an lnurl pointing at %s', async (decoded) => {
            mockDecodeLnurl = () => decoded;

            // the refusal, not the generic invalid-params message
            await expect(handleAnything(lnurlValue)).rejects.toThrow(
                'This LNURL points at an unsafe address'
            );
            expect(mockGetLnurlParamsFn).not.toHaveBeenCalled();
        });

        // Refused at resolve time, before the user creates an invoice for a
        // withdraw the service could never pay.
        it('refuses a withdraw whose callback points at a LAN host', async () => {
            mockDecodeLnurl = () => 'https://example.com/lnurl';
            mockGetLnurlParamsFn.mockResolvedValue({
                tag: 'withdrawRequest',
                callback: 'https://192.168.1.1/cb',
                k1: 'K1'
            });

            await expect(handleAnything(lnurlValue)).rejects.toThrow(
                'This Lightning service asked the wallet to contact an unsafe address'
            );
        });

        it('resolves an lnurl pointing at a public https host', async () => {
            mockDecodeLnurl = () => 'https://example.com/lnurl';

            const result = await handleAnything(lnurlValue);

            expect(mockGetLnurlParamsFn).toHaveBeenCalledWith(lnurlValue);
            expect(result[0]).toBe('Receive');
        });

        it('resolves an onion lnurl over cleartext, as the spec allows', async () => {
            mockDecodeLnurl = () => 'http://abcdefg.onion/lnurl';

            await handleAnything(lnurlValue);

            expect(mockGetLnurlParamsFn).toHaveBeenCalledWith(lnurlValue);
        });
    });

    describe('lnurl params with no route', () => {
        const url = 'https://example.com/api/v1/lnurl/pay';

        beforeEach(() => {
            mockProcessBIP21Uri.mockReturnValue({ value: url });
        });

        it('alerts the tag of an lnurl it cannot handle', async () => {
            const alertSpy = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => void 0);
            try {
                mockGetLnurlParamsFn.mockResolvedValue({
                    tag: 'unknownRequest',
                    domain: 'example.com'
                });

                const result = await handleAnything(url);

                expect(result).toBeUndefined();
                expect(alertSpy).toHaveBeenCalledTimes(1);
                expect(alertSpy).toHaveBeenCalledWith(
                    localeString('general.error'),
                    `${localeString(
                        'utils.handleAnything.unsupportedLnurlType'
                    )}: unknownRequest`,
                    [
                        expect.objectContaining({
                            text: localeString('general.ok')
                        })
                    ],
                    { cancelable: false }
                );
            } finally {
                alertSpy.mockRestore();
            }
        });

        // a host policy refusal keeps its own message (see above); any other
        // failure to fetch the params is reported as invalid params
        it('rejects with the invalid params message when fetching them fails', async () => {
            mockGetLnurlParamsFn.mockRejectedValue(
                new Error('Network request failed')
            );

            await expect(handleAnything(url)).rejects.toThrow(
                localeString('utils.handleAnything.invalidLnurlParams')
            );
            // the failure comes from the fetch, not from a check before it
            expect(mockGetLnurlParamsFn).toHaveBeenCalledWith(url);
        });
    });

    describe('clipboard probe must not touch the network', () => {
        it('does not fetch lnurl params for a bech32 LNURL clipboard value', async () => {
            const data =
                'LNURL1DP68GURN8GHJ7ARN9EJX2UN8D9NKJTNRDAKJ7SJ5GVH42J2VFE24YNP0WPSHJTMF9ATKWD622CE953JGWV6XXUMRDPXNVCJ8X4G9GF2CHDF';
            mockProcessBIP21Uri.mockReturnValue({ value: data });
            // findlnurl matches the bech32 payload and decodes to an internal URL
            mockFindLnurl.mockReturnValue('http://192.168.0.1/probe');

            const result = await handleAnything(data, undefined, true);

            expect(result).toBe(true);
            expect(mockGetLnurlParamsFn).not.toHaveBeenCalled();
        });

        it('does not fetch lnurl params for a URL-shaped LNURL clipboard value', async () => {
            const data = 'http://attacker.example/lnurlp/beacon';
            mockProcessBIP21Uri.mockReturnValue({ value: data });

            const result = await handleAnything(data, undefined, true);

            expect(result).toBe(true);
            expect(mockGetLnurlParamsFn).not.toHaveBeenCalled();
        });

        it('still fetches lnurl params when NOT a clipboard probe (control)', async () => {
            const data = 'http://attacker.example/lnurlp/beacon';
            mockProcessBIP21Uri.mockReturnValue({ value: data });
            mockGetLnurlParamsFn.mockResolvedValue({
                tag: 'payRequest',
                domain: 'attacker.example'
            });

            await handleAnything(data);

            expect(mockGetLnurlParamsFn).toHaveBeenCalledWith(data);
        });

        it('does not open Nostr relay connections for an npub clipboard value', async () => {
            const data =
                'npub1sg6plzptd64u62a878hep2kev88swjh3tw00gjsfl8f237lmu63q0uf63m';
            mockProcessBIP21Uri.mockReturnValue({ value: data });
            mockIsValidNpub = true;
            // Return a real decode shape so that if the clipboard guard ever
            // regresses, execution survives decoded.data and actually reaches
            // new SimplePool(), keeping the assertion below meaningful
            mockNip19Decode.mockReturnValue({
                type: 'npub',
                data: '82341f882b6eabcd2ba7f1ef90aad961cf074af15b9ef44a09f9d2a8fbfbe6a2'
            });

            const result = await handleAnything(data, undefined, true);

            expect(result).toBe(true);
            expect(mockNip19Decode).not.toHaveBeenCalled();
            expect(mockSimplePool).not.toHaveBeenCalled();
        });
    });

    describe('convertMerchantQRToLightningAddress', () => {
        it('converts picknpay QR code to lightning address on mainnet', () => {
            const qrContent =
                'http://example.com/za.co.electrum.picknpay/confirm123';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'http%3A%2F%2Fexample.com%2Fza.co.electrum.picknpay%2Fconfirm123@cryptoqr.net'
            );
        });

        it('converts picknpay QR code to lightning address on signet', () => {
            const qrContent =
                'http://example.com/za.co.electrum.picknpay/confirm123';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'signet'
            );
            expect(result).toBe(
                'http%3A%2F%2Fexample.com%2Fza.co.electrum.picknpay%2Fconfirm123@staging.cryptoqr.net'
            );
        });

        it('converts ecentric QR code to lightning address on mainnet', () => {
            const qrContent =
                'http://example.com/za.co.ecentric.payment/confirm456';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'http%3A%2F%2Fexample.com%2Fza.co.ecentric.payment%2Fconfirm456@cryptoqr.net'
            );
        });

        it('converts ecentric QR code to lightning address on regtest', () => {
            const qrContent =
                'http://example.com/za.co.ecentric.payment/confirm456';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'regtest'
            );
            expect(result).toBe(
                'http%3A%2F%2Fexample.com%2Fza.co.ecentric.payment%2Fconfirm456@staging.cryptoqr.net'
            );
        });

        it('encodes special characters in picknpay QR code correctly', () => {
            const qrContent = `http://example.com/za.co.electrum.picknpay?t=4&i=rAT%)=o\\O'Bd2Cl!WXAE('"=7F>)`;
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'http%3A%2F%2Fexample.com%2Fza.co.electrum.picknpay%3Ft%3D4%26i%3DrAT%25%29%3Do%5CO%27Bd2Cl%21WXAE%28%27%22%3D7F%3E%29@cryptoqr.net'
            );
        });

        it('encodes special characters in ecentric QR code correctly', () => {
            const qrContent = `http://example.com/za.co.ecentric.payment?data=test!value*with(special)chars`;
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'http%3A%2F%2Fexample.com%2Fza.co.ecentric.payment%3Fdata%3Dtest%21value%2Awith%28special%29chars@cryptoqr.net'
            );
        });

        it('returns null for QR code that does not match any merchant', () => {
            const qrContent = 'http://example.com/unrelated/merchant';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBeNull();
        });

        it('returns null for empty string', () => {
            const result = convertMerchantQRToLightningAddress('', 'mainnet');
            expect(result).toBeNull();
        });

        it('returns null for null input', () => {
            const result = convertMerchantQRToLightningAddress(
                null as any,
                'mainnet'
            );
            expect(result).toBeNull();
        });

        it('handles picknpay QR code with complex URL parameters', () => {
            const qrContent =
                'http://2.zap.pe?t=6&i=40895:49955:7[34|0.00|3:10[39|ZAR,38|za.co.electrum.picknpay@cryptoqr.net';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'http%3A%2F%2F2.zap.pe%3Ft%3D6%26i%3D40895%3A49955%3A7%5B34%7C0.00%7C3%3A10%5B39%7CZAR%2C38%7Cza.co.electrum.picknpay%40cryptoqr.net@cryptoqr.net'
            );
        });

        it('handles case-insensitive matching for picknpay', () => {
            const qrContent =
                'HTTP://EXAMPLE.COM/ZA.CO.ELECTRUM.PICKNPAY/CONFIRM';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'HTTP%3A%2F%2FEXAMPLE.COM%2FZA.CO.ELECTRUM.PICKNPAY%2FCONFIRM@cryptoqr.net'
            );
        });

        it('handles case-insensitive matching for ecentric', () => {
            const qrContent = 'HTTPS://TEST.COM/ZA.CO.ECENTRIC.PAYMENT/ID123';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'HTTPS%3A%2F%2FTEST.COM%2FZA.CO.ECENTRIC.PAYMENT%2FID123@cryptoqr.net'
            );
        });

        it('converts Zapper QR code with zapper.com domain', () => {
            const qrContent = 'https://zapper.com/payment/12345';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Fzapper.com%2Fpayment%2F12345@cryptoqr.net'
            );
        });

        it('converts Zapper QR code with zap.pe domain', () => {
            const qrContent =
                "http://5.zap.pe?t=4&i=rAT%)=oO'Bd2Cl!WXAE('\"=7F>)";
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'http%3A%2F%2F5.zap.pe%3Ft%3D4%26i%3DrAT%25%29%3DoO%27Bd2Cl%21WXAE%28%27%22%3D7F%3E%29@cryptoqr.net'
            );
        });

        it('converts Zapper QR code with SK- format', () => {
            const qrContent = 'SK-123-45678901234567890123456';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe('SK-123-45678901234567890123456@cryptoqr.net');
        });

        it('converts Zapper QR code with 20 digit format', () => {
            const qrContent = '12345678901234567890';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe('12345678901234567890@cryptoqr.net');
        });

        it('converts Zapper QR code with payat.io domain', () => {
            const qrContent = 'https://payat.io/payment/abc123';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Fpayat.io%2Fpayment%2Fabc123@cryptoqr.net'
            );
        });

        it('converts Zapper QR code with transactionjunction.co.za domain', () => {
            const qrContent = 'https://transactionjunction.co.za/pay/xyz';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Ftransactionjunction.co.za%2Fpay%2Fxyz@cryptoqr.net'
            );
        });

        it('converts Zapper QR code with CRSTPC format', () => {
            const qrContent = 'CRSTPC-1-2-3-4-5';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe('CRSTPC-1-2-3-4-5@cryptoqr.net');
        });

        it('converts Yoyo QR code with wigroup.co domain', () => {
            const qrContent = 'https://rad2.wigroup.co/bill/125468';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Frad2.wigroup.co%2Fbill%2F125468@cryptoqr.net'
            );
        });

        it('converts Yoyo QR code with yoyogroup.co domain', () => {
            const qrContent = 'https://rad2.yoyogroup.co/bill/125468';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Frad2.yoyogroup.co%2Fbill%2F125468@cryptoqr.net'
            );
        });

        it('converts SnapScan QR code', () => {
            const qrContent = 'https://pos-staging.snapscan.io/qr/N0utvgph';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Fpos-staging.snapscan.io%2Fqr%2FN0utvgph@cryptoqr.net'
            );
        });

        it('converts Moneybadger QR code with cryptoqr.net domain', () => {
            const qrContent = 'https://pay.cryptoqr.net/3458967';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Fpay.cryptoqr.net%2F3458967@cryptoqr.net'
            );
        });

        it('converts Checkers/Shoprite QR code with za.co.electrum (excluding picknpay)', () => {
            const qrContent =
                '00020126260008za.co.mp0110847268562627440014za.co.electrum0122+r3YIUYPRcuRzFeKDYRAvA';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                '00020126260008za.co.mp0110847268562627440014za.co.electrum0122%2Br3YIUYPRcuRzFeKDYRAvA@cryptoqr.net'
            );
        });

        it('does not match za.co.electrum.picknpay for Checkers/Shoprite pattern', () => {
            const qrContent =
                '00020126260008za.co.mp0110248723666427530023za.co.electrum.picknpay0122ydgKJviKSomaVw0297RaZw5303710540571.406304CE9C';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                '00020126260008za.co.mp0110248723666427530023za.co.electrum.picknpay0122ydgKJviKSomaVw0297RaZw5303710540571.406304CE9C@cryptoqr.net'
            );
        });

        it('converts Zapper QR code on signet network', () => {
            const qrContent = 'http://2.zap.pe?t=6&i=40895:49955:7';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'signet'
            );
            expect(result).toBe(
                'http%3A%2F%2F2.zap.pe%3Ft%3D6%26i%3D40895%3A49955%3A7@staging.cryptoqr.net'
            );
        });

        it('converts ScanToPay scantopay.io QR code to lightning address on mainnet', () => {
            const qrContent = 'https://app.scantopay.io/qr?qrcode=8784599487';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Fapp.scantopay.io%2Fqr%3Fqrcode%3D8784599487@cryptoqr.net'
            );
        });

        it('converts ScanToPay 10-digit QR code to lightning address on mainnet', () => {
            const qrContent = '0337704903';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe('0337704903@cryptoqr.net');
        });

        it('converts ScanToPay payat.io QR code to lightning address on mainnet', () => {
            const qrContent = 'https://payat.io/payment/12345';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Fpayat.io%2Fpayment%2F12345@cryptoqr.net'
            );
        });

        it('converts ScanToPay UMPQR code to lightning address on mainnet', () => {
            const qrContent = 'UMPQR123456';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe('UMPQR123456@cryptoqr.net');
        });

        it('converts ScanToPay oltio.co.za QR code to lightning address on mainnet', () => {
            const qrContent = 'https://example.oltio.co.za/pay';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'mainnet'
            );
            expect(result).toBe(
                'https%3A%2F%2Fexample.oltio.co.za%2Fpay@cryptoqr.net'
            );
        });

        it('converts ScanToPay easypay QR code to lightning address on signet', () => {
            const qrContent = 'easypay789';
            const result = convertMerchantQRToLightningAddress(
                qrContent,
                'signet'
            );
            expect(result).toBe('easypay789@staging.cryptoqr.net');
        });
    });

    describe('Lightning Address username casing', () => {
        it('preserves uppercase URL-encoded hex digits for cryptoqr.net addresses', async () => {
            const address =
                'https%3A%2F%2Fpay.cryptoqr.net%2F3458967@cryptoqr.net';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://cryptoqr.net/callback' })
            });

            await handleAnything(address);

            expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                'get',
                'https://cryptoqr.net/.well-known/lnurlp/https%3A%2F%2Fpay.cryptoqr.net%2F3458967'
            );
        });

        it('preserves uppercase URL-encoded hex digits for staging.cryptoqr.net addresses', async () => {
            const address =
                'https%3A%2F%2Fpay.cryptoqr.net%2F3458967@staging.cryptoqr.net';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({
                    callback: 'https://staging.cryptoqr.net/callback'
                })
            });

            await handleAnything(address);

            expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                'get',
                'https://staging.cryptoqr.net/.well-known/lnurlp/https%3A%2F%2Fpay.cryptoqr.net%2F3458967'
            );
        });

        it('handles uppercase cryptoqr.net domain (case-insensitive detection)', async () => {
            const address =
                'https%3A%2F%2Fpay.cryptoqr.net%2F3458967@CRYPTOQR.NET';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://cryptoqr.net/callback' })
            });

            await handleAnything(address);

            // Domain should be lowercased per LUD-16, username preserved for cryptoqr.net
            expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                'get',
                'https://cryptoqr.net/.well-known/lnurlp/https%3A%2F%2Fpay.cryptoqr.net%2F3458967'
            );
        });

        it('lowercases username for standard Lightning Address domains', async () => {
            const address = 'SatoshiNakamoto@example.com';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://example.com/callback' })
            });

            await handleAnything(address);

            expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                'get',
                'https://example.com/.well-known/lnurlp/satoshinakamoto'
            );
        });

        it('encodes URL syntax in the username', async () => {
            // %2e%2e is an encoded '..': unencoded, the request would be
            // for /uploads/mallory.json, outside /.well-known/lnurlp/
            const address = '%2e%2e/%2e%2e/uploads/mallory.json@example.com';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://example.com/callback' })
            });

            await handleAnything(address);

            expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                'get',
                'https://example.com/.well-known/lnurlp/%252e%252e%2F%252e%252e%2Fuploads%2Fmallory.json'
            );
        });

        it('encodes path syntax in a cryptoqr.net username', async () => {
            const address = '%2e%2e/%2E%2E/out?x=1#@cryptoqr.net';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://cryptoqr.net/callback' })
            });

            await handleAnything(address);

            expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                'get',
                'https://cryptoqr.net/.well-known/lnurlp/%252e%252e%2F%252E%252E%2Fout%3Fx=1%23'
            );
        });

        it('treats a domain ending in cryptoqr.net like other domains', async () => {
            const address = 'A%2Fb@evilcryptoqr.net';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://evilcryptoqr.net/callback' })
            });

            await handleAnything(address);

            expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                'get',
                'https://evilcryptoqr.net/.well-known/lnurlp/a%252fb'
            );
        });

        // The address grammar admits IP-literal domains, and the well-known
        // lookup is a request from the user's network position. The BOLT 12
        // DoH lookup must not run either: it would send the address to the
        // resolver before the refusal.
        it.each(['user@192.168.1.1', 'user@127.0.0.1', 'user@169.254.169.254'])(
            'refuses to resolve %s',
            async (address) => {
                mockProcessBIP21Uri.mockReturnValue({ value: address });
                mockIsValidLightningAddress = true;
                const originalFetch = global.fetch;
                const mockDohFetch = jest.fn();
                global.fetch = mockDohFetch as any;

                try {
                    await expect(handleAnything(address)).rejects.toThrow(
                        'This lightning address points at an unsafe host'
                    );
                    expect(mockDohFetch).not.toHaveBeenCalled();
                    expect(mockBlobUtilFetch).not.toHaveBeenCalled();
                } finally {
                    global.fetch = originalFetch;
                }
            }
        );

        // A public well-known URL can redirect to the LAN; the redirect is
        // refused and reported instead of falling through to NIP-05, which
        // would contact the same host again.
        it('refuses a well-known lookup that redirects to the LAN', async () => {
            const address = 'user@example.com';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({
                    status: 302,
                    headers: { Location: 'http://192.168.1.1/lnurlp' }
                }),
                json: () => ({})
            });

            await expect(handleAnything(address)).rejects.toThrow(
                'redirected the wallet to an unsafe address'
            );
            expect(mockBlobUtilFetch).toHaveBeenCalledTimes(1);
        });

        it('lowercases domain per LUD-16 spec', async () => {
            const address = 'satoshi@EXAMPLE.COM';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://example.com/callback' })
            });

            await handleAnything(address);

            // Both domain and username should be lowercased for standard addresses
            expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                'get',
                'https://example.com/.well-known/lnurlp/satoshi'
            );
        });

        it('routes an uppercase .onion address through Tor', async () => {
            const address =
                'SATOSHI@ZEUSPAYZEUSPAYZEUSPAYZEUSPAYZEUSPAYZEUSPAYZEUSPAYZEUS.ONION';
            mockProcessBIP21Uri.mockReturnValue({ value: address });
            mockIsValidLightningAddress = true;
            mockTorHttpRequest.mockResolvedValue(
                torJson({ callback: 'http://example.onion/callback' })
            );
            (settingsStore as any).enableTor = true;

            try {
                const result = await handleAnything(address);

                expect(mockTorHttpRequest).toHaveBeenCalledWith({
                    url: 'http://zeuspayzeuspayzeuspayzeuspayzeuspayzeuspayzeuspayzeus.onion/.well-known/lnurlp/satoshi',
                    method: 'GET',
                    followRedirects: false
                });
                expect(mockBlobUtilFetch).not.toHaveBeenCalled();
                expect(result[0]).toBe('LnurlPay');
            } finally {
                (settingsStore as any).enableTor = undefined;
                mockTorHttpRequest.mockReset();
            }
        });
    });

    describe('NIP-05 fallback', () => {
        const PUBKEY =
            '3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d';
        const mockQueryProfile = nip05.queryProfile as jest.Mock;
        const originalFetch = global.fetch;

        beforeEach(() => {
            mockIsValidLightningAddress = true;
            mockQueryProfile.mockReset();
            // no BIP 353 record and no LNURL endpoint, so NIP-05 is tried
            global.fetch = jest.fn().mockRejectedValue(new Error('DoH')) as any;
            mockBlobUtilFetch.mockRejectedValue(new Error('404'));
        });

        afterEach(() => {
            global.fetch = originalFetch;
        });

        it('lowercases an uppercase identifier before the lookup', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'SATOSHI@DOMAIN.COM'
            });
            mockQueryProfile.mockResolvedValue({ pubkey: PUBKEY });
            mockQuerySync.mockResolvedValue([
                {
                    id: 'event',
                    created_at: 1,
                    content: JSON.stringify({ name: 'Satoshi' })
                }
            ]);

            const result = await handleAnything('SATOSHI@DOMAIN.COM');

            expect(mockQueryProfile).toHaveBeenCalledWith('satoshi@domain.com');
            expect(mockQuerySync).toHaveBeenCalledWith(
                ['wss://relay.example.com'],
                { authors: [PUBKEY], kinds: [0] }
            );
            expect(result[0]).toBe('ContactDetails');
            expect(result[1].nostrContact.name).toBe('Satoshi');
        });

        it('sends the lookup through Tor when Tor is enabled', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'satoshi@domain.com'
            });
            mockDoTorRequest.mockResolvedValue({
                names: { satoshi: PUBKEY }
            });
            mockQuerySync.mockResolvedValue([
                {
                    id: 'event',
                    created_at: 1,
                    content: JSON.stringify({ name: 'Satoshi' })
                }
            ]);
            (settingsStore as any).enableTor = true;

            try {
                const result = await handleAnything('satoshi@domain.com');

                expect(mockDoTorRequest).toHaveBeenCalledWith(
                    'https://domain.com/.well-known/nostr.json?name=satoshi',
                    'GET'
                );
                expect(mockQueryProfile).not.toHaveBeenCalled();
                expect(global.fetch).not.toHaveBeenCalledWith(
                    expect.stringContaining('nostr.json'),
                    expect.anything()
                );
                expect(result[0]).toBe('ContactDetails');
            } finally {
                (settingsStore as any).enableTor = undefined;
                mockDoTorRequest.mockReset();
            }
        });

        it('looks up the address without its lightning: prefix', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'SATOSHI@DOMAIN.COM'
            });
            mockQueryProfile.mockResolvedValue(null);

            await expect(
                handleAnything('LIGHTNING:SATOSHI@DOMAIN.COM')
            ).rejects.toThrow('Error fetching address');

            expect(mockQueryProfile).toHaveBeenCalledWith('satoshi@domain.com');
        });

        it('throws the address error when the NIP-05 lookup rejects', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'satoshi@domain.com'
            });
            mockQueryProfile.mockRejectedValue(new Error('network'));

            await expect(handleAnything('satoshi@domain.com')).rejects.toThrow(
                'Error fetching address'
            );
            expect(mockQuerySync).not.toHaveBeenCalled();
        });

        it('throws the address error when relays have no profile', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'satoshi@domain.com'
            });
            mockQueryProfile.mockResolvedValue({ pubkey: PUBKEY });
            mockQuerySync.mockResolvedValue([]);

            await expect(handleAnything('satoshi@domain.com')).rejects.toThrow(
                'Error fetching address'
            );
        });

        it('uses the newest profile event', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'satoshi@domain.com'
            });
            mockQueryProfile.mockResolvedValue({ pubkey: PUBKEY });
            mockQuerySync.mockResolvedValue([
                {
                    id: 'old',
                    created_at: 1,
                    content: JSON.stringify({ name: 'Old' })
                },
                {
                    id: 'new',
                    created_at: 3,
                    content: JSON.stringify({ name: 'New' })
                },
                {
                    id: 'middle',
                    created_at: 2,
                    content: JSON.stringify({ name: 'Middle' })
                }
            ]);

            const result = await handleAnything('satoshi@domain.com');

            expect(result[1].nostrContact.name).toBe('New');
        });

        it('does not try NIP-05 when the LNURL lookup succeeds', async () => {
            mockProcessBIP21Uri.mockReturnValue({
                value: 'satoshi@domain.com'
            });
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://domain.com/callback' })
            });

            const result = await handleAnything('satoshi@domain.com');

            expect(result[0]).toBe('LnurlPay');
            expect(mockQueryProfile).not.toHaveBeenCalled();
        });
    });

    describe('zeuscontact', () => {
        const openCard = async (fields: any) => {
            const card = `zeuscontact:${JSON.stringify(fields)}`;
            mockProcessBIP21Uri.mockReturnValue({ value: card });
            return await handleAnything(card);
        };

        const CARD_DEFAULTS = {
            description: '',
            lnAddress: [],
            bolt12Address: [],
            bolt12Offer: [],
            noffer: [],
            onchainAddress: [],
            nip05: [],
            nostrNpub: [],
            pubkey: [],
            cashuPubkey: []
        };

        it('opens the card without the remote images it names', async () => {
            const result = await openCard({
                contactId: '1',
                name: 'Coffee shop',
                description: '',
                lnAddress: ['tips@coffee.example'],
                photo: 'http://192.168.1.1/cgi-bin/reboot',
                banner: 'https://beacon.example/seen.png'
            });

            expect(result).toEqual([
                'ContactDetails',
                {
                    nostrContact: {
                        ...CARD_DEFAULTS,
                        contactId: '1',
                        name: 'Coffee shop',
                        lnAddress: ['tips@coffee.example']
                    },
                    isNostrContact: true
                }
            ]);
        });

        it('drops local rnfs:// image paths', async () => {
            const result = await openCard({
                contactId: '1',
                name: 'Coffee shop',
                photo: 'rnfs://../../Library/Preferences/x.plist',
                banner: 'rnfs://banner.png'
            });

            expect(result[1].nostrContact).not.toHaveProperty('photo');
            expect(result[1].nostrContact).not.toHaveProperty('banner');
        });

        it('drops fields a card does not carry', async () => {
            const result = await openCard({
                contactId: '1',
                name: 'Coffee shop',
                id: 'legacy-id',
                isFavourite: true,
                isSelected: true
            });

            expect(result[1].nostrContact).toEqual({
                ...CARD_DEFAULTS,
                contactId: '1',
                name: 'Coffee shop'
            });
        });

        it('keeps every member a card carries', async () => {
            const fields = {
                contactId: '1',
                name: 'Coffee shop',
                description: 'Espresso',
                lnAddress: ['tips@coffee.example'],
                bolt12Address: ['tips@bolt12.example'],
                bolt12Offer: ['lno1offer'],
                noffer: ['noffer1offer'],
                onchainAddress: ['bc1qaddress'],
                nip05: ['coffee@nostr.example'],
                nostrNpub: ['npub1coffee'],
                pubkey: ['02pubkey'],
                cashuPubkey: ['02cashu']
            };

            const result = await openCard(fields);

            expect(result[1].nostrContact).toEqual(fields);
        });

        it('opens a card with no contactId', async () => {
            const result = await openCard({ name: 'Coffee shop' });

            expect(result).toEqual([
                'ContactDetails',
                {
                    nostrContact: {
                        ...CARD_DEFAULTS,
                        contactId: '',
                        name: 'Coffee shop'
                    },
                    isNostrContact: true
                }
            ]);
        });

        // contacts saved before v0.8.1 only have an id
        it('opens the card ZEUS writes for a contact with only an id', async () => {
            const result = await openCard(
                ContactUtils.toCardContact({
                    id: 'legacy-uuid',
                    name: 'Alice',
                    lnAddress: ['alice@example.com']
                })
            );

            expect(result).toEqual([
                'ContactDetails',
                {
                    nostrContact: {
                        ...CARD_DEFAULTS,
                        contactId: '',
                        name: 'Alice',
                        lnAddress: ['alice@example.com']
                    },
                    isNostrContact: true
                }
            ]);
        });

        it('drops fields of the wrong type', async () => {
            const result = await openCard({
                contactId: 'a1b2',
                name: [['Mallory']],
                description: 5,
                lnAddress: [['mallory@example.com'], 'm@example.com', 7],
                onchainAddress: null,
                pubkey: 'not a list',
                unknown: 'field'
            });

            expect(result[1].nostrContact).toEqual({
                ...CARD_DEFAULTS,
                contactId: 'a1b2',
                name: '',
                lnAddress: ['m@example.com']
            });
        });

        it('opens a card whose contactId is not a string', async () => {
            const result = await openCard({ contactId: 5, name: 'Mallory' });

            expect(result[0]).toBe('ContactDetails');
            expect(result[1].nostrContact).toEqual({
                ...CARD_DEFAULTS,
                contactId: '',
                name: 'Mallory'
            });
        });

        // The branches after the card search the whole text, so a card is
        // checked before them
        const CARD_LNURL =
            'lnurl1dp68gurn8ghj7um9wfmxjcm99e3k7mf0v9cxj0m385ekvcenxc6r2c35xvukxefcv5mkvv34x5ekzd3ev56nyd3hxqurzepexejxxepnxscrvwfnv9nxzcn9xq6xyefhvgcxxcmyxymnserxfq5fns';

        it.each([
            ['an LNURL', CARD_LNURL],
            ['a URL with /lnurlp/', 'https://example.com/lnurlp/bob']
        ])(
            'opens a card with %s in lnAddress without fetching it',
            async (_label, address) => {
                mockFindLnurl.mockReturnValue(
                    address === CARD_LNURL ? CARD_LNURL : undefined
                );

                const result = await openCard({
                    contactId: '1',
                    name: 'Bob',
                    lnAddress: [address]
                });

                expect(result).toEqual([
                    'ContactDetails',
                    {
                        nostrContact: {
                            ...CARD_DEFAULTS,
                            contactId: '1',
                            name: 'Bob',
                            lnAddress: [address]
                        },
                        isNostrContact: true
                    }
                ]);
                expect(mockGetLnurlParamsFn).not.toHaveBeenCalled();
            }
        );

        it.each([
            ['lndconnect', 'Set up with lndconnect://node.example.com:8080'],
            ['clnrest', 'Set up with clnrest://node.example.com:3010?rune=abc']
        ])(
            'opens a card with a %s string in its description',
            async (_label, description) => {
                const result = await openCard({
                    contactId: '1',
                    name: 'Bob',
                    description
                });

                expect(result[0]).toBe('ContactDetails');
                expect(result[1].nostrContact.description).toBe(description);
            }
        );

        it('takes a card with an LNURL as a card in the clipboard check', async () => {
            mockFindLnurl.mockReturnValue(CARD_LNURL);
            const card = `zeuscontact:${JSON.stringify({
                contactId: '1',
                name: 'Bob',
                lnAddress: [CARD_LNURL]
            })}`;
            mockProcessBIP21Uri.mockReturnValue({ value: card });

            const result = await handleAnything(card, undefined, true);

            expect(result[0]).toBe('ContactDetails');
            expect(mockGetLnurlParamsFn).not.toHaveBeenCalled();
        });

        it.each([
            ['an array', 'zeuscontact:[]'],
            ['a number', 'zeuscontact:5'],
            ['a string', 'zeuscontact:"Coffee shop"'],
            ['null', 'zeuscontact:null']
        ])('rejects JSON that is %s', async (_label, data) => {
            mockProcessBIP21Uri.mockReturnValue({ value: data });

            await expect(handleAnything(data)).rejects.toThrow(
                localeString('utils.handleAnything.notValid')
            );
        });

        it('rejects text after zeuscontact: that is not JSON', async () => {
            const data = 'zeuscontact:not json';
            mockProcessBIP21Uri.mockReturnValue({ value: data });

            await expect(handleAnything(data)).rejects.toThrow(
                localeString('utils.handleAnything.notValid')
            );
        });

        it.each([
            ['a card', 'zeuscontact:{"contactId":"1","name":"Coffee shop"}'],
            ['a card with no contactId', 'zeuscontact:{"name":"Coffee shop"}']
        ])('accepts %s in the clipboard check', async (_label, data) => {
            mockProcessBIP21Uri.mockReturnValue({ value: data });

            const result = await handleAnything(data, undefined, true);

            expect(result).toBeTruthy();
        });

        // the clipboard checks (WalletHeader, Send) do not catch a rejection
        it.each([
            ['JSON that is not an object', 'zeuscontact:[]'],
            ['text that is not JSON', 'zeuscontact:not json']
        ])(
            'answers false for %s in the clipboard check',
            async (_label, data) => {
                mockProcessBIP21Uri.mockReturnValue({ value: data });

                const result = await handleAnything(data, undefined, true);

                expect(result).toBe(false);
            }
        );
    });

    describe('npub', () => {
        const NPUB =
            'npub1sg6plzptd64u62a878hep2kev88swjh3tw00gjsfl8f237lmu63q0uf63m';
        const PUBKEY =
            '82341f882b6eabcd2ba7f1ef90aad961cf074af15b9ef44a09f9d2a8fbfbe6a2';

        beforeEach(() => {
            mockProcessBIP21Uri.mockReturnValue({ value: NPUB });
            mockIsValidNpub = true;
        });

        it('opens the profile for a valid npub', async () => {
            mockNip19Decode.mockReturnValue({ type: 'npub', data: PUBKEY });
            mockQuerySync.mockResolvedValue([
                {
                    id: 'event',
                    created_at: 1,
                    content: JSON.stringify({ display_name: 'Satoshi' })
                }
            ]);

            const result = await handleAnything(NPUB);

            expect(mockQuerySync).toHaveBeenCalledWith(
                ['wss://relay.example.com'],
                { authors: [PUBKEY], kinds: [0] }
            );
            expect(result[0]).toBe('ContactDetails');
            expect(result[1].isNostrContact).toBe(true);
            expect(result[1].nostrContact.name).toBe('Satoshi');
            expect(result[1].nostrContact.nostrNpub).toEqual([NPUB]);
        });

        it('ignores the npub and pubkey a profile claims for itself', async () => {
            mockNip19Decode.mockReturnValue({ type: 'npub', data: PUBKEY });
            mockQuerySync.mockResolvedValue([
                {
                    id: 'event',
                    created_at: 1,
                    content: JSON.stringify({
                        display_name: 'Satoshi',
                        npub: 'npub1xnf02f60r9v0e5kty33a404dm79zr7z2eepyrk5gsq3m7pwvsz2sazlpr5',
                        pubkey: '34d2f5274f1958fcd2cb2463dabeaddf8a21f84ace4241da888023bf05cc8095'
                    })
                }
            ]);

            const result = await handleAnything(NPUB);

            expect(result[1].nostrContact.nostrNpub).toEqual([NPUB]);
        });

        it('throws the profile error when the npub does not decode', async () => {
            mockNip19Decode.mockReturnValue({ type: 'nsec', data: PUBKEY });

            await expect(handleAnything(NPUB)).rejects.toThrow(
                'Error fetching Nostr profile'
            );
            expect(mockSimplePool).not.toHaveBeenCalled();
        });

        it('throws the profile error when relays have no profile', async () => {
            mockNip19Decode.mockReturnValue({ type: 'npub', data: PUBKEY });
            mockQuerySync.mockResolvedValue([]);

            await expect(handleAnything(NPUB)).rejects.toThrow(
                'Error fetching Nostr profile'
            );
        });
    });

    describe('PSBT', () => {
        // A PSBT carries output scripts and previous transactions chosen by
        // other parties, so its base64 text can contain any substring
        const scan = (psbt: string) => {
            mockIsPsbt = true;
            mockProcessBIP21Uri.mockReturnValue({ value: psbt });
            return handleAnything(psbt);
        };

        it('is not taken for an LNURL when its bytes read as one', async () => {
            const lnurl = 'lnurl1dp68gurn8ghj7etk9e5kcqswryy';
            const psbt = `cHNidP8BAHEC${lnurl}//AAAA`;
            mockFindLnurl.mockReturnValue(lnurl);

            expect(await scan(psbt)).toEqual(['PSBT', { psbt }]);
            expect(mockGetLnurlParamsFn).not.toHaveBeenCalled();
        });

        it.each(['clnrest+', 'lndconnect', '/lnurlp'])(
            'is not taken for a %s link when its bytes read as one',
            async (text) => {
                const psbt = `cHNidP8BAHEC${text}AAAA`;

                expect(await scan(psbt)).toEqual(['PSBT', { psbt }]);
                expect(mockProcessCLNRestConnectUrl).not.toHaveBeenCalled();
                expect(mockProcessLndConnectUrl).not.toHaveBeenCalled();
                expect(mockGetLnurlParamsFn).not.toHaveBeenCalled();
            }
        );

        it('leaves a Lightning address that starts with psbt alone', async () => {
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockRejectedValue(new Error('offline'));

            await expect(scan('psbt@zeuspay.com')).rejects.toThrow();
            expect(mockBlobUtilFetch).toHaveBeenCalled();
        });
    });

    describe('BIP 353 BOLT 12 address resolution', () => {
        // The worked example from BIP 353 (matt@mattcorallo.com): a decoy
        // TXT record that must be ignored, plus the real record split
        // across two character-strings that must be concatenated in RDATA
        // order.
        const DECOY_TXT =
            '"as long as it doesn\'t start with bitcoin:, other records should be ignored"';
        const B12_PART1 =
            'bitcoin:bc1qztwy6xen3zdtt7z0vrgapmjtfz8acjkfp5fp7l?lno=lno1zr5qyugqgskrk70kqmuq7v3dnr2fnmhukps9n8hut48vkqpqnskt2svsqwjakp7k6pyhtkuxw7y2kqmsxlwruhzqv0zsnhh9q3t9xhx39suc6qsr07ekm5esdyum0w66mnx8vdquwvp7dp5jp7j3v5cp6aj0w329fnkqqv60q96sz5nkrc5r95qffx002q53tqdk';
        const B12_PART2 =
            '8x9m2tmt85jtpmcycvfnrpx3lr45h2g7na3sec7xguctfzzcm8jjqtj5ya27te60j03vpt0vq9tm2n9yxl2hngfnmygesa25s4u4zlxewqpvp94xt7rur4rhxunwkthk9vly3lm5hh0pqv4aymcqejlgssnlpzwlggykkajp7yjs5jvr2agkyypcdlj280cy46jpynsezrcj2kwa2lyr8xvd6lfkph4xrxtk2xc3lpq';
        const REAL_TXT = `"${B12_PART1}" "${B12_PART2}"`;
        const RECONSTRUCTED_URI = B12_PART1 + B12_PART2;
        const ADDRESS = 'matt@mattcorallo.com';

        const txt = (data: string) => ({
            name: 'matt.user._bitcoin-payment.mattcorallo.com',
            type: 16,
            TTL: 3600,
            data
        });

        const originalFetch = global.fetch;
        let mockDnsFetch: jest.Mock;

        // Unless the test sets Question, echo the queried name the way
        // Cloudflare does: when name is repeated, the last one wins
        const mockDoHResponse = (json: any) => {
            mockDnsFetch = jest.fn().mockImplementation(async (url: string) => {
                const queried = new URL(url).searchParams.getAll('name').pop();
                return {
                    json: async () =>
                        'Question' in json
                            ? json
                            : {
                                  ...json,
                                  Question: [{ name: queried, type: 16 }]
                              }
                };
            });
            global.fetch = mockDnsFetch as any;
        };

        const queriedNames = () =>
            new URL(mockDnsFetch.mock.calls[0][0]).searchParams.getAll('name');

        const bitcoinUriCalls = () =>
            mockProcessBIP21Uri.mock.calls.filter((call: any[]) =>
                String(call[0]).toLowerCase().startsWith('bitcoin:')
            );

        beforeEach(() => {
            mockIsValidLightningAddress = true;
            mockProcessBIP21Uri.mockImplementation((input: string) => {
                if (input === RECONSTRUCTED_URI) {
                    return {
                        value: 'bc1qztwy6xen3zdtt7z0vrgapmjtfz8acjkfp5fp7l',
                        offer: 'lno1zr5qyugqgskrk70kqmuq'
                    };
                }
                return { value: input };
            });
            // LNURL fallback succeeds so non-BOLT 12 outcomes are observable
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://example.com/callback' })
            });
        });

        afterEach(() => {
            global.fetch = originalFetch;
        });

        it('accepts a DNSSEC-validated answer, ignoring the non-bitcoin: decoy record', async () => {
            mockDoHResponse({
                Status: 0,
                AD: true,
                Answer: [txt(DECOY_TXT), txt(REAL_TXT)]
            });
            // no LNURL endpoint on the domain
            mockBlobUtilFetch.mockRejectedValue(new Error('404'));

            const result = await handleAnything(ADDRESS);

            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(RECONSTRUCTED_URI);
            expect(result[0]).toBe('ChoosePaymentMethod');
            expect(result[1].offer).toBe('lno1zr5qyugqgskrk70kqmuq');
        });

        it('rejects an answer without the AD (DNSSEC-validated) bit', async () => {
            mockDoHResponse({
                Status: 0,
                AD: false,
                Answer: [txt(REAL_TXT)]
            });

            const result = await handleAnything(ADDRESS);

            expect(bitcoinUriCalls()).toHaveLength(0);
            expect(result[0]).toBe('LnurlPay');
        });

        it('rejects a non-NOERROR response status', async () => {
            mockDoHResponse({
                Status: 2,
                AD: true,
                Answer: [txt(REAL_TXT)]
            });

            const result = await handleAnything(ADDRESS);

            expect(bitcoinUriCalls()).toHaveLength(0);
            expect(result[0]).toBe('LnurlPay');
        });

        it('rejects multiple bitcoin: TXT records', async () => {
            mockDoHResponse({
                Status: 0,
                AD: true,
                Answer: [txt(REAL_TXT), txt(REAL_TXT)]
            });

            const result = await handleAnything(ADDRESS);

            expect(bitcoinUriCalls()).toHaveLength(0);
            expect(result[0]).toBe('LnurlPay');
        });

        it('rejects when only non-bitcoin: TXT records exist', async () => {
            mockDoHResponse({
                Status: 0,
                AD: true,
                Answer: [txt(DECOY_TXT)]
            });

            const result = await handleAnything(ADDRESS);

            expect(bitcoinUriCalls()).toHaveLength(0);
            expect(result[0]).toBe('LnurlPay');
        });

        it('ignores non-TXT records even if their data looks like a bitcoin: URI', async () => {
            mockDoHResponse({
                Status: 0,
                AD: true,
                Answer: [{ ...txt(REAL_TXT), type: 5 }]
            });

            const result = await handleAnything(ADDRESS);

            expect(bitcoinUriCalls()).toHaveLength(0);
            expect(result[0]).toBe('LnurlPay');
        });

        it('rejects an empty or missing Answer section', async () => {
            mockDoHResponse({ Status: 0, AD: true });

            const result = await handleAnything(ADDRESS);

            expect(bitcoinUriCalls()).toHaveLength(0);
            expect(result[0]).toBe('LnurlPay');
        });

        // A record carrying no on-chain address -- eg. a silent payment
        // address paired with an offer -- leaves BOLT 12 as the only method
        // ZEUS can use, so it routes straight to Send. Send must receive the
        // bare offer: handing it the whole URI made it ship
        // 'sp1...&lno' to the backend, which CLN rejects with
        // 'unparsable offer: invalid bech32 string: invalid token'.
        it('passes the bare offer to Send for a record with no on-chain address', async () => {
            const SP_LNO_URI =
                'bitcoin:?sp=sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv&lno=lno1zr5qyugqgskrk70kqmuq';
            mockProcessBIP21Uri.mockImplementation((input: string) => {
                if (input === SP_LNO_URI) {
                    // no `value`: sp= is not an address ZEUS can pay
                    return { offer: 'lno1zr5qyugqgskrk70kqmuq' };
                }
                return { value: input };
            });
            mockDoHResponse({
                Status: 0,
                AD: true,
                Answer: [txt(`"${SP_LNO_URI}"`)]
            });
            // no LNURL endpoint on the domain
            mockBlobUtilFetch.mockRejectedValue(new Error('404'));

            const result = await handleAnything(ADDRESS);

            expect(result[0]).toBe('Send');
            expect(result[1].destination).toBe('lno1zr5qyugqgskrk70kqmuq');
            expect(result[1].bolt12).toBe('lno1zr5qyugqgskrk70kqmuq');
        });

        describe('DoH query name', () => {
            beforeEach(() => {
                mockDoHResponse({
                    Status: 0,
                    AD: true,
                    Answer: [txt(REAL_TXT)]
                });
            });

            it('encodes a local part that would add a second name parameter', async () => {
                await handleAnything('a&name=x.attacker.example&z=@bank.com');

                expect(queriedNames()).toEqual([
                    'a&name=x.attacker.example&z=.user._bitcoin-payment.bank.com'
                ]);
            });

            it('encodes a local part with # so the query is not truncated', async () => {
                await handleAnything('a#b@bank.com');

                const url = new URL(mockDnsFetch.mock.calls[0][0]);
                expect(url.searchParams.getAll('name')).toEqual([
                    'a#b.user._bitcoin-payment.bank.com'
                ]);
                expect(url.searchParams.get('type')).toBe('TXT');
                expect(url.hash).toBe('');
            });

            it('rejects an answer for a different name than the one queried', async () => {
                mockDoHResponse({
                    Status: 0,
                    AD: true,
                    Question: [{ name: 'x.attacker.example', type: 16 }],
                    Answer: [txt(REAL_TXT)]
                });

                const result = await handleAnything(ADDRESS);

                expect(bitcoinUriCalls()).toHaveLength(0);
                expect(result[0]).toBe('LnurlPay');
            });

            it('rejects an answer with no Question section', async () => {
                mockDoHResponse({
                    Status: 0,
                    AD: true,
                    Question: [],
                    Answer: [txt(REAL_TXT)]
                });

                const result = await handleAnything(ADDRESS);

                expect(bitcoinUriCalls()).toHaveLength(0);
                expect(result[0]).toBe('LnurlPay');
            });

            it('matches the echoed name ignoring case and a trailing dot', async () => {
                mockDoHResponse({
                    Status: 0,
                    AD: true,
                    Question: [
                        {
                            name: 'MATT.user._bitcoin-payment.mattcorallo.com.',
                            type: 16
                        }
                    ],
                    Answer: [txt(REAL_TXT)]
                });
                mockBlobUtilFetch.mockRejectedValue(new Error('404'));

                const result = await handleAnything(ADDRESS);

                expect(mockProcessBIP21Uri).toHaveBeenCalledWith(
                    RECONSTRUCTED_URI
                );
                expect(result[0]).toBe('ChoosePaymentMethod');
            });
        });

        // .onion has no DNS records (RFC 7686), so a DoH lookup can never
        // resolve and would only send the onion address to the resolver
        // over clearnet
        describe('.onion Lightning addresses', () => {
            const ONION =
                'zeuspayzeuspayzeuspayzeuspayzeuspayzeuspayzeuspayzeus.onion';
            const ONION_ADDRESS = `satoshi@${ONION}`;
            const ONION_LNURLP = `http://${ONION}/.well-known/lnurlp/satoshi`;

            let settingsStore: any;

            beforeEach(() => {
                settingsStore = require('../stores/Stores').settingsStore;
                mockTorHttpRequest.mockReset();
                (nip05.queryProfile as jest.Mock).mockReset();
                mockDoHResponse({
                    Status: 0,
                    AD: true,
                    Answer: [txt(REAL_TXT)]
                });
            });

            afterEach(() => {
                delete settingsStore.enableTor;
            });

            it('makes no DoH request with Tor enabled', async () => {
                settingsStore.enableTor = true;
                const lnurlParams = { callback: `http://${ONION}/callback` };
                mockTorHttpRequest.mockResolvedValue(torJson(lnurlParams));

                const result = await handleAnything(ONION_ADDRESS);

                expect(mockDnsFetch).not.toHaveBeenCalled();
                expect(mockTorHttpRequest).toHaveBeenCalledWith({
                    url: ONION_LNURLP,
                    method: 'GET',
                    followRedirects: false
                });
                expect(mockBlobUtilFetch).not.toHaveBeenCalled();
                expect(result).toEqual([
                    'LnurlPay',
                    {
                        lnurlParams,
                        satAmount: undefined,
                        ecash: false,
                        lightningAddress: ONION_ADDRESS
                    }
                ]);
            });

            it('rejects with the Tor request error when the LNURL fetch fails', async () => {
                settingsStore.enableTor = true;
                mockTorHttpRequest.mockRejectedValue(new Error('tor failure'));

                await expect(handleAnything(ONION_ADDRESS)).rejects.toThrow(
                    'tor failure'
                );
                expect(mockDnsFetch).not.toHaveBeenCalled();
                // the NIP-05 lookup is not sent over Tor
                expect(nip05.queryProfile).not.toHaveBeenCalled();
            });

            it('rejects a non-200 answer over Tor without a NIP-05 lookup', async () => {
                settingsStore.enableTor = true;
                mockTorHttpRequest.mockResolvedValue({
                    statusCode: 404,
                    headers: {},
                    body: 'not found'
                });

                await expect(handleAnything(ONION_ADDRESS)).rejects.toThrow(
                    localeString('utils.handleAnything.lightningAddressError')
                );
                expect(nip05.queryProfile).not.toHaveBeenCalled();
            });

            it('refuses a redirect off the onion service over Tor', async () => {
                settingsStore.enableTor = true;
                mockTorHttpRequest.mockResolvedValueOnce({
                    statusCode: 302,
                    headers: { location: ['http://192.168.1.1/lnurlp'] },
                    body: ''
                });

                const error = await handleAnything(ONION_ADDRESS).catch(
                    (e: any) => e
                );

                expect(isUnsafeLnurlError(error)).toBe(true);
                expect(mockTorHttpRequest).toHaveBeenCalledTimes(1);
                expect(mockBlobUtilFetch).not.toHaveBeenCalled();
            });

            it('looks up the address over Tor with Tor disabled', async () => {
                settingsStore.enableTor = false;
                const lnurlParams = { callback: `http://${ONION}/callback` };
                mockTorHttpRequest.mockResolvedValue(torJson(lnurlParams));

                const result = await handleAnything(ONION_ADDRESS);

                expect(mockDnsFetch).not.toHaveBeenCalled();
                expect(mockTorHttpRequest).toHaveBeenCalledWith({
                    url: ONION_LNURLP,
                    method: 'GET',
                    followRedirects: false
                });
                expect(mockBlobUtilFetch).not.toHaveBeenCalled();
                expect(result[0]).toBe('LnurlPay');
            });

            it('rejects a failed lookup with Tor disabled without a NIP-05 lookup', async () => {
                settingsStore.enableTor = false;
                mockTorHttpRequest.mockRejectedValue(new Error('tor failure'));

                await expect(handleAnything(ONION_ADDRESS)).rejects.toThrow(
                    'tor failure'
                );
                expect(mockBlobUtilFetch).not.toHaveBeenCalled();
                expect(nip05.queryProfile).not.toHaveBeenCalled();
            });

            it('looks up a clearnet address without Tor with Tor disabled', async () => {
                settingsStore.enableTor = false;
                mockBlobUtilFetch.mockResolvedValueOnce({
                    info: () => ({ status: 200, headers: {} }),
                    json: () => ({ callback: 'https://example.com/cb' })
                });

                await handleAnything('satoshi@example.com');

                expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                    'get',
                    'https://example.com/.well-known/lnurlp/satoshi'
                );
                expect(mockTorHttpRequest).not.toHaveBeenCalled();
            });

            it('still looks up a clearnet domain with an .onion label', async () => {
                settingsStore.enableTor = true;
                mockTorHttpRequest.mockResolvedValue(
                    torJson({ callback: 'https://pay.onion.example.com/cb' })
                );
                // With Use Tor on, the DoH lookup goes over Tor too
                mockDoTorRequest.mockReset();
                mockDoTorRequest.mockImplementation(async (url: string) => ({
                    Status: 0,
                    AD: true,
                    Question: [
                        {
                            name: new URL(url).searchParams.get('name'),
                            type: 16
                        }
                    ],
                    Answer: [txt(REAL_TXT)]
                }));

                const result = await handleAnything(
                    'satoshi@pay.onion.example.com'
                );

                expect(mockDnsFetch).not.toHaveBeenCalled();
                expect(mockDoTorRequest).toHaveBeenCalledTimes(1);
                expect(mockDoTorRequest.mock.calls[0][0]).toContain(
                    'name=satoshi.user._bitcoin-payment.pay.onion.example.com'
                );
                expect(mockTorHttpRequest).toHaveBeenCalledWith({
                    url: 'https://pay.onion.example.com/.well-known/lnurlp/satoshi',
                    method: 'GET',
                    followRedirects: false
                });
                expect(mockBlobUtilFetch).not.toHaveBeenCalled();
                expect(result[0]).toBe('ChoosePaymentMethod');
            });
        });

        // With Tor enabled, the resolver must not see the user's IP next to
        // the recipient's name
        describe('DoH lookup with Tor enabled', () => {
            let settingsStore: any;

            beforeEach(() => {
                settingsStore = require('../stores/Stores').settingsStore;
                settingsStore.enableTor = true;
                mockDoHResponse({});
                mockDoTorRequest.mockReset();
                mockDoTorRequest.mockImplementation(async (url: string) => ({
                    Status: 0,
                    AD: true,
                    Question: [
                        {
                            name: new URL(url).searchParams.get('name'),
                            type: 16
                        }
                    ],
                    Answer: [txt(REAL_TXT)]
                }));
            });

            afterEach(() => {
                delete settingsStore.enableTor;
            });

            it('sends the DoH lookup over Tor', async () => {
                const result = await handleAnything(ADDRESS);

                expect(mockDnsFetch).not.toHaveBeenCalled();
                expect(mockDoTorRequest).toHaveBeenCalledWith(
                    'https://cloudflare-dns.com/dns-query?name=matt.user._bitcoin-payment.mattcorallo.com&type=TXT',
                    'GET',
                    undefined,
                    { accept: 'application/dns-json' }
                );
                expect(result).toEqual([
                    'ChoosePaymentMethod',
                    expect.objectContaining({
                        offer: 'lno1zr5qyugqgskrk70kqmuq'
                    })
                ]);
            });
        });
    });

    describe('node configuration handling', () => {
        it('should handle lndhub:// URLs', async () => {
            const lndhubUrl =
                'lndhub://admin:password@https://lndhub.example.com';
            mockProcessBIP21Uri.mockReturnValue({ value: lndhubUrl });
            mockIsValidLNDHubAddress = true;
            mockProcessLNDHubAddress.mockReturnValue({
                username: 'admin',
                password: 'password',
                host: 'https://lndhub.example.com'
            });

            const result = await handleAnything(lndhubUrl);

            expect(result).toEqual([
                'WalletConfiguration',
                {
                    node: {
                        implementation: 'lndhub',
                        username: 'admin',
                        password: 'password',
                        lndhubUrl: 'https://lndhub.example.com',
                        certVerification: true,
                        enableTor: false,
                        existingAccount: true
                    },
                    newEntry: true,
                    isValid: true
                }
            ]);
        });

        it('leaves lndhubUrl unset for an lndhub:// URL without a host', async () => {
            const lndhubUrl = 'lndhub://admin:password';
            mockProcessBIP21Uri.mockReturnValue({ value: lndhubUrl });
            mockIsValidLNDHubAddress = true;
            mockProcessLNDHubAddress.mockReturnValue({
                username: 'admin',
                password: 'password'
            });

            const result = await handleAnything(lndhubUrl);

            expect(result).toEqual([
                'WalletConfiguration',
                {
                    node: {
                        implementation: 'lndhub',
                        username: 'admin',
                        password: 'password',
                        certVerification: true,
                        existingAccount: true
                    },
                    newEntry: true,
                    isValid: true
                }
            ]);
            expect(result[1].node).not.toHaveProperty('lndhubUrl');
        });

        it('should handle lndconnect URLs', async () => {
            const lndconnectUrl =
                'lndconnect://mynode.local:10009?cert=abc&macaroon=xyz';
            mockProcessBIP21Uri.mockReturnValue({ value: lndconnectUrl });
            mockProcessLndConnectUrl.mockReturnValue({
                host: 'https://mynode.local',
                port: '10009',
                macaroonHex: 'abc123',
                enableTor: false
            });

            const result = await handleAnything(lndconnectUrl);

            expect(result).toEqual([
                'WalletConfiguration',
                {
                    node: {
                        host: 'https://mynode.local',
                        port: '10009',
                        macaroonHex: 'abc123',
                        enableTor: false
                    },
                    enableTor: false,
                    newEntry: true,
                    isValid: true
                }
            ]);
        });

        it('should handle clnrest:// URLs', async () => {
            const clnrestUrl = 'clnrest://mynode.local:3010?rune=abc123';
            mockProcessBIP21Uri.mockReturnValue({ value: clnrestUrl });
            mockProcessCLNRestConnectUrl.mockReturnValue({
                host: 'https://mynode.local',
                port: '3010',
                rune: 'abc123',
                implementation: 'cln-rest',
                enableTor: false
            });

            const result = await handleAnything(clnrestUrl);

            expect(result).toEqual([
                'WalletConfiguration',
                {
                    node: {
                        host: 'https://mynode.local',
                        port: '3010',
                        rune: 'abc123',
                        implementation: 'cln-rest',
                        enableTor: false
                    },
                    newEntry: true,
                    isValid: true
                }
            ]);
        });

        it('should handle clnrest+ URLs', async () => {
            const clnrestUrl = 'clnrest+https://mynode.local:3010?rune=abc123';
            mockProcessBIP21Uri.mockReturnValue({ value: clnrestUrl });
            mockProcessCLNRestConnectUrl.mockReturnValue({
                host: 'https://mynode.local',
                port: '3010',
                rune: 'abc123',
                implementation: 'cln-rest',
                enableTor: false
            });

            const result = await handleAnything(clnrestUrl);

            expect(result).toEqual([
                'WalletConfiguration',
                {
                    node: {
                        host: 'https://mynode.local',
                        port: '3010',
                        rune: 'abc123',
                        implementation: 'cln-rest',
                        enableTor: false
                    },
                    newEntry: true,
                    isValid: true
                }
            ]);
        });

        it('should handle nostr+walletconnect:// URLs', async () => {
            const nwcUrl =
                'nostr+walletconnect://abc123?relay=wss://relay.example.com&secret=xyz';
            mockProcessBIP21Uri.mockReturnValue({ value: nwcUrl });

            const result = await handleAnything(nwcUrl);

            expect(result).toEqual([
                'WalletConfiguration',
                {
                    node: {
                        nostrWalletConnectUrl: nwcUrl,
                        implementation: 'nostr-wallet-connect'
                    },
                    newEntry: true,
                    isValid: true
                }
            ]);
        });

        it('should handle Lightning Terminal connect URLs', async () => {
            const lncUrl =
                'https://terminal.lightning.engineering#/connect/pair/abc123';
            mockProcessBIP21Uri.mockReturnValue({ value: lncUrl });
            mockProcessLncUrl.mockReturnValue({
                pairingPhrase: 'word1 word2 word3',
                mailboxServer: 'lnc.zeusln.app:443',
                customMailboxServer: undefined
            });

            const result = await handleAnything(lncUrl);

            expect(result).toEqual([
                'WalletConfiguration',
                {
                    node: {
                        pairingPhrase: 'word1 word2 word3',
                        mailboxServer: 'lnc.zeusln.app:443',
                        customMailboxServer: undefined,
                        implementation: 'lightning-node-connect'
                    },
                    newEntry: true,
                    isValid: true
                }
            ]);
        });

        it('should return true for lndhub:// from clipboard', async () => {
            const lndhubUrl =
                'lndhub://admin:password@https://lndhub.example.com';
            mockProcessBIP21Uri.mockReturnValue({ value: lndhubUrl });
            mockIsValidLNDHubAddress = true;
            mockProcessLNDHubAddress.mockReturnValue({
                username: 'admin',
                password: 'password',
                host: 'https://lndhub.example.com'
            });

            const result = await handleAnything(lndhubUrl, undefined, true);

            expect(result).toBe(true);
        });

        it('should return true for lndconnect from clipboard', async () => {
            const lndconnectUrl =
                'lndconnect://mynode.local:10009?cert=abc&macaroon=xyz';
            mockProcessBIP21Uri.mockReturnValue({ value: lndconnectUrl });
            mockProcessLndConnectUrl.mockReturnValue({
                host: 'https://mynode.local',
                port: '10009',
                macaroonHex: 'abc123',
                enableTor: false
            });

            const result = await handleAnything(lndconnectUrl, undefined, true);

            expect(result).toBe(true);
        });

        it('should correctly handle merchant QR codes via recursive call', async () => {
            // Test that merchant QR codes are converted and handled as lightning addresses
            const merchantQR = 'https://zapper.com/payment/12345';
            // First call: original merchant QR - not a valid lightning address
            // Second call (recursive): converted lightning address - IS valid
            mockProcessBIP21Uri
                .mockReturnValueOnce({ value: merchantQR })
                .mockReturnValueOnce({
                    value: 'https%3A%2F%2Fzapper.com%2Fpayment%2F12345@cryptoqr.net'
                });
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({ callback: 'https://cryptoqr.net/callback' })
            });

            const result = await handleAnything(merchantQR);

            // The converted address should be used for lnurlp lookup
            expect(mockBlobUtilFetch).toHaveBeenCalledWith(
                'get',
                'https://cryptoqr.net/.well-known/lnurlp/https%3A%2F%2Fzapper.com%2Fpayment%2F12345'
            );
            expect(result).toEqual([
                'LnurlPay',
                {
                    lnurlParams: { callback: 'https://cryptoqr.net/callback' },
                    satAmount: undefined,
                    ecash: false,
                    lightningAddress:
                        'https%3A%2F%2Fzapper.com%2Fpayment%2F12345@cryptoqr.net'
                }
            ]);
        });

        it('should reject a SeedQR without sending it to the merchant gateway', async () => {
            // 12 word BIP 39 seed, four digits per word index
            const seedQR = '052818190979191606401336164118140553141215261068';
            mockProcessBIP21Uri.mockImplementation((value: string) => ({
                value
            }));
            mockIsValidLightningAddress = true;
            mockBlobUtilFetch.mockResolvedValue({
                info: () => ({ status: 404 })
            });
            const fetchSpy = jest
                .spyOn(global, 'fetch')
                .mockRejectedValue(new Error('DoH'));
            try {
                await expect(handleAnything(seedQR)).rejects.toThrow();

                expect(mockBlobUtilFetch).not.toHaveBeenCalled();
                expect(fetchSpy).not.toHaveBeenCalled();
            } finally {
                fetchSpy.mockRestore();
            }
        });
    });

    // Regression tests: These tests would have FAILED on master where merchant QR
    // conversion happened at the start of handleAnything, before node config checks.
    // Node configs containing digit sequences that match merchant patterns like
    // \d{10} or \d{20} would have been incorrectly converted to lightning addresses.
    describe('regression: node configs with digit patterns should not be converted to merchant QR', () => {
        // These tests verify the bug fixed in ZEUS-3571:
        // On master, convertMerchantQRToLightningAddress was called FIRST, converting
        // node config URLs (that contain 10+ digit sequences) into cryptoqr.net addresses.
        // The fix moves merchant QR handling to the END, after node config handlers.
        //
        // To properly catch the regression, we make processBIP21Uri return { value: input }
        // so if the URL was converted to a merchant address first, the test will fail.

        it('should handle lndhub URL with 10+ digit password (matches \\d{10} pattern)', async () => {
            // This URL contains 10+ consecutive digits which matches merchant pattern \d{10}
            // On master, this would have been converted to a cryptoqr.net lightning address
            const lndhubUrl =
                'lndhub://admin:12345678901234@https://lndhub.example.com';
            // Make mock return whatever input it receives - catches conversion bug
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));
            mockIsValidLNDHubAddress = true;
            mockProcessLNDHubAddress.mockReturnValue({
                username: 'admin',
                password: '12345678901234',
                host: 'https://lndhub.example.com'
            });

            const result = await handleAnything(lndhubUrl);

            // Verify processBIP21Uri was called with the ORIGINAL URL, not a converted one
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(lndhubUrl);
            // Should be handled as lndhub, NOT converted to merchant QR
            expect(result[0]).toBe('WalletConfiguration');
            expect(result[1].node.implementation).toBe('lndhub');
        });

        it('should handle lndconnect URL with 10+ digit cert param (matches \\d{10} pattern)', async () => {
            // URL contains 10+ consecutive digits in cert parameter
            const lndconnectUrl =
                'lndconnect://192.168.1.100:10009?cert=12345678901234&macaroon=xyz';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));
            mockProcessLndConnectUrl.mockReturnValue({
                host: 'https://192.168.1.100',
                port: '10009',
                macaroonHex: 'abc123',
                enableTor: false
            });

            const result = await handleAnything(lndconnectUrl);

            // Verify processBIP21Uri was called with the ORIGINAL URL
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(lndconnectUrl);
            // Should be handled as lndconnect, NOT converted to merchant QR
            expect(result[0]).toBe('WalletConfiguration');
            expect(result[1].node.host).toBe('https://192.168.1.100');
        });

        it('should handle BTCPay config URL with digit sequences (matches \\d{10} pattern)', async () => {
            // BTCPay config URL containing a 10+ digit sequence; kept in the
            // query so the URL stays well-formed (a >65535 port is rejected).
            const btcPayUrl =
                'config=https://btcpay.example.com:8080/lnd.config?token=12345678901';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));

            const { settingsStore } = require('../stores/Stores');
            settingsStore.fetchBTCPayConfig = jest.fn().mockResolvedValue({
                host: 'https://btcpay.example.com',
                port: '8080',
                macaroonHex: 'abc123'
            });
            settingsStore.btcPayError = null;

            const alertSpy = answerBtcPayConfirm('proceed');
            const result = await handleAnything(btcPayUrl).finally(() =>
                alertSpy.mockRestore()
            );

            // Verify processBIP21Uri was called with the ORIGINAL URL
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(btcPayUrl);
            // Should be handled as BTCPay config, NOT converted to merchant QR
            expect(result[0]).toBe('WalletConfiguration');
            // Fetches the canonicalized URL (not the raw QR string), with a
            // public clearnet host (not onion, not private).
            expect(settingsStore.fetchBTCPayConfig).toHaveBeenCalledWith(
                'https://btcpay.example.com:8080/lnd.config?token=12345678901',
                false,
                false
            );
        });

        it('should reject a BTCPay config QR whose URL embeds credentials', async () => {
            // The displayed host (btcpay.trusted.com) differs from the host
            // actually contacted (evil.example); classify must refuse this.
            const btcPayUrl =
                'config=https://btcpay.trusted.com@evil.example/lnd.config';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));

            const { settingsStore } = require('../stores/Stores');
            settingsStore.fetchBTCPayConfig = jest.fn();
            settingsStore.btcPayError = null;

            const alertSpy = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => void 0);
            try {
                const result = await handleAnything(btcPayUrl);

                expect(alertSpy).toHaveBeenCalled();
                expect(settingsStore.fetchBTCPayConfig).not.toHaveBeenCalled();
                expect(result).toBe(false);
            } finally {
                alertSpy.mockRestore();
            }
        });

        it('should mark a private-range BTCPay host so the fetch skips Tor', async () => {
            const btcPayUrl = 'config=http://192.168.1.5:8080/lnd.config';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));

            const { settingsStore } = require('../stores/Stores');
            settingsStore.fetchBTCPayConfig = jest.fn().mockResolvedValue({
                host: 'http://192.168.1.5',
                port: '8080',
                macaroonHex: 'abc123'
            });
            settingsStore.btcPayError = null;

            const alertSpy = answerBtcPayConfirm('proceed');
            const result = await handleAnything(btcPayUrl).finally(() =>
                alertSpy.mockRestore()
            );

            expect(result[0]).toBe('WalletConfiguration');
            // isOnion=false, isPrivate=true -> caller can keep the fetch off Tor.
            expect(settingsStore.fetchBTCPayConfig).toHaveBeenCalledWith(
                'http://192.168.1.5:8080/lnd.config',
                false,
                true
            );
        });

        it('should NOT fetch the BTCPay config when the user cancels the confirmation', async () => {
            const btcPayUrl =
                'config=https://btcpay.example.com:8080/lnd.config';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));

            const { settingsStore } = require('../stores/Stores');
            settingsStore.fetchBTCPayConfig = jest.fn();
            settingsStore.btcPayError = null;

            const alertSpy = answerBtcPayConfirm('cancel');
            const result = await handleAnything(btcPayUrl).finally(() =>
                alertSpy.mockRestore()
            );

            // No network request when the user declines the probe.
            expect(settingsStore.fetchBTCPayConfig).not.toHaveBeenCalled();
            expect(result).toBe(false);
        });

        it('should reject a BTCPay config QR with a malformed URL without fetching', async () => {
            const btcPayUrl = 'config=not-a-valid-url/lnd.config';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));

            const { settingsStore } = require('../stores/Stores');
            settingsStore.fetchBTCPayConfig = jest.fn();
            settingsStore.btcPayError = null;

            const alertSpy = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => void 0);
            try {
                const result = await handleAnything(btcPayUrl);

                // Invalid URL surfaces an error alert and never contacts the network.
                expect(alertSpy).toHaveBeenCalled();
                expect(settingsStore.fetchBTCPayConfig).not.toHaveBeenCalled();
                expect(result).toBe(false);
            } finally {
                alertSpy.mockRestore();
            }
        });

        it('should handle clnrest URL with 20+ digit rune (matches \\d{20} pattern)', async () => {
            // CLNRest URL with rune containing 20+ consecutive digits
            const clnrestUrl =
                'clnrest://mynode.local:3010?rune=12345678901234567890abcdef';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));
            mockProcessCLNRestConnectUrl.mockReturnValue({
                host: 'https://mynode.local',
                port: '3010',
                rune: '12345678901234567890abcdef',
                implementation: 'cln-rest',
                enableTor: false
            });

            const result = await handleAnything(clnrestUrl);

            // Verify processBIP21Uri was called with the ORIGINAL URL
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(clnrestUrl);
            // Should be handled as clnrest, NOT converted to merchant QR
            expect(result[0]).toBe('WalletConfiguration');
            expect(result[1].node.implementation).toBe('cln-rest');
        });

        it('should handle nostr+walletconnect URL with digit sequences', async () => {
            // NWC URL that contains digit sequences
            const nwcUrl =
                'nostr+walletconnect://12345678901234567890?relay=wss://relay.example.com&secret=xyz';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));

            const result = await handleAnything(nwcUrl);

            // Verify processBIP21Uri was called with the ORIGINAL URL
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(nwcUrl);
            // Should be handled as NWC, NOT converted to merchant QR
            expect(result[0]).toBe('WalletConfiguration');
            expect(result[1].node.implementation).toBe('nostr-wallet-connect');
        });

        it('should handle Lightning Terminal URL with digit sequences', async () => {
            // LNC URL with digits in the pairing phrase
            const lncUrl =
                'https://terminal.lightning.engineering#/connect/pair/12345678901234567890';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));
            mockProcessLncUrl.mockReturnValue({
                pairingPhrase: '12345678901234567890',
                mailboxServer: 'lnc.zeusln.app:443',
                customMailboxServer: undefined
            });

            const result = await handleAnything(lncUrl);

            // Verify processBIP21Uri was called with the ORIGINAL URL
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(lncUrl);
            // Should be handled as LNC, NOT converted to merchant QR
            expect(result[0]).toBe('WalletConfiguration');
            expect(result[1].node.implementation).toBe(
                'lightning-node-connect'
            );
        });

        it('should handle Node URI with pubkey containing 10+ consecutive digits', async () => {
            // Pubkeys are hex strings that could contain sequences like 1234567890
            // This should be handled as a node URI for opening channels, not merchant QR
            const nodeUri =
                '031234567890123456789012345678901234567890123456789012345678901234@mynode.local:9735';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));
            mockIsValidNodeUri = true;
            mockProcessNodeUri.mockReturnValue({
                pubkey: '031234567890123456789012345678901234567890123456789012345678901234',
                host: 'mynode.local:9735'
            });

            const result = await handleAnything(nodeUri);

            // Verify processBIP21Uri was called with the ORIGINAL URI
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(nodeUri);
            // Should be handled as Node URI for OpenChannel, NOT converted to merchant QR
            expect(result[0]).toBe('OpenChannel');
            expect(result[1].node_pubkey_string).toBe(
                '031234567890123456789012345678901234567890123456789012345678901234'
            );
            expect(result[1].host).toBe('mynode.local:9735');
        });

        it('should handle BOLT 12 offer with digit sequences (bech32 can contain digits)', async () => {
            // BOLT 12 offers are bech32 encoded and could theoretically contain 10+ digits
            // This should be handled as a BOLT 12 offer, not merchant QR
            const bolt12Offer =
                'lno1qcp4256ypqpq8e2m50ypqkx6td9ec8qamp5l234567890123qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));
            mockIsValidLightningOffer = true;

            const result = await handleAnything(bolt12Offer);

            // Verify processBIP21Uri was called with the ORIGINAL offer
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(bolt12Offer);
            // Should be handled as BOLT 12 offer, NOT converted to merchant QR
            expect(result[0]).toBe('Send');
            expect(result[1].transactionType).toBe('BOLT 12');
            expect(result[1].bolt12).toBe(bolt12Offer);
        });

        it('should handle LNURL with digit sequences', async () => {
            // LNURL strings are bech32 encoded and could contain digit sequences
            // This should be handled as LNURL, not merchant QR
            const lnurl =
                'lnurl1dp68gurn8ghj7em9w3skccne9e3k7mf0d3h82unv1234567890123456789wejhxumfdahxgatrdanx';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));
            mockFindLnurl.mockReturnValue(lnurl);
            mockGetLnurlParamsFn.mockResolvedValue({
                tag: 'payRequest',
                callback: 'https://example.com/callback',
                minSendable: 1000,
                maxSendable: 100000000
            });

            const result = await handleAnything(lnurl);

            // Verify processBIP21Uri was called with the ORIGINAL lnurl
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(lnurl);
            // Should be handled as LNURL pay, NOT converted to merchant QR
            expect(result[0]).toBe('LnurlPay');
            expect(result[1].lnurlParams.tag).toBe('payRequest');
        });

        it('should handle LNURL-withdraw with digit sequences', async () => {
            // LNURL-withdraw should also not be converted to merchant QR
            const lnurlWithdraw =
                'lnurl1dp68gurn8ghj7em9w3skccne9e3k7mf0wpshjmt9de6zqvf01234567890withdraw';
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));
            mockFindLnurl.mockReturnValue(lnurlWithdraw);
            mockGetLnurlParamsFn.mockResolvedValue({
                tag: 'withdrawRequest',
                callback: 'https://example.com/withdraw',
                k1: 'abc123',
                minWithdrawable: 1000,
                maxWithdrawable: 100000000
            });

            const result = await handleAnything(lnurlWithdraw);

            // Verify processBIP21Uri was called with the ORIGINAL lnurl
            expect(mockProcessBIP21Uri).toHaveBeenCalledWith(lnurlWithdraw);
            // Should be handled as LNURL withdraw, NOT converted to merchant QR
            expect(result[0]).toBe('Receive');
            expect(result[1].lnurlParams.tag).toBe('withdrawRequest');
        });
    });

    describe('node URI', () => {
        const nodeUri =
            '031234567890123456789012345678901234567890123456789012345678901234@mynode.local:9735';

        beforeEach(() => {
            mockProcessBIP21Uri.mockImplementation((input: string) => ({
                value: input
            }));
            mockIsValidNodeUri = true;
        });

        it('is offered from the clipboard with channel management', async () => {
            const result = await handleAnything(nodeUri, undefined, true);

            expect(result).toBe(true);
        });

        describe('without channel management', () => {
            beforeEach(() => {
                mockSupportsChannelManagement = false;
            });

            it('rejects instead of opening OpenChannel', async () => {
                await expect(handleAnything(nodeUri)).rejects.toThrow(
                    'Opening channels is not supported by this wallet'
                );
                expect(mockProcessNodeUri).not.toHaveBeenCalled();
            });

            it('is not offered from the clipboard', async () => {
                const result = await handleAnything(nodeUri, undefined, true);

                expect(result).toBe(false);
            });
        });
    });

    describe('strictUriEncode', () => {
        it('encodes exclamation mark', () => {
            expect(strictUriEncode('unicorn!foobar')).toBe('unicorn%21foobar');
        });

        it('encodes single quote', () => {
            expect(strictUriEncode("unicorn'foobar")).toBe('unicorn%27foobar');
        });

        it('encodes asterisk', () => {
            expect(strictUriEncode('unicorn*foobar')).toBe('unicorn%2Afoobar');
        });

        it('encodes opening parenthesis', () => {
            expect(strictUriEncode('unicorn(foobar')).toBe('unicorn%28foobar');
        });

        it('encodes closing parenthesis', () => {
            expect(strictUriEncode('unicorn)foobar')).toBe('unicorn%29foobar');
        });

        it('encodes multiple special characters', () => {
            expect(strictUriEncode("unicorn!'()*foobar")).toBe(
                'unicorn%21%27%28%29%2Afoobar'
            );
        });

        it('produces different result from encodeURIComponent for asterisk', () => {
            const input = 'unicorn*foobar';
            expect(strictUriEncode(input)).not.toBe(encodeURIComponent(input));
            expect(strictUriEncode(input)).toBe('unicorn%2Afoobar');
            expect(encodeURIComponent(input)).toBe('unicorn*foobar');
        });

        it('handles strings without special characters', () => {
            expect(strictUriEncode('unicornfoobar')).toBe('unicornfoobar');
        });

        it('handles empty string', () => {
            expect(strictUriEncode('')).toBe('');
        });

        it('handles numbers', () => {
            expect(strictUriEncode(123)).toBe('123');
        });

        it('handles boolean values', () => {
            expect(strictUriEncode(true)).toBe('true');
            expect(strictUriEncode(false)).toBe('false');
        });

        it('encodes URL-unsafe characters along with RFC 3986 reserved characters', () => {
            expect(strictUriEncode('hello world!')).toBe('hello%20world%21');
            expect(strictUriEncode('test/path')).toBe('test%2Fpath');
            expect(strictUriEncode('a=b&c=d')).toBe('a%3Db%26c%3Dd');
            expect(strictUriEncode('test?query')).toBe('test%3Fquery');
        });

        it('handles Unicode characters', () => {
            expect(strictUriEncode('测试')).toBe('%E6%B5%8B%E8%AF%95');
            expect(strictUriEncode('hello!测试')).toBe(
                'hello%21%E6%B5%8B%E8%AF%95'
            );
        });

        it('encodes Zapper QR code with special characters correctly', () => {
            const qrContent = `http://5.zap.pe?t=4&i=rAT%)=o\\O'Bd2Cl!WXAE('"=7F>)aN!<>?YJ-3ad!l+gR:Ms_d6t(?\`:Msuo(3!l"AoVg2Gq^paT]Z?Y"98E32\`WZS1,L\`f!!!'g('4I;"u.qo!!3-#/*^XK!!-%alYMQ:O@#?E!<<*"!!-5+`;
            const expected =
                'http%3A%2F%2F5.zap.pe%3Ft%3D4%26i%3DrAT%25%29%3Do%5CO%27Bd2Cl%21WXAE%28%27%22%3D7F%3E%29aN%21%3C%3E%3FYJ-3ad%21l%2BgR%3AMs_d6t%28%3F%60%3AMsuo%283%21l%22AoVg2Gq%5EpaT%5DZ%3FY%2298E32%60WZS1%2CL%60f%21%21%21%27g%28%274I%3B%22u.qo%21%213-%23%2F%2A%5EXK%21%21-%25alYMQ%3AO%40%23%3FE%21%3C%3C%2A%22%21%21-5%2B';
            expect(strictUriEncode(qrContent)).toBe(expected);
        });
    });

    describe('isMerchantQR', () => {
        it('returns true for Pick n Pay QR codes', () => {
            expect(
                isMerchantQR(
                    'http://example.com/za.co.electrum.picknpay/confirm123'
                )
            ).toBe(true);
        });

        it('returns true for Ecentric QR codes', () => {
            expect(
                isMerchantQR(
                    'http://example.com/za.co.ecentric.payment/confirm456'
                )
            ).toBe(true);
        });

        it('returns true for Zapper QR codes', () => {
            expect(isMerchantQR('https://zapper.com/payment/12345')).toBe(true);
            expect(isMerchantQR('http://5.zap.pe?t=4&i=test')).toBe(true);
            expect(isMerchantQR('SK-123-45678901234567890123456')).toBe(true);
            expect(isMerchantQR('12345678901234567890')).toBe(true);
            expect(isMerchantQR('CRSTPC-1-2-3-4-5')).toBe(true);
        });

        it('returns true for multi-line zap.pe QR codes', () => {
            expect(isMerchantQR('http://5.zap.pe?t=4&i=test\nline\n')).toBe(
                true
            );
        });

        it('rejects a zap.pe QR code with a carriage return in linear time', () => {
            // 28 characters before the \r take seconds with a nested
            // quantifier in the zap.pe tail
            const start = Date.now();
            expect(isMerchantQR(`1.zap.pe${'a'.repeat(28)}\rx`)).toBe(false);
            expect(Date.now() - start).toBeLessThan(500);
        });

        it('returns true for SnapScan QR codes', () => {
            expect(
                isMerchantQR('https://pos-staging.snapscan.io/qr/N0utvgph')
            ).toBe(true);
        });

        it('returns true for CryptoQR QR codes', () => {
            expect(isMerchantQR('https://pay.cryptoqr.net/3458967')).toBe(true);
        });

        it('returns true for ScanToPay QR codes', () => {
            expect(
                isMerchantQR('https://app.scantopay.io/qr?qrcode=8784599487')
            ).toBe(true);
            expect(isMerchantQR('0337704903')).toBe(true);
            expect(isMerchantQR('00020126260008za.co.mp01108472685626')).toBe(
                true
            );
            expect(isMerchantQR('UMPQR123456')).toBe(true);
            expect(isMerchantQR('easypay789')).toBe(true);
        });

        it('returns false for input that merely contains ten digits in a row', () => {
            // SeedQR, 12 and 24 words
            const seedQR = '052818190979191606401336164118140553141215261068';
            expect(isMerchantQR(seedQR)).toBe(false);
            expect(isMerchantQR(seedQR + seedQR)).toBe(false);
            // 32 byte secret in hex
            expect(
                isMerchantQR(
                    'a3f1c07b1234567890de5b9c2f4a6e8d0b1c3d5e7f9a0b2c4d6e8f0a1b3c5d7e'
                )
            ).toBe(false);
            // legacy NWC scheme
            expect(
                isMerchantQR(
                    'nostrwalletconnect://abc123?relay=wss://relay.example.com&secret=a3f1c07b1234567890de'
                )
            ).toBe(false);
            expect(isMerchantQR('03377049031')).toBe(false);
        });

        it('returns false for null/empty input', () => {
            expect(isMerchantQR('')).toBe(false);
            expect(isMerchantQR(null as any)).toBe(false);
            expect(isMerchantQR(undefined as any)).toBe(false);
        });

        it('returns false for node configuration URLs', () => {
            expect(
                isMerchantQR('lndhub://admin:password@https://lndhub.io')
            ).toBe(false);
            expect(
                isMerchantQR(
                    'lndconnect://mynode.local:10009?cert=abc&macaroon=xyz'
                )
            ).toBe(false);
            expect(
                isMerchantQR('clnrest://mynode.local:3010?rune=abc123')
            ).toBe(false);
            expect(
                isMerchantQR(
                    'nostr+walletconnect://abc123?relay=wss://relay.example.com'
                )
            ).toBe(false);
            expect(
                isMerchantQR(
                    'https://terminal.lightning.engineering#/connect/pair/abc123'
                )
            ).toBe(false);
        });

        it('returns false for lightning addresses', () => {
            expect(isMerchantQR('satoshi@example.com')).toBe(false);
            expect(isMerchantQR('user@getalby.com')).toBe(false);
        });

        it('returns false for bitcoin addresses', () => {
            expect(
                isMerchantQR('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')
            ).toBe(false);
            expect(isMerchantQR('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2')).toBe(
                false
            );
        });

        it('returns false for lightning invoices', () => {
            expect(
                isMerchantQR(
                    'lnbc10u1p3pj257pp5yztkwjcz5ftl5laxkav23zmzekaw37zk6kmv80pk4xaev5qhtz7q'
                )
            ).toBe(false);
        });

        it('returns false for LNURL strings', () => {
            expect(
                isMerchantQR(
                    'lnurl1dp68gurn8ghj7um9wfmxjcm99e3k7mf0v9cxj0m385ekvcenxc6r2c35xvukxefcv5mkvv34x5ekzd3ev56nyd3hxqurzepexejxxepnxscrvwfnv9nxzcn9xq6xyefhvgcxxcmyxymnserxfq5fns'
                )
            ).toBe(false);
        });
    });

    // IMPORTANT: web-wrapped Cashu token URLs must be checked BEFORE the lnurl block in
    // handleAnything, because findlnurl() from js-lnurl can match bech32-like patterns
    // inside Cashu tokens. These tests verify the correct route is returned when
    // findlnurl might otherwise match, across multiple known web wrappers.
    describe('web-wrapped cashu URLs', () => {
        const validCashuToken =
            'cashuBo2FteCJodHRwczovL21pbnQubWluaWJpdHMuY2FzaC9CaXRjb2luYXVjc2F0YXSComFpSAAQeTfbDMhlYXCCpGFhCGFzeEAxOWQ3YmRiNTIwMzRmOWQ5OGQwZTU5OTEwM2FkMTlmZTAyODc1ODQ2MThlYmViYTFkNzExM2FiMjI4MDM0YjNlYWNYIQI5u9Nss3cyYXJoLTwRMY4qgCNL7-J7EtBFnGOIeq6tcWFko2FlWCBYlzHfzFSuLuI31zvZGHme0QGeeEjNoGhIs6l2fbbHH2FzWCA2ecAUKZWjtQagWP7wOUVRgsHYlyOG7CUhUFdQjUed2GFyWCC67afI6qoB6bISgCWK24JOdD_-gxUyaSrgfrZJmHsBh6RhYQRhc3hANWYzMGRlMDA1NjVkYTRhZDg2Yzk1MzljYzYzMGE3NTBlYWU2OTJiY2Q5ODgwMWI0OTI0NDA1ZDAxN2UzNGE5MWFjWCECN8hTvJgIFBwN0QY3prfyf4z7BxPVLBPptzKcnb_OupNhZKNhZVggcx4XGwTyM4riizWgckD44KUJQtKHUGGjHIJHFKdPE31hc1ggqASxqD7ZTbA59c7SAHgQvLdLq_xYLL2rAVr2ziIGfkRhclgg-bTi6nbDj8Mdq9rnKhAGgrQ4w6ihk9pvu9xUommg6V-iYWlIAFAFUPBJQUZhcIGkYWEEYXN4QDBlMzhhZWIxYzIxMTk1N2U5Njg4YTdlY2YzNzQ4Y2E2MTA0MDMzNmZjZWJmMzE4M2EwMDAwOWFiYzJiMjcxNWFhY1ghAu0yuRBFejZTitq8LJufeiB2CUAEk-pHTIWqYtFcqtCSYWSjYWVYIDhNUWOMw2xaCZT4Ob8bdV5CxkErkHh-m2XUUqCKZS3WYXNYIBUltNlKIUTrHi4M1Z8SL3l3_EPp-5eOPltdS648bpVGYXJYIFZdUQc6c-waYIhOMSS_-cS19HiHZn4xZe4s65dGN8u5';

        it('should route to CashuToken view for valid zeusln.com/e/ URL', async () => {
            const url = `${ZEUS_ECASH_GIFT_URL}${validCashuToken}`;
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = true;
            mockDecodedCashuToken = {
                token: [
                    {
                        mint: 'https://mint.minibits.cash/Bitcoin',
                        proofs: [{ amount: 8 }, { amount: 4 }, { amount: 4 }]
                    }
                ],
                unit: 'sat'
            };

            const result = await handleAnything(url);

            expect(result).toEqual([
                'CashuToken',
                {
                    token: validCashuToken,
                    decoded: expect.any(Object)
                }
            ]);
        });

        it('should route to CashuToken even when findlnurl would match token content', async () => {
            // This test simulates the bug where findlnurl matched patterns in Cashu tokens
            const url = `${ZEUS_ECASH_GIFT_URL}${validCashuToken}`;
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = true;
            mockDecodedCashuToken = {
                token: [
                    {
                        mint: 'https://mint.minibits.cash/Bitcoin',
                        proofs: [{ amount: 16 }]
                    }
                ],
                unit: 'sat'
            };
            // Simulate findlnurl returning a match (which would happen with some Cashu tokens)
            mockFindLnurl.mockReturnValue('lnurl1somefalsepositive');

            const result = await handleAnything(url);

            // Should still route to CashuToken, NOT to lnurl handling
            expect(result).toEqual([
                'CashuToken',
                {
                    token: validCashuToken,
                    decoded: expect.any(Object)
                }
            ]);
        });

        it('should return true for valid zeusln.com/e/ URL from clipboard', async () => {
            const url = `${ZEUS_ECASH_GIFT_URL}${validCashuToken}`;
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = true;
            mockDecodedCashuToken = {
                token: [
                    {
                        mint: 'https://mint.minibits.cash/Bitcoin',
                        proofs: [{ amount: 16 }]
                    }
                ],
                unit: 'sat'
            };

            const result = await handleAnything(url, undefined, true);

            expect(result).toBe(true);
        });

        it('should route to CashuToken for V3 token (cashuA prefix)', async () => {
            const simpleToken =
                'cashuAeyJ0b2tlbiI6IFt7InByb29mcyI6IFtdLCAibWludCI6ICJodHRwczovL21pbnQuZXhhbXBsZS5jb20ifV19';
            const url = `${ZEUS_ECASH_GIFT_URL}${simpleToken}`;
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = true;
            mockDecodedCashuToken = {
                token: [
                    {
                        mint: 'https://mint.example.com',
                        proofs: []
                    }
                ]
            };

            const result = await handleAnything(url);

            expect(result).toEqual([
                'CashuToken',
                {
                    token: simpleToken,
                    decoded: expect.any(Object)
                }
            ]);
        });

        it('should route to CashuToken for V4 token (cashuB prefix)', async () => {
            const simpleToken =
                'cashuBo2FteBhodHRwczovL21pbnQuZXhhbXBsZS5jb21hdWNzYXRhdIGiYWlIAK0mjU0fWCZhcIGjYWEBYXN4QGFjYzEyNDM1ZTdiODQ4NGMzY2YxODUwMTQ5MjE4YWY5MGY3MTZhNTJiZjRhNWVkMzQ3ZTQ4ZWNjMTNmNzczODhhY1ghAkRTgxmeSF1cvtOymmQr7lh5N1q556Yg4R5IukgkIfPP';
            const url = `${ZEUS_ECASH_GIFT_URL}${simpleToken}`;
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = true;
            mockDecodedCashuToken = {
                token: [
                    {
                        mint: 'https://mint.example.com',
                        proofs: []
                    }
                ]
            };

            const result = await handleAnything(url);

            expect(result).toEqual([
                'CashuToken',
                {
                    token: simpleToken,
                    decoded: expect.any(Object)
                }
            ]);
        });

        it('should throw error for zeusln.com/e/ URL with invalid token', async () => {
            const invalidToken = 'notavalidcashutoken';
            const url = `${ZEUS_ECASH_GIFT_URL}${invalidToken}`;
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = false;

            await expect(handleAnything(url)).rejects.toThrow();
        });

        it('should return false for zeusln.com/e/ URL with invalid token from clipboard', async () => {
            const invalidToken = 'notavalidcashutoken';
            const url = `${ZEUS_ECASH_GIFT_URL}${invalidToken}`;
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = false;

            const result = await handleAnything(url, undefined, true);

            expect(result).toBe(false);
        });

        it('should handle zeusln.com/e/ URL with whitespace trimmed', async () => {
            const url = `  ${ZEUS_ECASH_GIFT_URL}${validCashuToken}  `;
            mockProcessBIP21Uri.mockReturnValue({
                value: `${ZEUS_ECASH_GIFT_URL}${validCashuToken}`
            });
            mockIsValidCashuToken = true;
            mockDecodedCashuToken = {
                token: [
                    {
                        mint: 'https://mint.minibits.cash/Bitcoin',
                        proofs: [{ amount: 16 }]
                    }
                ],
                unit: 'sat'
            };

            const result = await handleAnything(url);

            expect(result[0]).toBe('CashuToken');
        });

        it('should not match similar but different URLs', async () => {
            // URL that starts with zeusln.com but not /e/ path
            const url = 'https://zeusln.com/download';
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = false;

            // Should fall through to error since it's not a valid payment method
            await expect(handleAnything(url)).rejects.toThrow();
        });

        it('should not match http:// URLs (only https://)', async () => {
            const url = `http://zeusln.com/e/${validCashuToken}`;
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = false;

            // http:// should not match the https:// pattern
            await expect(handleAnything(url)).rejects.toThrow();
        });

        it.each([
            {
                name: 'wallet.cashu.me',
                url: `https://wallet.cashu.me/?token=${validCashuToken}`
            },
            {
                name: 'wallet.nutstash.app',
                url: `https://wallet.nutstash.app/#${validCashuToken}`
            },
            {
                name: 'arbitrary web wrapper',
                url: `https://example.com/redeem/${validCashuToken}`
            }
        ])('should route to CashuToken for $name URL', async ({ url }) => {
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = true;
            mockDecodedCashuToken = {
                token: [
                    {
                        mint: 'https://mint.minibits.cash/Bitcoin',
                        proofs: [{ amount: 16 }]
                    }
                ],
                unit: 'sat'
            };

            const result = await handleAnything(url);

            expect(result).toEqual([
                'CashuToken',
                {
                    token: validCashuToken,
                    decoded: expect.any(Object)
                }
            ]);
        });

        it('should return true for arbitrary web wrapper URL from clipboard', async () => {
            const url = `https://example.com/redeem/${validCashuToken}`;
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            mockIsValidCashuToken = true;
            mockDecodedCashuToken = {
                token: [
                    {
                        mint: 'https://mint.minibits.cash/Bitcoin',
                        proofs: [{ amount: 16 }]
                    }
                ],
                unit: 'sat'
            };

            const result = await handleAnything(url, undefined, true);

            expect(result).toBe(true);
        });
    });

    describe('WIF private keys', () => {
        const MAINNET_WIF =
            'KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU73sVHnoWn';
        const TESTNET_WIF =
            'cMahea7zqjxrtgAbB7LSGbcQUr1uX1ojuat9jZodMN87JcbXMTcA';

        it('routes a key for the node network to WIFSweeper', async () => {
            mockProcessBIP21Uri.mockReturnValue({ value: TESTNET_WIF });

            const result = await handleAnything(TESTNET_WIF);

            expect(result).toEqual(['WIFSweeper', { wif: TESTNET_WIF }]);
        });

        it('says when a key is for another network', async () => {
            mockProcessBIP21Uri.mockReturnValue({ value: MAINNET_WIF });

            await expect(handleAnything(MAINNET_WIF)).rejects.toThrow(
                'This private key is for a different Bitcoin network than the connected wallet.'
            );
        });

        it('returns false for a key for another network on the clipboard', async () => {
            mockProcessBIP21Uri.mockReturnValue({ value: MAINNET_WIF });

            const result = await handleAnything(MAINNET_WIF, undefined, true);

            expect(result).toBe(false);
        });

        it('keeps the generic error for a malformed WIF-like string', async () => {
            // Right prefix and length, but the checksum does not match
            const malformed = `${TESTNET_WIF.slice(0, -1)}B`;
            mockProcessBIP21Uri.mockReturnValue({ value: malformed });

            await expect(handleAnything(malformed)).rejects.toThrow(
                'Value provided was not a valid Bitcoin address or Lightning Invoice'
            );
        });

        it('keeps the generic error for unrecognized input', async () => {
            mockProcessBIP21Uri.mockReturnValue({ value: 'not a key' });

            await expect(handleAnything('not a key')).rejects.toThrow(
                'Value provided was not a valid Bitcoin address or Lightning Invoice'
            );
        });
    });

    describe('capability-gated routes', () => {
        afterEach(() => {
            delete (settingsStore.settings as any).ecash;
        });

        it('should route an LNURL-withdraw to ChoosePaymentMethod in ecash mode', async () => {
            mockSupportsCashuWallet = true;
            (settingsStore.settings as any).ecash = { enableCashu: true };
            const url = 'https://example.com/api/v1/lnurl/withdraw';
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            const params = {
                tag: 'withdrawRequest',
                callback: 'https://example.com/api/v1/lnurl/withdraw/cb',
                domain: 'example.com',
                k1: 'k1',
                minWithdrawable: 1000,
                maxWithdrawable: 100000
            };
            mockGetLnurlParamsFn.mockResolvedValue(params);

            const result = await handleAnything(url);

            expect(result).toStrictEqual([
                'ChoosePaymentMethod',
                { lnurlParams: params, lightning: url }
            ]);
        });

        it('should route an LNURL-auth login to LnurlAuth when supported', async () => {
            mockSupportsLnurlAuth = true;
            const url = 'https://example.com/lnurlauth?tag=login&k1=abc';
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            const params = {
                tag: 'login',
                domain: 'example.com',
                k1: 'abc'
            };
            mockGetLnurlParamsFn.mockResolvedValue(params);

            const result = await handleAnything(url);

            expect(result).toStrictEqual([
                'LnurlAuth',
                { lnurlParams: params }
            ]);
        });

        it('should route a PSBT to the PSBT screen', async () => {
            mockIsPsbt = true;
            const psbt = 'cHNidP8BAHECAAAAAQ==';
            mockProcessBIP21Uri.mockReturnValue({ value: psbt });

            const result = await handleAnything(psbt);

            expect(result).toStrictEqual(['PSBT', { psbt }]);
        });

        it('should route a raw transaction hex to the TxHex screen', async () => {
            mockIsValidTxHex = true;
            const txHex = '0200000001abcdef';
            mockProcessBIP21Uri.mockReturnValue({ value: txHex });

            const result = await handleAnything(txHex);

            expect(result).toStrictEqual(['TxHex', { txHex }]);
        });

        it('should route an xpub to ImportAccount when accounts are supported', async () => {
            mockSupportsAccounts = true;
            mockIsValidXpub = true;
            const xpub =
                'xpub6CUGRUonZSQ4TWtTMmzXdrXDtypWKiKrhko4egpiMZbpiaQL2jkwSB1icqYh2cfDfVxdx4df189oLKnC5fSwqPfgyP3hooxujYzAu3fDVmz';
            mockProcessBIP21Uri.mockReturnValue({ value: xpub });

            const result = await handleAnything(xpub);

            expect(result).toStrictEqual([
                'ImportAccount',
                { extended_public_key: xpub }
            ]);
        });

        it('should route a JSON wallet export to ImportAccount without an address type', async () => {
            mockSupportsAccounts = true;
            mockIsJsonWalletExport = true;
            const value = JSON.stringify({
                MasterFingerprint: '73C5DA0A',
                ExtPubKey:
                    'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDGf31mGDtKsAYz2oz2AGutZYs'
            });
            mockProcessBIP21Uri.mockReturnValue({ value });

            const result = await handleAnything(value);

            expect(result).toStrictEqual([
                'ImportAccount',
                {
                    extended_public_key:
                        'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDGf31mGDtKsAYz2oz2AGutZYs',
                    master_key_fingerprint: '73C5DA0A'
                }
            ]);
        });

        it.each([
            ['nested SegWit', 2],
            ['Taproot', 4]
        ])(
            'should pass a %s address type from a JSON wallet export to ImportAccount',
            async (_name, addressType) => {
                mockSupportsAccounts = true;
                mockIsJsonWalletExport = true;
                const value = JSON.stringify({
                    MasterFingerprint: '73C5DA0A',
                    ExtPubKey: 'xpubtest',
                    AddressType: addressType
                });
                mockProcessBIP21Uri.mockReturnValue({ value });

                const result = await handleAnything(value);

                expect(result).toStrictEqual([
                    'ImportAccount',
                    {
                        extended_public_key: 'xpubtest',
                        master_key_fingerprint: '73C5DA0A',
                        address_type: addressType
                    }
                ]);
            }
        );

        it.each([0, 3, 99, '2'])(
            'should ignore an unsupported address type %p in a JSON wallet export',
            async (addressType) => {
                mockSupportsAccounts = true;
                mockIsJsonWalletExport = true;
                const value = JSON.stringify({
                    MasterFingerprint: '73C5DA0A',
                    ExtPubKey: 'xpubtest',
                    AddressType: addressType
                });
                mockProcessBIP21Uri.mockReturnValue({ value });

                const result = await handleAnything(value);

                expect(result).toStrictEqual([
                    'ImportAccount',
                    {
                        extended_public_key: 'xpubtest',
                        master_key_fingerprint: '73C5DA0A'
                    }
                ]);
            }
        );

        it('should route a BOLT 12 withdrawal request to WithdrawalRequestInfo when supported', async () => {
            mockSupportsWithdrawalRequests = true;
            mockIsValidWithdrawalRequest = true;
            const request = 'lnr1qqtestwithdrawalrequest';
            mockProcessBIP21Uri.mockReturnValue({ value: request });

            const result = await handleAnything(request);

            expect(result).toStrictEqual([
                'WithdrawalRequestInfo',
                { bolt12: request }
            ]);
        });
        it('should route an LNURL-withdraw to Receive when Cashu is supported but disabled', async () => {
            mockSupportsCashuWallet = true;
            (settingsStore.settings as any).ecash = { enableCashu: false };
            const url = 'https://example.com/api/v1/lnurl/withdraw';
            mockProcessBIP21Uri.mockReturnValue({ value: url });
            const params = {
                tag: 'withdrawRequest',
                callback: 'https://example.com/api/v1/lnurl/withdraw/cb',
                domain: 'example.com',
                k1: 'k1',
                minWithdrawable: 1000,
                maxWithdrawable: 100000
            };
            mockGetLnurlParamsFn.mockResolvedValue(params);

            const result = await handleAnything(url);

            expect(result).toStrictEqual(['Receive', { lnurlParams: params }]);
        });

        it('should alert instead of routing an LNURL-auth login when unsupported', async () => {
            const alertSpy = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => void 0);
            try {
                const url = 'https://example.com/lnurlauth?tag=login&k1=abc';
                mockProcessBIP21Uri.mockReturnValue({ value: url });
                mockGetLnurlParamsFn.mockResolvedValue({
                    tag: 'login',
                    domain: 'example.com',
                    k1: 'abc'
                });

                const result = await handleAnything(url);

                expect(result).toBeUndefined();
                expect(alertSpy).toHaveBeenCalledTimes(1);
            } finally {
                alertSpy.mockRestore();
            }
        });

        describe('Keystore wallet export', () => {
            // a Passport export, as in AddressUtils.test.ts
            const PASSPORT_EXPORT =
                '{"keystore": {"ckcc_xpub": "xpub6CikkQWpo5GK4aDK8KCkmZcHKdANfNorMPfVz2QoS4x6FMg38SeTahR8i666uEUk1ZoZhyM5uctHf1Rpddbbf4YpoaVcieYvZWRG6UU7gzN", "xpub": "zpub6rPHMjrf6SMGmAbYo2n1BjoHfZTGYcnrBchwYpCaC5hrMZJVdkyappjQkW1Gu3napr3BCvYCpwbPRaex52RdFXv2YFtTtUBu6xYYscVK2n9", "label": "Passport (AB88DE89)", "ckcc_xfp": 2313062571, "type": "hardware", "hw_type": "passport", "derivation": "m/84\'/0\'/0\'"}, "wallet_type": "standard", "use_encryption": false, "seed_version": 17}';

            beforeEach(() => {
                mockIsKeystoreWalletExport = true;
                mockProcessBIP21Uri.mockReturnValue({ value: PASSPORT_EXPORT });
            });

            it('should route it to ImportAccount when accounts are supported', async () => {
                mockSupportsAccounts = true;

                const result = await handleAnything(PASSPORT_EXPORT);

                expect(result).toStrictEqual([
                    'ImportAccount',
                    {
                        name: 'Passport (AB88DE89)',
                        extended_public_key:
                            'zpub6rPHMjrf6SMGmAbYo2n1BjoHfZTGYcnrBchwYpCaC5hrMZJVdkyappjQkW1Gu3napr3BCvYCpwbPRaex52RdFXv2YFtTtUBu6xYYscVK2n9',
                        master_key_fingerprint: 'AB88DE89'
                    }
                ]);
            });

            it('should not route it to ImportAccount when accounts are unsupported', async () => {
                await expect(handleAnything(PASSPORT_EXPORT)).rejects.toThrow(
                    localeString('utils.handleAnything.notValid')
                );
            });
        });

        it('should not route an xpub to ImportAccount when accounts are unsupported', async () => {
            mockIsValidXpub = true;
            const xpub =
                'xpub6CUGRUonZSQ4TWtTMmzXdrXDtypWKiKrhko4egpiMZbpiaQL2jkwSB1icqYh2cfDfVxdx4df189oLKnC5fSwqPfgyP3hooxujYzAu3fDVmz';
            mockProcessBIP21Uri.mockReturnValue({ value: xpub });

            await expect(handleAnything(xpub)).rejects.toThrow();
        });

        it('should not route a BOLT 12 withdrawal request when unsupported', async () => {
            mockIsValidWithdrawalRequest = true;
            const request = 'lnr1qqtestwithdrawalrequest';
            mockProcessBIP21Uri.mockReturnValue({ value: request });

            await expect(handleAnything(request)).rejects.toThrow();
        });
    });

    describe('CREQ payment requests', () => {
        it('should route standalone CREQ to CREQPayment', async () => {
            const creq = 'creqAoWFhZA';
            mockProcessBIP21Uri.mockReturnValue({ value: creq });

            const result = await handleAnything(creq);
            expect(result).toEqual([
                'CREQPayment',
                {
                    creqParams: expect.objectContaining({ amount: 100 }),
                    creqString: creq
                }
            ]);
        });

        it('should route BIP-21 with creq-only to CREQPayment', async () => {
            const creq = 'creqAoWFhZA';
            mockProcessBIP21Uri.mockReturnValue({
                value: '',
                creq
            });

            const result = await handleAnything('bitcoin:?creq=' + creq);
            expect(result).toEqual([
                'CREQPayment',
                {
                    creqParams: expect.objectContaining({ amount: 100 }),
                    creqString: creq
                }
            ]);
        });

        it('should route BIP-21 with creq + lightning to ChoosePaymentMethod', async () => {
            const creq = 'creqAoWFhZA';
            mockProcessBIP21Uri.mockReturnValue({
                value: '',
                lightning: 'lnbc1234',
                creq
            });

            const result = await handleAnything(
                'bitcoin:?lightning=lnbc1234&creq=' + creq
            );
            expect(result).toEqual([
                'ChoosePaymentMethod',
                expect.objectContaining({
                    lightning: 'lnbc1234',
                    creqParams: expect.objectContaining({ amount: 100 }),
                    creqString: creq
                })
            ]);
        });

        it("should route Numo's uppercase NUT-26 creq + lightning URI to ChoosePaymentMethod", async () => {
            const creq = 'CREQB1QYQQSE3CV93KYDENVGPQ';
            mockProcessBIP21Uri.mockReturnValue({
                value: '',
                lightning: 'LNBC210N1XYZ',
                creq
            });

            const result = await handleAnything(
                'BITCOIN:?LIGHTNING=LNBC210N1XYZ&CREQ=' + creq
            );
            expect(result).toEqual([
                'ChoosePaymentMethod',
                expect.objectContaining({
                    lightning: 'LNBC210N1XYZ',
                    creqParams: expect.objectContaining({ amount: 100 }),
                    creqString: creq
                })
            ]);
        });

        it('should still offer the other methods when the creq does not decode', async () => {
            (decodeCREQ as jest.Mock).mockRejectedValueOnce(
                new Error('Invalid prefix')
            );
            mockProcessBIP21Uri.mockReturnValue({
                value: '',
                lightning: 'lnbc1234',
                creq: 'creqAbroken'
            });

            const result = await handleAnything(
                'bitcoin:?lightning=lnbc1234&creq=creqAbroken'
            );
            expect(result).toEqual([
                'ChoosePaymentMethod',
                expect.objectContaining({
                    lightning: 'lnbc1234',
                    creqParams: undefined,
                    creqString: undefined
                })
            ]);
        });
    });

    describe('isClipboardValue', () => {
        it('returns false instead of rejecting when URI parsing throws', async () => {
            mockProcessBIP21Uri.mockImplementation(() => {
                throw new URIError('URI malformed');
            });

            await expect(isClipboardValue('bitcoin:?label=100%')).resolves.toBe(
                false
            );
        });
    });
});

describe('classifyBtcPayConfigUrl', () => {
    it('should classify a public https host with no warnings', () => {
        const result = classifyBtcPayConfigUrl(
            'https://btcpay.example.com:8080/lnd.config?token=12345678901'
        );
        expect(result).toEqual({
            valid: true,
            url: 'https://btcpay.example.com:8080/lnd.config?token=12345678901',
            host: 'btcpay.example.com',
            isOnion: false,
            isLoopback: false,
            isPrivate: false,
            isCleartext: false
        });
    });

    it('should flag a public http host as cleartext', () => {
        const result = classifyBtcPayConfigUrl(
            'http://btcpay.example.com/lnd.config'
        );
        expect(result.valid).toBe(true);
        expect(result.isCleartext).toBe(true);
        expect(result.isPrivate).toBe(false);
    });

    it('should classify loopback hosts, including IPv4 shorthand and IPv6', () => {
        for (const url of [
            'http://127.0.0.1:8080/lnd.config',
            'http://127.1/lnd.config', // WHATWG canonicalizes to 127.0.0.1
            'http://localhost:8080/lnd.config',
            'http://[::1]:8080/lnd.config'
        ]) {
            const result = classifyBtcPayConfigUrl(url);
            expect(result.valid).toBe(true);
            expect(result.isLoopback).toBe(true);
            expect(result.isPrivate).toBe(true);
            expect(result.isCleartext).toBe(false);
        }
    });

    it('should NOT classify DNS names with numeric labels as loopback or private', () => {
        // 127.evil.com is a legal subdomain; treating it as loopback would
        // suppress the cleartext warning and skip Tor for an attacker host.
        for (const host of [
            '127.evil.com',
            '10.evil.com',
            '192.168.evil.com',
            '172.16.evil.com',
            '169.254.evil.com'
        ]) {
            const result = classifyBtcPayConfigUrl(`http://${host}/lnd.config`);
            expect(result.valid).toBe(true);
            expect(result.isLoopback).toBe(false);
            expect(result.isPrivate).toBe(false);
            expect(result.isCleartext).toBe(true);
        }
    });

    it('should classify literal private-range hosts as private but not loopback', () => {
        for (const host of [
            '10.0.0.1',
            '192.168.1.5',
            '172.31.255.254',
            '169.254.10.10',
            'btcpay.local',
            '[fe80::1]'
        ]) {
            const result = classifyBtcPayConfigUrl(`http://${host}/lnd.config`);
            expect(result.valid).toBe(true);
            expect(result.isPrivate).toBe(true);
            expect(result.isLoopback).toBe(false);
            expect(result.isCleartext).toBe(true);
        }
    });

    it('should classify onion services as onion, never cleartext', () => {
        const result = classifyBtcPayConfigUrl(
            'http://btcpayjyzu7pbeqm2u2rq2vauwzrb3jyxnf2yzr35gij7qcdyxl7qd.onion/lnd.config'
        );
        expect(result.valid).toBe(true);
        expect(result.isOnion).toBe(true);
        expect(result.isCleartext).toBe(false);
    });

    it('should return the canonicalized URL with the host lowercased', () => {
        const result = classifyBtcPayConfigUrl(
            '  https://BTCPay.Example.COM/lnd.config '
        );
        expect(result.valid).toBe(true);
        expect(result.host).toBe('btcpay.example.com');
        expect(result.url).toBe('https://btcpay.example.com/lnd.config');
    });

    it('should reject URLs with embedded credentials', () => {
        for (const url of [
            'https://btcpay.trusted.com@evil.example/lnd.config',
            'https://btcpay.trusted.com:x@evil.example/lnd.config',
            'https://:hunter2@btcpay.example.com/lnd.config'
        ]) {
            expect(classifyBtcPayConfigUrl(url).valid).toBe(false);
        }
    });

    it('should reject malformed, empty, and non-http(s) URLs', () => {
        for (const url of [
            undefined,
            '',
            'not-a-valid-url/lnd.config',
            'ftp://btcpay.example.com/lnd.config',
            'file:///etc/passwd',
            'ws://btcpay.example.com/lnd.config'
        ]) {
            expect(classifyBtcPayConfigUrl(url).valid).toBe(false);
        }
    });
});
