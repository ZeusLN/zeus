// CURRENCY_KEYS marks which rates sources serve each currency, and the
// currency pickers only offer a currency under a source listed in its
// supportedSources. A currency marked for a source that does not serve it
// can be selected but never gets a rate. The feed lists below were taken
// on 2026-12-07 from https://rates.zeusln.com/api/rates (currencyPair
// values) and https://api.yadio.io/exrates/BTC (non-null BTC entries).

jest.mock('react-native-biometrics', () => ({ BiometryType: {} }));
jest.mock('react-native-blob-util', () => ({
    fs: {
        dirs: { LibraryDir: '/lib', DocumentDir: '/docs' }
    }
}));
jest.mock('react-native-encrypted-storage', () => ({
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {}
}));
jest.mock('../utils/BiometricUtils', () => ({
    getSupportedBiometryType: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/MigrationUtils', () => ({}));
jest.mock('../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: {}
}));
jest.mock('../utils/LdkNodeUtils', () => ({
    DEFAULT_SCORER_URL: '',
    DEFAULT_VSS_SERVER: '',
    getDefaultEsploraServer: jest.fn().mockReturnValue(''),
    getDefaultRgsServer: jest.fn().mockReturnValue('')
}));
jest.mock('./Stores', () => ({
    settingsStore: { settings: {} }
}));

import { CURRENCY_KEYS } from './SettingsStore';

const ZEUS_FEED = [
    'AED',
    'ALL',
    'ANG',
    'AOA',
    'ARS',
    'AUD',
    'BDT',
    'BHD',
    'BIF',
    'BMD',
    'BOB',
    'BRL',
    'BWP',
    'BZD',
    'CAD',
    'CDF',
    'CHF',
    'CLP',
    'CNY',
    'COP',
    'CRC',
    'CUP',
    'CZK',
    'DJF',
    'DKK',
    'DOP',
    'DZD',
    'EGP',
    'ETB',
    'EUR',
    'GBP',
    'GEL',
    'GHS',
    'GNF',
    'GTQ',
    'HKD',
    'HNL',
    'HUF',
    'ILS',
    'INR',
    'IRR',
    'ISK',
    'JMD',
    'JOD',
    'JPY',
    'KES',
    'KGS',
    'KRW',
    'KZT',
    'LBP',
    'LKR',
    'LSL',
    'MAD',
    'MGA',
    'MRU',
    'MWK',
    'MXN',
    'MYR',
    'NAD',
    'NGN',
    'NIO',
    'NOK',
    'NPR',
    'NZD',
    'OMR',
    'PAB',
    'PEN',
    'PHP',
    'PKR',
    'PLN',
    'PYG',
    'QAR',
    'RON',
    'RSD',
    'RUB',
    'RWF',
    'SAR',
    'SEK',
    'SGD',
    'SZL',
    'THB',
    'TND',
    'TRY',
    'TTD',
    'TWD',
    'TZS',
    'UAH',
    'UGX',
    'USD',
    'UYU',
    'UZS',
    'VES',
    'VND',
    'XAF',
    'XAG',
    'XAU',
    'XOF',
    'ZAR',
    'ZMW'
];

const YADIO_FEED = [
    'AED',
    'AFN',
    'ALL',
    'AMD',
    'ANG',
    'AOA',
    'ARS',
    'AUD',
    'AWG',
    'AZN',
    'BAM',
    'BBD',
    'BDT',
    'BHD',
    'BIF',
    'BMD',
    'BND',
    'BOB',
    'BRL',
    'BSD',
    'BTC',
    'BTN',
    'BWP',
    'BYN',
    'BZD',
    'CAD',
    'CDF',
    'CHF',
    'CLP',
    'CNY',
    'COP',
    'CRC',
    'CUP',
    'CVE',
    'CZK',
    'DJF',
    'DKK',
    'DOP',
    'DZD',
    'EGP',
    'ERN',
    'ETB',
    'EUR',
    'FKP',
    'GBP',
    'GEL',
    'GGP',
    'GHS',
    'GIP',
    'GMD',
    'GNF',
    'GTQ',
    'HKD',
    'HNL',
    'HTG',
    'HUF',
    'IDR',
    'ILS',
    'IMP',
    'INR',
    'IQD',
    'IRR',
    'IRT',
    'ISK',
    'JEP',
    'JMD',
    'JOD',
    'JPY',
    'KES',
    'KGS',
    'KMF',
    'KRW',
    'KWD',
    'KYD',
    'KZT',
    'LAK',
    'LBP',
    'LKR',
    'LRD',
    'LSL',
    'LYD',
    'MAD',
    'MDL',
    'MGA',
    'MKD',
    'MLC',
    'MNT',
    'MOP',
    'MRU',
    'MWK',
    'MXN',
    'MYR',
    'MZN',
    'NAD',
    'NGN',
    'NIO',
    'NOK',
    'NPR',
    'NZD',
    'OMR',
    'PAB',
    'PEN',
    'PHP',
    'PKR',
    'PLN',
    'PYG',
    'QAR',
    'RON',
    'RSD',
    'RUB',
    'RWF',
    'SAR',
    'SDG',
    'SEK',
    'SGD',
    'SHP',
    'SLE',
    'SYP',
    'SZL',
    'THB',
    'TJS',
    'TMT',
    'TND',
    'TRY',
    'TTD',
    'TWD',
    'TZS',
    'UAH',
    'UGX',
    'USD',
    'UYU',
    'UZS',
    'VES',
    'VND',
    'XAF',
    'XAG',
    'XAU',
    'XCD',
    'XCG',
    'XOF',
    'XPF',
    'XPT',
    'YER',
    'ZAR',
    'ZMW'
];

const currenciesFor = (source: string) =>
    CURRENCY_KEYS.filter((c) =>
        (c.supportedSources as string[]).includes(source)
    ).map((c) => c.value);

describe('CURRENCY_KEYS supportedSources', () => {
    it('only marks currencies the ZEUS rates feed serves as Zeus', () => {
        expect(
            currenciesFor('Zeus').filter((c) => !ZEUS_FEED.includes(c))
        ).toEqual([]);
    });

    it('only marks currencies the Yadio feed serves as Yadio', () => {
        expect(
            currenciesFor('Yadio').filter((c) => !YADIO_FEED.includes(c))
        ).toEqual([]);
    });

    it('offers IDR under Yadio only', () => {
        expect(currenciesFor('Yadio')).toContain('IDR');
        expect(currenciesFor('Zeus')).not.toContain('IDR');
    });

    it('keeps the BGN entry but offers it under no source', () => {
        const bgn = CURRENCY_KEYS.find((c) => c.value === 'BGN');
        expect(bgn).toBeDefined();
        expect(bgn!.supportedSources).toEqual([]);
    });
});
