import {
    processSatsAmount,
    shouldHideMillisatoshiAmounts,
    shouldUseSatsSymbol,
    getSatsUnitLabel,
    getLocalizedSatsUnitLabel,
    getUnformattedAmount,
    getRawAmountFromSats,
    getAmountFromSats,
    getFormattedAmount,
    getFeePercentage,
    getSatAmount,
    feeLimitSatsToMaxRoutingFeeMsat,
    getFeeLimitSatsFromPercent,
    defaultMaxRoutingFeeMsat,
    isWholeSatAmount,
    satsToMillisats
} from './AmountUtils';
import { settingsStore, fiatStore, unitsStore } from '../stores/Stores';
import { SATS_PER_BTC } from './BitcoinConstants';

jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => {
        const translations: { [key: string]: string } = {
            'general.disabled': 'Disabled',
            'general.fiatRateNotAvailable':
                'Rate for selected currency not available',
            'general.errorFetchingFiatRates': 'Error fetching fiat rates',
            'general.notAvailable': 'N/A',
            'general.sats': '聪'
        };
        return translations[key] || key;
    }
}));

jest.mock('../stores/Stores', () => {
    const mockUnitsStore = { units: 'sats' };
    const mockSettingsStore = {
        settings: {
            display: {
                showMillisatoshiAmounts: true,
                removeDecimalSpaces: false,
                showAllDecimalPlaces: false
            },
            fiat: 'USD'
        }
    };
    const mockFiatStore = {
        symbolLookup: () => ({
            decimalPlaces: 2
        }),
        fiatRates: [
            {
                code: 'USD',
                rate: 50000,
                cryptoCode: 'BTC',
                currencyPair: 'USD/BTC'
            },
            {
                code: 'EUR',
                rate: 45000,
                cryptoCode: 'BTC',
                currencyPair: 'EUR/BTC'
            }
        ],
        getSymbol: () => ({
            symbol: '$',
            space: false,
            rtl: false,
            separatorSwap: false,
            decimalPlaces: 2
        })
    };
    return {
        settingsStore: mockSettingsStore,
        fiatStore: mockFiatStore,
        unitsStore: mockUnitsStore
    };
});

describe('AmountUtils', () => {
    beforeEach(() => {
        // Reset to default state before each test
        (settingsStore as any).settings = {
            display: {
                showMillisatoshiAmounts: true
            }
        };
    });

    describe('processSatsAmount', () => {
        describe('when showMillisatoshiAmounts is true', () => {
            beforeEach(() => {
                (
                    settingsStore as any
                ).settings.display.showMillisatoshiAmounts = true;
            });

            it('should not round amounts with decimals when roundAmount is false', () => {
                const result = processSatsAmount('1234.567', false);
                expect(result.displayAmount).toBe('1,234.567');
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should not round amounts with decimals when roundAmount is true', () => {
                const result = processSatsAmount('1234.567', true);
                expect(result.displayAmount).toBe('1,234.567');
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should handle whole numbers correctly', () => {
                const result = processSatsAmount('1234', false);
                expect(result.displayAmount).toBe('1,234');
                expect(result.shouldShowRounding).toBe(false);
            });
        });

        describe('when showMillisatoshiAmounts is false', () => {
            beforeEach(() => {
                (
                    settingsStore as any
                ).settings.display.showMillisatoshiAmounts = false;
            });

            it('should round amounts with decimals when roundAmount is false', () => {
                const result = processSatsAmount('1234.567', false);
                expect(result.displayAmount).toBe('1,235');
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should round amounts with decimals when roundAmount is true and show rounding indicator', () => {
                const result = processSatsAmount('1234.567', true);
                expect(result.displayAmount).toBe('1,235');
                expect(result.shouldShowRounding).toBe(true);
            });

            it('should handle whole numbers correctly', () => {
                const result = processSatsAmount('1234', false);
                expect(result.displayAmount).toBe('1,234');
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should round 0.5 up correctly', () => {
                const result = processSatsAmount('1234.5', false);
                expect(result.displayAmount).toBe('1,235');
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should round 0.4 down correctly', () => {
                const result = processSatsAmount('1234.4', false);
                expect(result.displayAmount).toBe('1,234');
                expect(result.shouldShowRounding).toBe(false);
            });
        });

        describe('edge cases', () => {
            it('should handle undefined settings gracefully', () => {
                (settingsStore as any).settings = undefined;
                const result = processSatsAmount('1234.567', false);
                expect(result.displayAmount).toBe('1,235'); // Should round when settings are undefined
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should handle null settings gracefully', () => {
                (settingsStore as any).settings = null;
                const result = processSatsAmount('1234.567', false);
                expect(result.displayAmount).toBe('1,235'); // Should round when settings are null
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should handle missing display settings gracefully', () => {
                (settingsStore as any).settings = {};
                const result = processSatsAmount('1234.567', false);
                expect(result.displayAmount).toBe('1,235'); // Should round when display settings are missing
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should handle string numbers correctly', () => {
                (
                    settingsStore as any
                ).settings.display.showMillisatoshiAmounts = false;
                const result = processSatsAmount(1234.567, false);
                expect(result.displayAmount).toBe('1,235');
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should handle comma-separated numbers correctly when hideMsats is enabled', () => {
                (
                    settingsStore as any
                ).settings.display.showMillisatoshiAmounts = false;
                const result = processSatsAmount('4,539,039,877.452', false);
                expect(result.displayAmount).toBe('4,539,039,877');
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should preserve decimals and format with commas when hideMsats is disabled', () => {
                (
                    settingsStore as any
                ).settings.display.showMillisatoshiAmounts = true;
                const result = processSatsAmount('4,539,039,877.452', false);
                expect(result.displayAmount).toBe('4,539,039,877.452');
                expect(result.shouldShowRounding).toBe(false);
            });

            it('should round and format with commas when hideMsats is enabled and roundAmount is true', () => {
                (
                    settingsStore as any
                ).settings.display.showMillisatoshiAmounts = false;
                const result = processSatsAmount('4,539,039,877.452', true);
                expect(result.displayAmount).toBe('4,539,039,877');
                expect(result.shouldShowRounding).toBe(true);
            });
        });
    });

    describe('shouldHideMillisatoshiAmounts', () => {
        it('should return false when showMillisatoshiAmounts is true', () => {
            (settingsStore as any).settings.display.showMillisatoshiAmounts =
                true;
            expect(shouldHideMillisatoshiAmounts()).toBe(false);
        });

        it('should return true when showMillisatoshiAmounts is false', () => {
            (settingsStore as any).settings.display.showMillisatoshiAmounts =
                false;
            expect(shouldHideMillisatoshiAmounts()).toBe(true);
        });

        it('should return true when settings are undefined', () => {
            (settingsStore as any).settings = undefined;
            expect(shouldHideMillisatoshiAmounts()).toBe(true);
        });

        it('should return true when display settings are missing', () => {
            (settingsStore as any).settings = {};
            expect(shouldHideMillisatoshiAmounts()).toBe(true);
        });
    });

    describe('shouldUseSatsSymbol', () => {
        it('returns true when useSatsSymbol is true', () => {
            (settingsStore as any).settings = {
                display: { useSatsSymbol: true }
            };
            expect(shouldUseSatsSymbol()).toBe(true);
        });

        it('returns false when useSatsSymbol is false', () => {
            (settingsStore as any).settings = {
                display: { useSatsSymbol: false }
            };
            expect(shouldUseSatsSymbol()).toBe(false);
        });

        it('defaults to true when the setting is undefined', () => {
            (settingsStore as any).settings = { display: {} };
            expect(shouldUseSatsSymbol()).toBe(true);
        });

        it('defaults to true when settings are undefined', () => {
            (settingsStore as any).settings = undefined;
            expect(shouldUseSatsSymbol()).toBe(true);
        });
    });

    describe('getSatsUnitLabel', () => {
        describe('symbol mode (default)', () => {
            beforeEach(() => {
                (settingsStore as any).settings = {
                    display: { useSatsSymbol: true }
                };
            });

            it('returns β for singular amounts', () => {
                expect(getSatsUnitLabel(false)).toBe('β');
            });

            it('returns β for plural amounts', () => {
                expect(getSatsUnitLabel(true)).toBe('β');
            });
        });

        describe('word mode', () => {
            beforeEach(() => {
                (settingsStore as any).settings = {
                    display: { useSatsSymbol: false }
                };
            });

            it('returns "sat" for singular amounts', () => {
                expect(getSatsUnitLabel(false)).toBe('sat');
            });

            it('returns "sats" for plural amounts', () => {
                expect(getSatsUnitLabel(true)).toBe('sats');
            });
        });

        describe('useSymbol override', () => {
            it('forces symbol mode even when setting is false', () => {
                (settingsStore as any).settings = {
                    display: { useSatsSymbol: false }
                };
                expect(getSatsUnitLabel(true, true)).toBe('β');
            });

            it('forces word mode even when setting is true', () => {
                (settingsStore as any).settings = {
                    display: { useSatsSymbol: true }
                };
                expect(getSatsUnitLabel(true, false)).toBe('sats');
                expect(getSatsUnitLabel(false, false)).toBe('sat');
            });
        });
    });

    describe('getLocalizedSatsUnitLabel', () => {
        it('returns β in symbol mode regardless of plural', () => {
            (settingsStore as any).settings = {
                display: { useSatsSymbol: true }
            };
            expect(getLocalizedSatsUnitLabel()).toBe('β');
            expect(getLocalizedSatsUnitLabel(false)).toBe('β');
        });

        it('defaults to β when the setting is undefined', () => {
            (settingsStore as any).settings = { display: {} };
            expect(getLocalizedSatsUnitLabel()).toBe('β');
        });

        it('returns the translated general.sats word in word mode', () => {
            (settingsStore as any).settings = {
                display: { useSatsSymbol: false }
            };
            expect(getLocalizedSatsUnitLabel()).toBe('聪');
            expect(getLocalizedSatsUnitLabel(true)).toBe('聪');
        });

        it('returns "sat" for a single sat in word mode', () => {
            (settingsStore as any).settings = {
                display: { useSatsSymbol: false }
            };
            expect(getLocalizedSatsUnitLabel(false)).toBe('sat');
        });
    });

    describe('getUnformattedAmount', () => {
        beforeEach(() => {
            // Reset mocks before each test
            (unitsStore as any).units = 'sats';
            (settingsStore as any).settings = {
                fiat: 'USD',
                display: {
                    removeDecimalSpaces: false,
                    showAllDecimalPlaces: false
                }
            };
            (fiatStore as any).fiatRates = [
                {
                    code: 'USD',
                    rate: 50000,
                    cryptoCode: 'BTC',
                    currencyPair: 'USD/BTC'
                },
                {
                    code: 'EUR',
                    rate: 45000,
                    cryptoCode: 'BTC',
                    currencyPair: 'EUR/BTC'
                }
            ];
            (fiatStore as any).getSymbol = () => ({
                symbol: '$',
                space: false,
                rtl: false,
                separatorSwap: false,
                decimalPlaces: 2
            });
        });

        describe('BTC unit', () => {
            it('converts sats to BTC correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getUnformattedAmount({
                    sats: SATS_PER_BTC
                });
                expect(result.amount).toBe('1');
                expect(result.unit).toBe('BTC');
                expect(result.negative).toBe(false);
                expect(result.space).toBe(false);
            });

            it('converts partial BTC correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getUnformattedAmount({
                    sats: 100000000 / 2 // 0.5 BTC
                });
                expect(result.amount).toBe('0.5');
                expect(result.unit).toBe('BTC');
            });

            it('handles small amounts correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getUnformattedAmount({
                    sats: 1000
                });
                expect(result.amount).toBe('0.00001');
                expect(result.unit).toBe('BTC');
            });

            it('handles negative values', () => {
                (unitsStore as any).units = 'BTC';
                const result = getUnformattedAmount({
                    sats: -SATS_PER_BTC
                });
                expect(result.amount).toBe('1');
                expect(result.unit).toBe('BTC');
                expect(result.negative).toBe(true);
            });

            it('respects showAllDecimalPlaces flag', () => {
                (unitsStore as any).units = 'BTC';
                (settingsStore as any).settings.display = {
                    showAllDecimalPlaces: true
                };
                const result = getUnformattedAmount({
                    sats: 100000000
                });
                expect(result.amount).toBe('1.00000000');
            });
        });

        describe('sats unit', () => {
            it('returns sats as string', () => {
                (unitsStore as any).units = 'sats';
                const result = getUnformattedAmount({
                    sats: 1000
                });
                expect(result.amount).toBe('1000');
                expect(result.unit).toBe('sats');
                expect(result.negative).toBe(false);
            });

            it('handles singular sat correctly', () => {
                (unitsStore as any).units = 'sats';
                const result = getUnformattedAmount({
                    sats: 1
                });
                expect(result.amount).toBe('1');
                expect(result.unit).toBe('sats');
                expect(result.plural).toBe(false);
            });

            it('handles plural sats correctly', () => {
                (unitsStore as any).units = 'sats';
                const result = getUnformattedAmount({
                    sats: 2
                });
                expect(result.amount).toBe('2');
                expect(result.unit).toBe('sats');
                expect(result.plural).toBe(true);
            });

            it('handles negative sats', () => {
                (unitsStore as any).units = 'sats';
                const result = getUnformattedAmount({
                    sats: -1000
                });
                expect(result.amount).toBe('1000');
                expect(result.unit).toBe('sats');
                expect(result.negative).toBe(true);
            });

            it('handles string input', () => {
                (unitsStore as any).units = 'sats';
                const result = getUnformattedAmount({
                    sats: '5000'
                });
                expect(result.amount).toBe('5000');
                expect(result.unit).toBe('sats');
            });
        });

        describe('fiat unit', () => {
            it('converts to fiat correctly', () => {
                (unitsStore as any).units = 'fiat';
                const result = getUnformattedAmount({
                    sats: SATS_PER_BTC
                });
                expect(result.amount).toBe('50000.00');
                expect(result.unit).toBe('fiat');
                expect(result.symbol).toBe('$');
                expect(result.negative).toBe(false);
                expect(result.space).toBe(false);
            });

            it('handles partial amounts correctly', () => {
                (unitsStore as any).units = 'fiat';
                const result = getUnformattedAmount({
                    sats: SATS_PER_BTC / 2 // 0.5 BTC
                });
                expect(result.amount).toBe('25000.00');
                expect(result.unit).toBe('fiat');
            });

            it('handles negative fiat values', () => {
                (unitsStore as any).units = 'fiat';
                const result = getUnformattedAmount({
                    sats: -SATS_PER_BTC
                });
                expect(result.amount).toBe('50000.00');
                expect(result.unit).toBe('fiat');
                expect(result.negative).toBe(true);
            });

            it('handles different fiat currencies', () => {
                (unitsStore as any).units = 'fiat';
                (settingsStore as any).settings.fiat = 'EUR';
                (fiatStore as any).getSymbol = () => ({
                    symbol: '€',
                    space: true,
                    rtl: false,
                    separatorSwap: false,
                    decimalPlaces: 2
                });
                const result = getUnformattedAmount({
                    sats: SATS_PER_BTC
                });
                expect(result.amount).toBe('45000.00');
                expect(result.symbol).toBe('€');
                expect(result.space).toBe(true);
            });

            it('handles custom decimal places', () => {
                (unitsStore as any).units = 'fiat';
                (fiatStore as any).getSymbol = () => ({
                    symbol: '¥',
                    space: false,
                    rtl: false,
                    separatorSwap: false,
                    decimalPlaces: 0
                });
                const result = getUnformattedAmount({
                    sats: SATS_PER_BTC
                });
                expect(result.amount).toBe('50000');
            });

            it('returns error when fiat is not set', () => {
                (unitsStore as any).units = 'fiat';
                (settingsStore as any).settings.fiat = undefined;
                const result = getUnformattedAmount({
                    sats: 1000
                });
                expect(result.amount).toBe('Disabled');
                expect(result.unit).toBe('fiat');
                expect(result.symbol).toBe('$');
                expect(result.error).toBe(
                    'Rate for selected currency not available'
                );
            });

            it('returns error when fiat rates are not available', () => {
                (unitsStore as any).units = 'fiat';
                (fiatStore as any).fiatRates = undefined;
                const result = getUnformattedAmount({
                    sats: 1000
                });
                expect(result.amount).toBe('Disabled');
                expect(result.unit).toBe('fiat');
                expect(result.error).toBe('Error fetching fiat rates');
            });

            it('returns error when rate for currency is not available', () => {
                (unitsStore as any).units = 'fiat';
                (fiatStore as any).fiatRates = [
                    {
                        code: 'EUR',
                        rate: 45000,
                        cryptoCode: 'BTC',
                        currencyPair: 'EUR/BTC'
                    }
                ];
                const result = getUnformattedAmount({
                    sats: 1000
                });
                expect(result.amount).toBe('Disabled');
                expect(result.unit).toBe('fiat');
                expect(result.error).toBe(
                    'Rate for selected currency not available'
                );
            });

            it('returns error when rate entry has no rate', () => {
                (unitsStore as any).units = 'fiat';
                (fiatStore as any).fiatRates = [
                    {
                        code: 'USD',
                        rate: 0,
                        cryptoCode: 'BTC',
                        currencyPair: 'USD/BTC'
                    }
                ];
                const result = getUnformattedAmount({
                    sats: 1000
                });
                expect(result.amount).toBe('Disabled');
                expect(result.unit).toBe('fiat');
                expect(result.error).toBe(
                    'Rate for selected currency not available'
                );
            });
        });

        describe('fixedUnits parameter', () => {
            it('overrides units parameter when fixedUnits is provided', () => {
                (unitsStore as any).units = 'sats';
                const result = getUnformattedAmount({
                    sats: SATS_PER_BTC,
                    fixedUnits: 'BTC'
                });
                expect(result.amount).toBe('1');
                expect(result.unit).toBe('BTC');
            });
        });

        describe('edge cases', () => {
            it('handles zero sats', () => {
                (unitsStore as any).units = 'sats';
                const result = getUnformattedAmount({
                    sats: 0
                });
                expect(result.amount).toBe('0');
                expect(result.unit).toBe('sats');
                expect(result.plural).toBe(true);
            });

            it('handles default sats parameter', () => {
                (unitsStore as any).units = 'sats';
                const result = getUnformattedAmount({});
                expect(result.amount).toBe('0');
                expect(result.unit).toBe('sats');
            });
        });
    });

    describe('getAmountFromSats', () => {
        beforeEach(() => {
            // Reset mocks before each test
            (unitsStore as any).units = 'sats';
            (settingsStore as any).settings = {
                fiat: 'USD',
                display: {
                    removeDecimalSpaces: false,
                    showAllDecimalPlaces: false,
                    useSatsSymbol: false
                }
            };
            (fiatStore as any).fiatRates = [
                {
                    code: 'USD',
                    rate: 50000,
                    cryptoCode: 'BTC',
                    currencyPair: 'USD/BTC'
                },
                {
                    code: 'EUR',
                    rate: 45000,
                    cryptoCode: 'BTC',
                    currencyPair: 'EUR/BTC'
                }
            ];
            (fiatStore as any).symbolLookup = (code: string) => ({
                symbol: code === 'EUR' ? '€' : '$',
                space: code === 'EUR',
                rtl: false,
                separatorSwap: false,
                decimalPlaces: 2
            });
        });

        describe('BTC unit', () => {
            it('converts sats to BTC correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getAmountFromSats(SATS_PER_BTC);
                expect(result).toBe('₿1');
            });

            it('converts partial BTC correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getAmountFromSats(SATS_PER_BTC / 2);
                expect(result).toBe('₿0.5');
            });

            it('handles small amounts correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getAmountFromSats(1000);
                expect(result).toBe('₿0.00001');
            });

            it('handles negative values', () => {
                (unitsStore as any).units = 'BTC';
                const result = getAmountFromSats(-SATS_PER_BTC);
                expect(result).toBe('-₿1');
            });

            it('handles zero', () => {
                (unitsStore as any).units = 'BTC';
                const result = getAmountFromSats(0);
                expect(result).toBe('₿0');
            });
        });

        describe('sats unit', () => {
            it('formats sats correctly', () => {
                (unitsStore as any).units = 'sats';
                const result = getAmountFromSats(1000);
                expect(result).toBe('1,000 sats');
            });

            it('handles singular sat correctly', () => {
                (unitsStore as any).units = 'sats';
                const result = getAmountFromSats(1);
                expect(result).toBe('1 sat');
            });

            it('handles plural sats correctly', () => {
                (unitsStore as any).units = 'sats';
                const result = getAmountFromSats(2);
                expect(result).toBe('2 sats');
            });

            it('handles negative sats', () => {
                (unitsStore as any).units = 'sats';
                const result = getAmountFromSats(-1000);
                expect(result).toBe('-1,000 sats');
            });

            it('handles large numbers with commas', () => {
                (unitsStore as any).units = 'sats';
                const result = getAmountFromSats(1000000);
                expect(result).toBe('1,000,000 sats');
            });

            it('uses β symbol when useSatsSymbol is enabled', () => {
                (unitsStore as any).units = 'sats';
                (settingsStore as any).settings.display.useSatsSymbol = true;
                expect(getAmountFromSats(1)).toBe('1 β');
                expect(getAmountFromSats(2)).toBe('2 β');
                expect(getAmountFromSats(-1000)).toBe('-1,000 β');
            });
        });

        describe('fiat unit', () => {
            it('converts to fiat correctly', () => {
                (unitsStore as any).units = 'fiat';
                const result = getAmountFromSats(SATS_PER_BTC);
                expect(result).toBe('$50,000.00');
            });

            it('handles partial amounts correctly', () => {
                (unitsStore as any).units = 'fiat';
                const result = getAmountFromSats(SATS_PER_BTC / 2);
                expect(result).toBe('$25,000.00');
            });

            it('returns N/A when fiat rates are not available', () => {
                (unitsStore as any).units = 'fiat';
                (fiatStore as any).fiatRates = undefined;
                const result = getAmountFromSats(1000);
                expect(result).toBe('N/A');
            });

            it('returns undefined when fiat is not set', () => {
                (unitsStore as any).units = 'fiat';
                (settingsStore as any).settings.fiat = undefined;
                const result = getAmountFromSats(1000);
                expect(result).toBeUndefined();
            });
        });

        describe('fixedUnits parameter', () => {
            it('overrides units parameter when fixedUnits is provided', () => {
                (unitsStore as any).units = 'sats';
                const result = getAmountFromSats(SATS_PER_BTC, 'BTC');
                expect(result).toBe('₿1');
            });
        });
    });

    describe('getFormattedAmount', () => {
        beforeEach(() => {
            // Reset mocks before each test
            (unitsStore as any).units = 'sats';
            (settingsStore as any).settings = {
                fiat: 'USD',
                display: {
                    removeDecimalSpaces: false,
                    showAllDecimalPlaces: false,
                    useSatsSymbol: false
                }
            };
            (fiatStore as any).fiatRates = [
                {
                    code: 'USD',
                    rate: 50000,
                    cryptoCode: 'BTC',
                    currencyPair: 'USD/BTC'
                },
                {
                    code: 'EUR',
                    rate: 45000,
                    cryptoCode: 'BTC',
                    currencyPair: 'EUR/BTC'
                }
            ];
            (fiatStore as any).symbolLookup = (code: string) => ({
                symbol: code === 'EUR' ? '€' : '$',
                space: code === 'EUR',
                rtl: false,
                separatorSwap: false,
                decimalPlaces: 2
            });
        });

        describe('BTC unit', () => {
            it('formats BTC value correctly (expects BTC, not sats)', () => {
                (unitsStore as any).units = 'BTC';
                const result = getFormattedAmount(1);
                expect(result).toBe('₿1');
            });

            it('formats decimal BTC correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getFormattedAmount(0.5);
                expect(result).toBe('₿0.5');
            });

            it('handles negative BTC values', () => {
                (unitsStore as any).units = 'BTC';
                const result = getFormattedAmount(-1);
                expect(result).toBe('-₿1');
            });

            it('handles zero', () => {
                (unitsStore as any).units = 'BTC';
                const result = getFormattedAmount(0);
                expect(result).toBe('₿0');
            });
        });

        describe('sats unit', () => {
            it('formats sats correctly', () => {
                (unitsStore as any).units = 'sats';
                const result = getFormattedAmount(1000);
                expect(result).toBe('1,000 sats');
            });

            it('handles singular sat correctly', () => {
                (unitsStore as any).units = 'sats';
                const result = getFormattedAmount(1);
                expect(result).toBe('1 sat');
            });

            it('handles plural sats correctly', () => {
                (unitsStore as any).units = 'sats';
                const result = getFormattedAmount(2);
                expect(result).toBe('2 sats');
            });

            it('handles negative sats', () => {
                (unitsStore as any).units = 'sats';
                const result = getFormattedAmount(-1000);
                expect(result).toBe('-1,000 sats');
            });

            it('uses β symbol when useSatsSymbol is enabled', () => {
                (unitsStore as any).units = 'sats';
                (settingsStore as any).settings.display.useSatsSymbol = true;
                expect(getFormattedAmount(1)).toBe('1 β');
                expect(getFormattedAmount(2)).toBe('2 β');
                expect(getFormattedAmount(-1000)).toBe('-1,000 β');
            });
        });

        describe('fiat unit', () => {
            it('formats fiat amount correctly', () => {
                (unitsStore as any).units = 'fiat';
                const result = getFormattedAmount(50000);
                expect(result).toBe('$50,000.00');
            });

            it('handles amounts with commas (treats commas as decimal separators)', () => {
                (unitsStore as any).units = 'fiat';
                const result = getFormattedAmount('50,000');
                // The code replaces commas with dots, so "50,000" becomes "50.000" = 50.00
                expect(result).toBe('$50.00');
            });

            it('handles amounts with decimals and commas', () => {
                (unitsStore as any).units = 'fiat';
                const result = getFormattedAmount('1234.56');
                expect(result).toBe('$1,234.56');
            });

            it('handles different fiat currencies', () => {
                (unitsStore as any).units = 'fiat';
                (settingsStore as any).settings.fiat = 'EUR';
                const result = getFormattedAmount(45000);
                expect(result).toBe('€ 45,000.00');
            });

            it('handles separatorSwap currencies correctly', () => {
                (unitsStore as any).units = 'fiat';
                (settingsStore as any).settings.fiat = 'ARS';
                (fiatStore as any).fiatRates = [
                    {
                        code: 'ARS',
                        rate: 50000,
                        cryptoCode: 'BTC',
                        currencyPair: 'ARS/BTC'
                    }
                ];
                (fiatStore as any).symbolLookup = (code: string) => ({
                    symbol: code === 'ARS' ? '$' : '$',
                    space: code === 'ARS',
                    rtl: false,
                    separatorSwap: true,
                    decimalPlaces: 2
                });
                const result = getFormattedAmount(50000);
                // separatorSwap swaps commas and dots: 50000.00 becomes 50.000,00
                expect(result).toBe('$ 50.000,00');
            });

            it('handles amounts with both commas and decimals (results in NaN)', () => {
                (unitsStore as any).units = 'fiat';
                const result = getFormattedAmount('1,234.56');
                // Commas are replaced with dots, so "1,234.56" becomes "1.234.56" which has two dots
                // Number("1.234.56") = NaN, so toFixed(2) = "NaN"
                expect(result).toBe('$NaN');
            });

            it('returns N/A when fiat rates are not available', () => {
                (unitsStore as any).units = 'fiat';
                (fiatStore as any).fiatRates = undefined;
                const result = getFormattedAmount(1000);
                expect(result).toBe('N/A');
            });

            it('returns undefined when fiat is not set', () => {
                (unitsStore as any).units = 'fiat';
                (settingsStore as any).settings.fiat = undefined;
                const result = getFormattedAmount(1000);
                expect(result).toBeUndefined();
            });
        });

        describe('fixedUnits parameter', () => {
            it('overrides units parameter when fixedUnits is provided', () => {
                (unitsStore as any).units = 'sats';
                const result = getFormattedAmount(1, 'BTC');
                expect(result).toBe('₿1');
            });
        });
    });

    describe('getSatAmount', () => {
        beforeEach(() => {
            // Reset mocks before each test
            (unitsStore as any).units = 'sats';
            (settingsStore as any).settings = {
                fiat: 'USD',
                display: {
                    removeDecimalSpaces: false,
                    showAllDecimalPlaces: false
                }
            };
            (fiatStore as any).fiatRates = [
                {
                    code: 'USD',
                    rate: 50000,
                    cryptoCode: 'BTC',
                    currencyPair: 'USD/BTC'
                },
                {
                    code: 'EUR',
                    rate: 45000,
                    cryptoCode: 'BTC',
                    currencyPair: 'EUR/BTC'
                }
            ];
        });

        describe('sats unit', () => {
            it('returns the same value for sats', () => {
                (unitsStore as any).units = 'sats';
                const result = getSatAmount('1000');
                expect(result).toBe(1000);
            });

            it('handles numeric input', () => {
                (unitsStore as any).units = 'sats';
                const result = getSatAmount(1000);
                expect(result).toBe(1000);
            });

            it('handles comma-separated input by converting to dots', () => {
                (unitsStore as any).units = 'sats';
                const result = getSatAmount('1,001');
                expect(result).toBe(1.001);
            });
        });

        describe('BTC unit', () => {
            it('converts BTC to sats correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getSatAmount('1');
                expect(result).toBe(SATS_PER_BTC);
            });

            it('converts partial BTC to sats correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getSatAmount('0.5');
                expect(result).toBe(SATS_PER_BTC / 2);
            });

            it('converts small BTC amounts correctly', () => {
                (unitsStore as any).units = 'BTC';
                const result = getSatAmount('0.00001');
                expect(result).toBe(1000);
            });

            it('handles zero', () => {
                (unitsStore as any).units = 'BTC';
                const result = getSatAmount('0');
                expect(result).toBe(0);
            });

            it('handles empty string', () => {
                (unitsStore as any).units = 'BTC';
                const result = getSatAmount('');
                expect(result).toBe(0);
            });
        });

        describe('fiat unit', () => {
            it('converts fiat to sats correctly', () => {
                (unitsStore as any).units = 'fiat';
                // $50,000 = 1 BTC = 100,000,000 sats at rate of 50000
                const result = getSatAmount('50000');
                expect(result).toBe(100000000);
            });

            it('converts partial fiat amounts correctly', () => {
                (unitsStore as any).units = 'fiat';
                // $25,000 = 0.5 BTC = 50,000,000 sats at rate of 50000
                const result = getSatAmount('25000');
                expect(result).toBe(50000000);
            });

            it('converts small fiat amounts correctly', () => {
                (unitsStore as any).units = 'fiat';
                // $0.50 = 0.00001 BTC = 1000 sats at rate of 50000
                const result = getSatAmount('0.5');
                expect(result).toBe(1000);
            });

            it('handles comma as decimal separator', () => {
                (unitsStore as any).units = 'fiat';
                // $0,50 (European notation) = $0.50 = 1000 sats
                const result = getSatAmount('0,5');
                expect(result).toBe(1000);
            });

            it('returns 0 when rate is not available', () => {
                (unitsStore as any).units = 'fiat';
                (fiatStore as any).fiatRates = [];
                const result = getSatAmount('1000');
                expect(result).toBe(0);
            });

            it('returns 0 when fiat is not set', () => {
                (unitsStore as any).units = 'fiat';
                (settingsStore as any).settings.fiat = undefined;
                const result = getSatAmount('1000');
                expect(result).toBe(0);
            });

            it('returns 0 for empty string', () => {
                (unitsStore as any).units = 'fiat';
                const result = getSatAmount('');
                expect(result).toBe(0);
            });
        });

        describe('forceUnit parameter', () => {
            it('overrides store units when forceUnit is provided', () => {
                (unitsStore as any).units = 'sats';
                const result = getSatAmount('1', 'BTC');
                expect(result).toBe(SATS_PER_BTC);
            });

            it('forces sats interpretation', () => {
                (unitsStore as any).units = 'BTC';
                const result = getSatAmount('1000', 'sats');
                expect(result).toBe(1000);
            });

            it('forces fiat interpretation', () => {
                (unitsStore as any).units = 'sats';
                const result = getSatAmount('50000', 'fiat');
                expect(result).toBe(100000000);
            });
        });

        describe('edge cases', () => {
            it('returns 0 for unknown unit', () => {
                (unitsStore as any).units = 'unknown';
                const result = getSatAmount('1000');
                expect(result).toBe(0);
            });

            it('handles numeric zero', () => {
                (unitsStore as any).units = 'sats';
                const result = getSatAmount(0);
                expect(result).toBe(0);
            });

            it('handles string zero', () => {
                (unitsStore as any).units = 'sats';
                const result = getSatAmount('0');
                expect(result).toBe(0);
            });
        });
    });

    describe('getFeePercentage', () => {
        it('calculates a simple percentage', () => {
            expect(getFeePercentage(10, 1000)).toBe('1%');
        });

        it('calculates a fractional percentage', () => {
            expect(getFeePercentage(15, 1000)).toBe('1.5%');
        });

        it('caps at 3 decimal places and removes trailing zeros', () => {
            expect(getFeePercentage(1, 3000)).toBe('0.033%');
        });

        it('handles string inputs', () => {
            expect(getFeePercentage('50', '1000')).toBe('5%');
        });

        it('returns empty string when fee is 0', () => {
            expect(getFeePercentage(0, 1000)).toBe('');
            expect(getFeePercentage('0', 1000)).toBe('');
        });

        it('returns empty string when amount is 0', () => {
            expect(getFeePercentage(10, 0)).toBe('');
            expect(getFeePercentage(10, '0')).toBe('');
        });

        it('returns empty string when fee is undefined', () => {
            expect(getFeePercentage(undefined, 1000)).toBe('');
        });

        it('returns empty string when amount is undefined', () => {
            expect(getFeePercentage(10, undefined)).toBe('');
        });

        it('handles negative fee by stripping the minus sign', () => {
            expect(getFeePercentage(-10, 1000)).toBe('1%');
        });

        it('handles 100% fee', () => {
            expect(getFeePercentage(1000, 1000)).toBe('100%');
        });

        it('handles fee larger than amount', () => {
            expect(getFeePercentage(1500, 1000)).toBe('150%');
        });

        it('handles very small percentages', () => {
            expect(getFeePercentage(1, 1000000)).toBe('0%');
        });
    });

    // Regression: a BIP21 amount handed to Send/ClinkPay is fed into
    // AmountInput's `amount` prop, which parses it back into sats with
    // getSatAmount. getAmountFromSats returns a *display* string, so using it
    // there rendered '12,618 sats sats' and a NaN conversion. Both views now
    // go through getRawAmountFromSats, so its output must survive the round
    // trip in every unit mode.
    describe('AmountInput round-trip (getRawAmountFromSats)', () => {
        beforeEach(() => {
            (settingsStore as any).settings = {
                fiat: 'USD',
                display: {
                    removeDecimalSpaces: false,
                    showAllDecimalPlaces: false
                }
            };
            (fiatStore as any).fiatRates = [
                {
                    code: 'USD',
                    rate: 50000,
                    cryptoCode: 'BTC',
                    currencyPair: 'USD/BTC'
                }
            ];
        });

        it('round-trips in sats', () => {
            (unitsStore as any).units = 'sats';
            expect(getRawAmountFromSats(12618)).toEqual({ amount: '12618' });
            expect(getSatAmount(getRawAmountFromSats(12618).amount)).toBe(
                12618
            );
            // route params deliver satAmount as a string
            expect(getSatAmount(getRawAmountFromSats('12618').amount)).toBe(
                12618
            );
        });

        it('round-trips in BTC', () => {
            (unitsStore as any).units = 'BTC';
            expect(getRawAmountFromSats(12618)).toEqual({
                amount: '0.00012618'
            });
            expect(getSatAmount(getRawAmountFromSats(12618).amount)).toBe(
                12618
            );
        });

        it('round-trips in fiat when the rate divides evenly', () => {
            (unitsStore as any).units = 'fiat';
            // 12,000 sats at 50,000 USD/BTC is exactly $6.00
            expect(getRawAmountFromSats(12000)).toEqual({ amount: '6.00' });
            expect(getSatAmount(getRawAmountFromSats(12000).amount)).toBe(
                12000
            );
        });

        it('round-trips in fiat to cent precision otherwise', () => {
            (unitsStore as any).units = 'fiat';
            // 12,618 sats is $6.309, which displays as $6.31 = 12,620 sats.
            // Lossy by design (cent rounding), but parseable - never NaN.
            expect(getRawAmountFromSats(12618)).toEqual({ amount: '6.31' });
            expect(getSatAmount(getRawAmountFromSats(12618).amount)).toBe(
                12620
            );
        });

        it('respects fixedUnits over the active unit', () => {
            (unitsStore as any).units = 'fiat';
            expect(getRawAmountFromSats(12618, 'sats')).toEqual({
                amount: '12618'
            });
        });

        // The pin in Send.tsx:220 and in LnurlPay's recalculateDisplayAmount
        // re-derives the amount with fixedUnits 'sats' while the active unit
        // is still fiat without a rate. That call has to come back without an
        // error, otherwise each pass would set the same error over again.
        it('sets no error for fixedUnits sats when the unit has no rate', () => {
            (unitsStore as any).units = 'fiat';
            (settingsStore as any).settings.fiat = 'IDR';
            expect(getRawAmountFromSats(12618, 'sats')).toEqual({
                amount: '12618'
            });
            (fiatStore as any).fiatRates = undefined;
            expect(getRawAmountFromSats(12618, 'sats')).toEqual({
                amount: '12618'
            });
        });

        // #4635: with fiat as the unit and no rate, getUnformattedAmount
        // returns a 'Disabled' placeholder. It must not reach the input, and
        // the sats value put there instead must not be read back as fiat.
        it('falls back to sats when no fiat rates are loaded', () => {
            (unitsStore as any).units = 'fiat';
            (fiatStore as any).fiatRates = undefined;
            const raw = getRawAmountFromSats(12618);
            expect(raw).toEqual({
                amount: '12618',
                forceUnit: 'sats',
                error: 'Error fetching fiat rates'
            });
            expect(getSatAmount(raw.amount, raw.forceUnit)).toBe(12618);
        });

        it('falls back to sats when the selected currency has no rate', () => {
            (unitsStore as any).units = 'fiat';
            (settingsStore as any).settings.fiat = 'IDR';
            // route params deliver satAmount as a string
            const raw = getRawAmountFromSats('12618');
            expect(raw).toEqual({
                amount: '12618',
                forceUnit: 'sats',
                error: 'Rate for selected currency not available'
            });
            expect(getSatAmount(raw.amount, raw.forceUnit)).toBe(12618);
        });

        it('falls back to sats when no fiat currency is set', () => {
            (unitsStore as any).units = 'fiat';
            (settingsStore as any).settings.fiat = undefined;
            expect(getRawAmountFromSats(12618)).toEqual({
                amount: '12618',
                forceUnit: 'sats',
                error: 'Rate for selected currency not available'
            });
        });

        it('getAmountFromSats output is display-only and does not round-trip', () => {
            (unitsStore as any).units = 'sats';
            expect(getAmountFromSats(12618)).toBe('12,618 β');
            // guarded to 0 rather than NaN so amount checks still reject it
            expect(getSatAmount(getAmountFromSats(12618)!)).toBe(0);
        });

        it('getSatAmount returns 0 rather than NaN for unparseable input', () => {
            (unitsStore as any).units = 'sats';
            expect(getSatAmount('12,618 sats')).toBe(0);
            // AmountInput used to write the literal string 'NaN' back into
            // Send's satAmount, slipping past every `<= 0` proceed guard
            expect(getSatAmount('NaN')).toBe(0);
            expect(getSatAmount('abc')).toBe(0);
            (unitsStore as any).units = 'BTC';
            expect(getSatAmount('\u20bf0.00012618')).toBe(0);
        });
    });

    describe('isWholeSatAmount', () => {
        it('accepts whole sat amounts as strings or numbers', () => {
            expect(isWholeSatAmount('100000')).toBe(true);
            expect(isWholeSatAmount(100000)).toBe(true);
            expect(isWholeSatAmount('100000.000')).toBe(true);
            expect(isWholeSatAmount('0')).toBe(true);
        });

        it('rejects fractional sat amounts', () => {
            expect(isWholeSatAmount('1000000.5')).toBe(false);
            expect(isWholeSatAmount('100000.001')).toBe(false);
            expect(isWholeSatAmount(0.5)).toBe(false);
        });

        it('rejects values that are not numbers', () => {
            expect(isWholeSatAmount('abc')).toBe(false);
            expect(isWholeSatAmount('1,5')).toBe(false);
            expect(isWholeSatAmount('Infinity')).toBe(false);
        });
    });

    describe('satsToMillisats', () => {
        it('converts whole sats to millisats', () => {
            expect(satsToMillisats(0)).toBe(0);
            expect(satsToMillisats(1)).toBe(1000);
            expect(satsToMillisats(21000)).toBe(21000000);
        });

        it('keeps the millisats of fractional sat amounts', () => {
            // e.g. Payment.getFee gives 1.005 for an LND fee_msat of 1005
            expect(satsToMillisats(1.005)).toBe(1005);
            expect(satsToMillisats(1.001)).toBe(1001);
            expect(satsToMillisats(8.03)).toBe(8030);
            expect(satsToMillisats(0.009)).toBe(9);
        });

        it('floors amounts below a millisat', () => {
            expect(satsToMillisats(1.0005)).toBe(1000);
        });
    });

    describe('feeLimitSatsToMaxRoutingFeeMsat', () => {
        it('converts a sat fee limit to millisats', () => {
            expect(feeLimitSatsToMaxRoutingFeeMsat('100')).toBe(100000);
            expect(feeLimitSatsToMaxRoutingFeeMsat(100)).toBe(100000);
        });

        it('returns undefined when no limit is supplied', () => {
            expect(feeLimitSatsToMaxRoutingFeeMsat(undefined)).toBeUndefined();
            expect(feeLimitSatsToMaxRoutingFeeMsat(null)).toBeUndefined();
            expect(feeLimitSatsToMaxRoutingFeeMsat('')).toBeUndefined();
        });

        it('treats a limit of 0 as a real cap of zero', () => {
            expect(feeLimitSatsToMaxRoutingFeeMsat('0')).toBe(0);
            expect(feeLimitSatsToMaxRoutingFeeMsat(0)).toBe(0);
        });

        it('returns undefined rather than forwarding an unusable value', () => {
            expect(feeLimitSatsToMaxRoutingFeeMsat('abc')).toBeUndefined();
            expect(feeLimitSatsToMaxRoutingFeeMsat(NaN)).toBeUndefined();
            expect(feeLimitSatsToMaxRoutingFeeMsat(-5)).toBeUndefined();
            expect(feeLimitSatsToMaxRoutingFeeMsat(Infinity)).toBeUndefined();
        });

        it('floors fractional sats to a whole millisat value', () => {
            expect(feeLimitSatsToMaxRoutingFeeMsat('1.5')).toBe(1500);
            expect(feeLimitSatsToMaxRoutingFeeMsat('1.0005')).toBe(1000);
        });

        it('keeps every millisat of a 3 decimal sat limit', () => {
            expect(feeLimitSatsToMaxRoutingFeeMsat('1.001')).toBe(1001);
            expect(feeLimitSatsToMaxRoutingFeeMsat('8.03')).toBe(8030);
        });
    });

    describe('getFeeLimitSatsFromPercent', () => {
        it('computes the percent of the amount in whole sats', () => {
            expect(getFeeLimitSatsFromPercent('5.0', '1000')).toBe('50');
            expect(getFeeLimitSatsFromPercent('5', 1000)).toBe('50');
            expect(getFeeLimitSatsFromPercent('0.5', '100000')).toBe('500');
        });

        it('rounds up so a small amount does not get a 0 sat limit', () => {
            // 5% of 9 sats is 0.45 sats, which used to round to 0
            expect(getFeeLimitSatsFromPercent('5.0', '9')).toBe('1');
            expect(getFeeLimitSatsFromPercent('5.0', '1')).toBe('1');
            // 5% of 30 sats is 1.5 sats
            expect(getFeeLimitSatsFromPercent('5.0', '30')).toBe('2');
            // 5% of 21 sats is 1.05 sats
            expect(getFeeLimitSatsFromPercent('5.0', '21')).toBe('2');
        });

        it('accepts a comma as the decimal separator', () => {
            expect(getFeeLimitSatsFromPercent('5,0', '1000')).toBe('50');
            expect(getFeeLimitSatsFromPercent('0,5', '1000')).toBe('5');
        });

        it('returns 0 for a 0 percent limit', () => {
            expect(getFeeLimitSatsFromPercent('0', '1000')).toBe('0');
        });

        it('returns an empty limit when there is no amount', () => {
            expect(getFeeLimitSatsFromPercent('5.0', undefined)).toBe('');
            expect(getFeeLimitSatsFromPercent('5.0', '')).toBe('');
            expect(getFeeLimitSatsFromPercent('5.0', 0)).toBe('');
            expect(getFeeLimitSatsFromPercent('5.0', '0')).toBe('');
            expect(getFeeLimitSatsFromPercent('5.0', '-9')).toBe('');
            expect(getFeeLimitSatsFromPercent('5.0', -9)).toBe('');
        });

        it('returns an empty limit, not a 0 sat cap, for an unusable input', () => {
            expect(getFeeLimitSatsFromPercent('', '1000')).toBe('');
            expect(getFeeLimitSatsFromPercent('abc', '1000')).toBe('');
            expect(getFeeLimitSatsFromPercent('5.0', 'abc')).toBe('');
            expect(getFeeLimitSatsFromPercent('-5', '1000')).toBe('');
            // A negative fraction of a sat rounds up to -0, which must not
            // become a 0 sat cap
            expect(getFeeLimitSatsFromPercent('-5', '9')).toBe('');
            expect(getFeeLimitSatsFromPercent('-0.1', '100')).toBe('');
            expect(getFeeLimitSatsFromPercent('Infinity', '1000')).toBe('');
        });

        it('does not use exponent notation for large amounts', () => {
            expect(
                getFeeLimitSatsFromPercent('5.0', '2100000000000000000000000')
            ).toBe('105000000000000000000000');
        });
    });

    describe('defaultMaxRoutingFeeMsat', () => {
        it("matches LDK's default cap of 1% plus 50 sats", () => {
            expect(defaultMaxRoutingFeeMsat(1_000_000)).toBe(60_000);
            expect(defaultMaxRoutingFeeMsat(5_000_000)).toBe(100_000);
            expect(defaultMaxRoutingFeeMsat(0)).toBe(50_000);
        });

        it('rounds down to a whole millisat value', () => {
            expect(defaultMaxRoutingFeeMsat(1_000_099)).toBe(60_000);
        });
    });
});
