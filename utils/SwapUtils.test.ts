import BigNumber from 'bignumber.js';

jest.mock('react-native', () => ({
    Platform: { OS: 'ios' }
}));

// Paths must mirror the real constants' asymmetry: the legacy Android writer
// used the PUBLIC Downloads dir (RNFS.DownloadDirectoryPath), not the
// app-scoped one, so the purge must read the same constant.

const mockSaveDocuments = jest.fn();
jest.mock('@react-native-documents/picker', () => ({
    saveDocuments: (...args: any[]) => mockSaveDocuments(...args)
}));

import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { mnemonicToSeedSync } from '@scure/bip39';
import { HDKey } from '@scure/bip32';
import { address as bitcoinAddress, crypto, payments } from 'bitcoinjs-lib';
import {
    bigCeil,
    bigFloor,
    calculateReceiveAmount,
    calculateServiceFeeOnSend,
    calculateSendAmount,
    calculateLimit,
    quoteSwapAmounts,
    isSwapAmountInRange,
    swapNetworkFee,
    fetchBlockHeight,
    isValidRescueKey,
    isWalletSeed,
    rescueKeyRestoreError,
    refundFailureAction,
    nativeSwapEndpoint,
    swapWebSocketUrl,
    verifyReverseSwapInvoice,
    purgeLegacyRescueKeyFiles,
    saveRescueKeyFile,
    unlinkRescueKeyStagingFile,
    RESCUE_KEY_FILENAME,
    deriveSwapPreimage,
    aggregateMusigKeys,
    rescuedLockupFloor,
    keyIndexAfter,
    submarineSwapPaidBySend,
    swapNetworkName,
    isAlreadyBroadcastError,
    buildReverseSwapLeaves,
    deriveReverseSwapOutputKey,
    verifyReverseSwapResponse,
    buildSubmarineSwapLeaves,
    verifySubmarineSwapResponse,
    checkLockupOutput
} from './SwapUtils';
import ecc from '@bitcoinerlab/secp256k1';

// regtest BOLT11 vector: 123 sats,
// payment_hash f2cbe057ae04a29a28b098de1eea199d8f1802810fb4f0269dac84c6f8c8762d
const REVERSE_INVOICE =
    'lnbcrt1230n1pj429x7pp57t97q4awqj3f529snr0pa6senk83sq5pp760qf5a4jzvd7xgwcksdqqcqzzsxqrrsssp57eqtv7vxr46arupna3w4ct0lkf2mqmz9wt044cwkks0rwlnhfr5s9qyyssqragwpwav7nfwv2xyuuamxxj4pnnpzv2hlw7j473repd3sq7st698ta9kmzmygt0w7tmncl56a6mnma0w7e5dlpqd0wy6x3v35rssldspjhh8p0';
const REVERSE_INVOICE_HASH =
    'f2cbe057ae04a29a28b098de1eea199d8f1802810fb4f0269dac84c6f8c8762d';
const REVERSE_INVOICE_SATS = 123;

// BIP39 canonical test mnemonic, used as a swap rescue key
const RESCUE_MNEMONIC =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('SwapUtils', () => {
    describe('bigCeil', () => {
        it('should round up to the nearest integer', () => {
            expect(bigCeil(new BigNumber('1.01')).toString()).toBe('2');
            expect(bigCeil(new BigNumber('3.999')).toString()).toBe('4');
            expect(bigCeil(new BigNumber('5')).toString()).toBe('5');
        });
    });

    describe('bigFloor', () => {
        it('should round down to the nearest integer', () => {
            expect(bigFloor(new BigNumber('1.99')).toString()).toBe('1');
            expect(bigFloor(new BigNumber('3.0001')).toString()).toBe('3');
            expect(bigFloor(new BigNumber('5')).toString()).toBe('5');
        });
    });

    describe('calculateReceiveAmount', () => {
        it('should calculate receive amount correctly in normal mode', () => {
            const result = calculateReceiveAmount(
                new BigNumber('1000'),
                1,
                50,
                false
            );
            expect(result.toString()).toBe('940'); // 1000 - 50 = 950 / 1.01 ≈ 940.59 → floor = 940
        });

        it('should calculate receive amount correctly in reverse mode', () => {
            const result = calculateReceiveAmount(
                new BigNumber('1000'),
                1,
                50,
                true
            );
            expect(result.toString()).toBe('940'); // ceil(1% of 1000) = 10 → 1000 - 10 - 50 = 940
        });
    });

    describe('calculateServiceFeeOnSend', () => {
        it('should return 0 for invalid send amounts', () => {
            expect(
                calculateServiceFeeOnSend(
                    new BigNumber('0'),
                    1,
                    50,
                    false
                ).toString()
            ).toBe('0');
            expect(
                calculateServiceFeeOnSend(
                    new BigNumber('-10'),
                    1,
                    50,
                    true
                ).toString()
            ).toBe('0');
        });

        it('should calculate service fee in reverse mode', () => {
            const result = calculateServiceFeeOnSend(
                new BigNumber('1000'),
                1,
                50,
                true
            );
            expect(result.toString()).toBe('10'); // 1% of 1000 = 10 → ceil = 10
        });

        it('should calculate service fee in non-reverse mode', () => {
            const result = calculateServiceFeeOnSend(
                new BigNumber('1000'),
                1,
                50,
                false
            );
            expect(result.toString()).toBe('10'); // Receive amount ≈ 940, minerFee = 50 → 1000 - 940 - 50 = 10
        });
    });

    describe('calculateSendAmount', () => {
        it('should calculate send amount in reverse mode', () => {
            const result = calculateSendAmount(
                new BigNumber('940'),
                1,
                50,
                true
            );
            expect(result.toString()).toBe('1000'); // (940 + 50) / 0.99 = 1000 → ceil = 1000
        });

        it('should calculate send amount in normal mode', () => {
            const result = calculateSendAmount(
                new BigNumber('940'),
                1,
                50,
                false
            );
            expect(result.toString()).toBe('1000'); // 940 + 9.4 (ceil=10) + 50 = 1000 → ceil = 1000
        });
    });

    describe('swapNetworkFee', () => {
        it('adds the claim and lockup fees for a reverse swap', () => {
            const info = { fees: { minerFees: { claim: 300, lockup: 500 } } };
            expect(swapNetworkFee(info, true)).toBe(800);
        });

        it('uses the miner fee for a submarine swap', () => {
            expect(swapNetworkFee({ fees: { minerFees: 200 } }, false)).toBe(
                200
            );
        });

        it('returns 0 without a quote', () => {
            expect(swapNetworkFee(undefined, true)).toBe(0);
            expect(swapNetworkFee(undefined, false)).toBe(0);
        });
    });

    describe('quoteSwapAmounts', () => {
        const reverseQuote = (percentage: number, lockup: number) => ({
            fees: { percentage, minerFees: { claim: 300, lockup } }
        });

        it('quotes a reverse swap', () => {
            const { receiveAmount, serviceFee } = quoteSwapAmounts(
                new BigNumber(100000),
                reverseQuote(0.5, 500),
                true
            );
            expect(serviceFee.toString()).toBe('500');
            expect(receiveAmount.toString()).toBe('98700');
        });

        it('lowers the receive amount when the provider raises its fees', () => {
            const { receiveAmount, serviceFee } = quoteSwapAmounts(
                new BigNumber(100000),
                reverseQuote(0.6, 700),
                true
            );
            expect(serviceFee.toString()).toBe('600');
            expect(receiveAmount.toString()).toBe('98400');
        });

        it('quotes a submarine swap', () => {
            const { receiveAmount, serviceFee } = quoteSwapAmounts(
                new BigNumber(100000),
                { fees: { percentage: 0.1, minerFees: 200 } },
                false
            );
            // (100000 - 200) / 1.001 = 99700.29..., floored
            expect(receiveAmount.toString()).toBe('99700');
            expect(serviceFee.toString()).toBe('100');
        });

        it('receives nothing when the fees exceed the send amount', () => {
            const { receiveAmount } = quoteSwapAmounts(
                new BigNumber(500),
                reverseQuote(0.5, 500),
                true
            );
            expect(receiveAmount.toString()).toBe('0');
        });
    });

    describe('calculateLimit', () => {
        it('should return calculated send amount when not in reverse mode', () => {
            const result = calculateLimit(940, 1, 50, false);
            expect(result).toBe(1000);
        });

        it('should return limit as-is when in reverse mode', () => {
            const result = calculateLimit(940, 1, 50, true);
            expect(result).toBe(940);
        });
    });

    describe('isWalletSeed', () => {
        const ldkMnemonic =
            'legal winner thank year wave sausage worth useful legal winner thank yellow';
        const nodes = [
            { implementation: 'lnd' },
            { implementation: 'ldk-node', ldkMnemonic }
        ];

        it("matches an LDK Node wallet's mnemonic", () => {
            expect(isWalletSeed(ldkMnemonic, nodes)).toBe(true);
        });

        it('ignores case and extra whitespace', () => {
            expect(
                isWalletSeed(`  ${ldkMnemonic.toUpperCase()}  `, nodes)
            ).toBe(true);
            expect(isWalletSeed(ldkMnemonic.replace(/ /g, '   '), nodes)).toBe(
                true
            );
        });

        it('does not match an independent rescue key', () => {
            expect(
                isWalletSeed(
                    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
                    nodes
                )
            ).toBe(false);
        });

        it('is false without a mnemonic or wallets', () => {
            expect(isWalletSeed(false, nodes)).toBe(false);
            expect(isWalletSeed('', nodes)).toBe(false);
            expect(isWalletSeed(ldkMnemonic, undefined)).toBe(false);
            expect(isWalletSeed(ldkMnemonic, [])).toBe(false);
        });

        it('ignores wallets with an empty mnemonic', () => {
            expect(
                isWalletSeed(' ', [
                    { implementation: 'ldk-node', ldkMnemonic: '' } as any
                ])
            ).toBe(false);
        });
    });

    describe('rescueKeyRestoreError', () => {
        const ldkMnemonic =
            'legal winner thank year wave sausage worth useful legal winner thank yellow';
        const independentKey =
            'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
        const nodes = [
            { implementation: 'lnd' },
            { implementation: 'ldk-node', ldkMnemonic }
        ];

        it("refuses a configured wallet's seed", () => {
            expect(rescueKeyRestoreError(ldkMnemonic, nodes)).toBe(
                'views.Swaps.rescueKey.walletSeed'
            );
            expect(
                rescueKeyRestoreError(
                    ` ${ldkMnemonic.replace(/ /g, '  ')} `,
                    nodes
                )
            ).toBe('views.Swaps.rescueKey.walletSeed');
        });

        it('accepts an independent rescue key', () => {
            expect(rescueKeyRestoreError(independentKey, nodes)).toBeNull();
        });

        it('accepts the seed when that wallet is not configured', () => {
            expect(rescueKeyRestoreError(ldkMnemonic, [])).toBeNull();
            expect(rescueKeyRestoreError(ldkMnemonic, undefined)).toBeNull();
        });

        it('reports a bad checksum before the wallet seed check', () => {
            const badChecksum = independentKey.replace(/about$/, 'abandon');
            expect(
                rescueKeyRestoreError(badChecksum, [
                    { ldkMnemonic: badChecksum }
                ])
            ).toBe('views.Settings.SeedRecovery.invalidChecksum');
        });
    });

    describe('isValidRescueKey', () => {
        // BIP39 reference vector (128-bit entropy of all zeroes)
        const validMnemonic =
            'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

        it('should accept a valid 12-word mnemonic', () => {
            expect(isValidRescueKey(validMnemonic)).toBe(true);
            expect(
                isValidRescueKey(
                    'legal winner thank year wave sausage worth useful legal winner thank yellow'
                )
            ).toBe(true);
        });

        it('should tolerate surrounding and irregular whitespace', () => {
            expect(
                isValidRescueKey(`  ${validMnemonic.replace(/ /g, '   ')}  `)
            ).toBe(true);
        });

        it('should reject 12 wordlist words with a bad checksum', () => {
            // all-abandon fails the checksum (valid vector ends in 'about')
            expect(isValidRescueKey('abandon '.repeat(12).trim())).toBe(false);
        });

        it('should reject a single-word typo to another valid word', () => {
            expect(
                isValidRescueKey(validMnemonic.replace(/about$/, 'zoo'))
            ).toBe(false);
        });

        it('should reject a word-order transposition', () => {
            expect(
                isValidRescueKey(
                    'about abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon'
                )
            ).toBe(false);
        });

        it('should reject words outside the BIP39 wordlist', () => {
            expect(
                isValidRescueKey(validMnemonic.replace(/about$/, 'notaword'))
            ).toBe(false);
        });

        it('should reject wrong word counts, including valid 24-word seeds', () => {
            expect(isValidRescueKey('')).toBe(false);
            expect(
                isValidRescueKey(
                    validMnemonic.split(' ').slice(0, 11).join(' ')
                )
            ).toBe(false);
            // valid BIP39 mnemonic, but rescue keys must be exactly 12 words
            expect(
                isValidRescueKey(
                    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art'
                )
            ).toBe(false);
        });
    });

    describe('verifyReverseSwapInvoice', () => {
        it('accepts an invoice whose hash and amount match', () => {
            const result = verifyReverseSwapInvoice(
                REVERSE_INVOICE,
                REVERSE_INVOICE_HASH,
                REVERSE_INVOICE_SATS
            );
            expect(result.valid).toBe(true);
        });

        it('accepts a hash regardless of casing', () => {
            const result = verifyReverseSwapInvoice(
                REVERSE_INVOICE,
                REVERSE_INVOICE_HASH.toUpperCase(),
                REVERSE_INVOICE_SATS
            );
            expect(result.valid).toBe(true);
        });

        it('rejects a payment-hash mismatch (malicious host)', () => {
            const result = verifyReverseSwapInvoice(
                REVERSE_INVOICE,
                'f'.repeat(64),
                REVERSE_INVOICE_SATS
            );
            expect(result.valid).toBe(false);
            expect(result.reason).toBe('payment-hash-mismatch');
        });

        it('rejects an amount mismatch even when the hash matches', () => {
            const result = verifyReverseSwapInvoice(
                REVERSE_INVOICE,
                REVERSE_INVOICE_HASH,
                REVERSE_INVOICE_SATS + 1
            );
            expect(result.valid).toBe(false);
            expect(result.reason).toBe('amount-mismatch');
        });

        it('rejects an undecodable invoice', () => {
            const result = verifyReverseSwapInvoice(
                'not-a-real-invoice',
                REVERSE_INVOICE_HASH,
                REVERSE_INVOICE_SATS
            );
            expect(result.valid).toBe(false);
            expect(result.reason).toBe('undecodable');
        });
    });

    describe('swapWebSocketUrl', () => {
        it('rewrites the scheme and appends the ws route', () => {
            expect(swapWebSocketUrl('https://api.boltz.exchange/v2')).toBe(
                'wss://api.boltz.exchange/v2/ws'
            );
            expect(swapWebSocketUrl('http://192.168.1.5:9001/v2')).toBe(
                'ws://192.168.1.5:9001/v2/ws'
            );
        });

        it('leaves a host containing "http" in its name intact', () => {
            expect(swapWebSocketUrl('https://boltz.httprelay.io/v2')).toBe(
                'wss://boltz.httprelay.io/v2/ws'
            );
        });

        it('leaves an http host containing "https" in its name intact', () => {
            // the unanchored replace hit "myhttpserver", not the scheme,
            // pointing swap updates at a host the user never configured
            expect(swapWebSocketUrl('http://myhttpserver.local:9001/v2')).toBe(
                'ws://myhttpserver.local:9001/v2/ws'
            );
        });

        it('rewrites only the scheme, never a later occurrence', () => {
            expect(swapWebSocketUrl('https://http.http/https')).toBe(
                'wss://http.http/https/ws'
            );
        });
    });

    describe('refundFailureAction', () => {
        const NOT_COSIGNED =
            'could not create refund transaction: all outputs invalid';
        const action = (
            cooperative: boolean,
            errorMessage: string,
            currentBlockHeight: number,
            timeoutBlockHeight = 900_000
        ) =>
            refundFailureAction({
                cooperative,
                errorMessage,
                currentBlockHeight,
                timeoutBlockHeight
            });

        it('retries uncooperatively once the timeout block is reached', () => {
            expect(action(true, NOT_COSIGNED, 900_000)).toEqual({
                type: 'retry-uncooperative'
            });
            expect(action(true, NOT_COSIGNED, 900_010)).toEqual({
                type: 'retry-uncooperative'
            });
        });

        it('says how long to wait when the host did not co-sign before the timeout', () => {
            expect(action(true, NOT_COSIGNED, 899_958)).toEqual({
                type: 'wait-for-timeout',
                blocksRemaining: 42
            });
        });

        it('says to wait without a count when the tip is unknown', () => {
            expect(action(true, NOT_COSIGNED, 0)).toEqual({
                type: 'wait-for-timeout'
            });
        });

        it('shows other cooperative errors as-is, even past the timeout', () => {
            const broadcast =
                'non-200 response: 400, body: min relay fee not met';
            expect(action(true, broadcast, 900_010)).toEqual({
                type: 'show-error'
            });
            expect(action(true, broadcast, 899_000)).toEqual({
                type: 'show-error'
            });
            expect(action(true, '', 900_010)).toEqual({ type: 'show-error' });
        });

        // mempool.space relays bitcoind's rejection in the response body
        const NON_FINAL =
            'non-200 response: 400, body: sendrawtransaction RPC error: {"code":-26,"message":"non-final"}';

        it('says how long to wait when an uncooperative refund is rejected as non-final', () => {
            expect(action(false, NON_FINAL, 899_999)).toEqual({
                type: 'wait-for-timeout',
                blocksRemaining: 1
            });
        });

        it('says to wait without a count when a non-final rejection has no usable tip', () => {
            expect(action(false, NON_FINAL, 0)).toEqual({
                type: 'wait-for-timeout'
            });
            // the node is past the timeout but the broadcaster is not yet
            expect(action(false, NON_FINAL, 900_000)).toEqual({
                type: 'wait-for-timeout'
            });
        });

        it('shows other uncooperative errors as-is, even before the timeout', () => {
            const fee = 'non-200 response: 400, body: min relay fee not met';
            const address =
                'could not create refund transaction: invalid address';
            expect(action(false, fee, 899_000)).toEqual({ type: 'show-error' });
            expect(action(false, address, 899_000)).toEqual({
                type: 'show-error'
            });
            expect(action(false, fee, 0)).toEqual({ type: 'show-error' });
            expect(action(false, '', 899_000)).toEqual({ type: 'show-error' });
        });

        it('shows the error when the swap has no timeout block', () => {
            expect(action(true, NOT_COSIGNED, 900_000, 0)).toEqual({
                type: 'show-error'
            });
            expect(action(true, NOT_COSIGNED, 900_000, NaN)).toEqual({
                type: 'show-error'
            });
        });
    });

    describe('fetchBlockHeight', () => {
        it('returns the fetched tip', async () => {
            expect(await fetchBlockHeight(async () => 900_123)).toBe(900_123);
        });

        it('returns 0 (unknown) when the fetch fails', async () => {
            const log = jest.spyOn(console, 'log').mockImplementation();
            expect(
                await fetchBlockHeight(() =>
                    Promise.reject(new Error('offline'))
                )
            ).toBe(0);
            log.mockRestore();
        });

        it('returns 0 (unknown) when the backend reports no height', async () => {
            expect(await fetchBlockHeight(async () => undefined)).toBe(0);
            expect(await fetchBlockHeight(async () => 0)).toBe(0);
        });
    });

    describe('nativeSwapEndpoint', () => {
        it.each([
            ['https://satsrouting.exchange/v2', 'https://satsrouting.exchange'],
            ['https://swap.coinos.io/v2', 'https://swap.coinos.io'],
            [
                'https://api.testnet.boltz.exchange/v2',
                'https://api.testnet.boltz.exchange'
            ],
            [
                'https://swaps.zeuslsp.com/api/v2',
                'https://swaps.zeuslsp.com/api'
            ]
        ])('strips /v2 from the default host %s', (endpoint, expected) => {
            expect(nativeSwapEndpoint(endpoint)).toBe(expected);
        });

        it('leaves a custom host without /v2 unchanged', () => {
            expect(nativeSwapEndpoint('http://192.168.1.5:9001')).toBe(
                'http://192.168.1.5:9001'
            );
        });

        it('handles a trailing slash', () => {
            expect(nativeSwapEndpoint('http://192.168.1.5:9001/v2/')).toBe(
                'http://192.168.1.5:9001'
            );
            expect(nativeSwapEndpoint('http://192.168.1.5:9001/')).toBe(
                'http://192.168.1.5:9001'
            );
            expect(nativeSwapEndpoint('http://192.168.1.5:9001//v2')).toBe(
                'http://192.168.1.5:9001'
            );
        });

        it('keeps a /v2 that is not at the end', () => {
            // replace('/v2', '') removed the first match anywhere, here
            // breaking the host itself
            expect(nativeSwapEndpoint('https://v2.swaps.example/v2')).toBe(
                'https://v2.swaps.example'
            );
            expect(nativeSwapEndpoint('https://swaps.example/v2/api')).toBe(
                'https://swaps.example/v2/api'
            );
        });
    });

    describe('purgeLegacyRescueKeyFiles', () => {
        const exists = RNFS.exists as jest.Mock;
        const unlink = RNFS.unlink as jest.Mock;

        beforeEach(() => {
            Platform.OS = 'ios';
            exists.mockReset().mockResolvedValue(false);
            unlink.mockReset().mockResolvedValue(undefined);
        });

        it('does nothing when no legacy file exists', async () => {
            await purgeLegacyRescueKeyFiles();
            expect(exists).toHaveBeenCalledWith(`/docs/${RESCUE_KEY_FILENAME}`);
            expect(unlink).not.toHaveBeenCalled();
        });

        it('unlinks the legacy iOS Documents file when present', async () => {
            exists.mockResolvedValue(true);
            await purgeLegacyRescueKeyFiles();
            expect(unlink).toHaveBeenCalledWith(`/docs/${RESCUE_KEY_FILENAME}`);
        });

        it('unlinks from public Downloads on Android, matching the legacy writer', async () => {
            Platform.OS = 'android';
            exists.mockResolvedValue(true);
            await purgeLegacyRescueKeyFiles();
            expect(exists).toHaveBeenCalledWith(
                `/public-downloads/${RESCUE_KEY_FILENAME}`
            );
            expect(unlink).toHaveBeenCalledWith(
                `/public-downloads/${RESCUE_KEY_FILENAME}`
            );
        });

        it('swallows unlink errors (scoped storage may deny deletion)', async () => {
            exists.mockResolvedValue(true);
            unlink.mockRejectedValue(new Error('EACCES'));
            await expect(purgeLegacyRescueKeyFiles()).resolves.toBeUndefined();
        });
    });

    describe('unlinkRescueKeyStagingFile', () => {
        const exists = RNFS.exists as jest.Mock;
        const unlink = RNFS.unlink as jest.Mock;

        beforeEach(() => {
            exists.mockReset().mockResolvedValue(false);
            unlink.mockReset().mockResolvedValue(undefined);
        });

        it('does nothing when no staging file exists', async () => {
            await unlinkRescueKeyStagingFile();
            expect(exists).toHaveBeenCalledWith(
                `/cache/${RESCUE_KEY_FILENAME}`
            );
            expect(unlink).not.toHaveBeenCalled();
        });

        it('unlinks the staging file when present', async () => {
            exists.mockResolvedValue(true);
            await unlinkRescueKeyStagingFile();
            expect(unlink).toHaveBeenCalledWith(
                `/cache/${RESCUE_KEY_FILENAME}`
            );
        });

        it('swallows unlink errors', async () => {
            exists.mockResolvedValue(true);
            unlink.mockRejectedValue(new Error('EBUSY'));
            await expect(unlinkRescueKeyStagingFile()).resolves.toBeUndefined();
        });
    });

    describe('saveRescueKeyFile', () => {
        const exists = RNFS.exists as jest.Mock;
        const unlink = RNFS.unlink as jest.Mock;
        const writeFile = RNFS.writeFile as jest.Mock;
        const stagingPath = `/cache/${RESCUE_KEY_FILENAME}`;
        const mnemonic = 'abandon ability able about above absent';

        beforeEach(() => {
            exists.mockReset().mockResolvedValue(false);
            unlink.mockReset().mockResolvedValue(undefined);
            writeFile.mockReset().mockResolvedValue(undefined);
            mockSaveDocuments
                .mockReset()
                .mockResolvedValue([
                    { uri: 'content://saved', name: null, error: null }
                ]);
        });

        it('stages the mnemonic JSON and presents the system save dialog', async () => {
            await saveRescueKeyFile(mnemonic);

            expect(writeFile).toHaveBeenCalledWith(
                stagingPath,
                JSON.stringify({ mnemonic }, null, 2),
                'utf8'
            );
            expect(mockSaveDocuments).toHaveBeenCalledWith({
                sourceUris: [`file://${stagingPath}`],
                fileName: RESCUE_KEY_FILENAME,
                mimeType: 'application/json',
                copy: true
            });
        });

        it('removes the staging file after a successful save', async () => {
            // The staging file exists once written; the finally-unlink must
            // see and delete it.
            writeFile.mockImplementation(async () => {
                exists.mockResolvedValue(true);
            });

            await saveRescueKeyFile(mnemonic);

            expect(unlink).toHaveBeenCalledWith(stagingPath);
        });

        it('removes the staging file and rethrows when the user cancels the dialog', async () => {
            writeFile.mockImplementation(async () => {
                exists.mockResolvedValue(true);
            });
            mockSaveDocuments.mockRejectedValue(
                Object.assign(new Error('user canceled'), {
                    code: 'OPERATION_CANCELED'
                })
            );

            await expect(saveRescueKeyFile(mnemonic)).rejects.toMatchObject({
                code: 'OPERATION_CANCELED'
            });
            expect(unlink).toHaveBeenCalledWith(stagingPath);
        });

        it('throws when the save dialog reports a write error', async () => {
            mockSaveDocuments.mockResolvedValue([
                { uri: 'content://saved', name: null, error: 'write failed' }
            ]);

            await expect(saveRescueKeyFile(mnemonic)).rejects.toThrow(
                'write failed'
            );
        });
    });

    describe('deriveSwapPreimage', () => {
        // Pins the derivation so the creation path and the rescue path can
        // never drift apart: a swap created under one derivation and
        // rescued under another produces an unspendable claim, which the
        // host settles in its own favour at timeout.
        //
        // Vectors: BIP39 canonical mnemonic -> m/44/0/0/0/<index> ->
        // sha256(childPrivKey).
        const derivedPreimage = (index: number): Buffer => {
            const hdKey = HDKey.fromMasterSeed(
                mnemonicToSeedSync(RESCUE_MNEMONIC)
            );
            const childKey = hdKey.derive(`m/44/0/0/0/${index}`);
            return deriveSwapPreimage(childKey.privateKey!);
        };

        it('derives the pinned preimage for a known rescue key and index', () => {
            expect(derivedPreimage(0).toString('hex')).toBe(
                '03c0b3323daab895d806870bd1f050bdca624a24882d3e317b151d537fa75bb7'
            );
            expect(derivedPreimage(7).toString('hex')).toBe(
                '6f2731a6d8db87dfc8cc6d0b2371ae4e2009017016523b7871701a9d51aaae27'
            );
        });

        it('derives the payment hash the host committed to at creation', () => {
            // What ZEUS sends as preimageHash when creating the swap, and
            // therefore what the rescued claim has to be able to reproduce.
            expect(crypto.sha256(derivedPreimage(0)).toString('hex')).toBe(
                '5230e9679c6a67a8ea551827a8072a29d1850b5c26b92f3e1d61602f67314502'
            );
        });

        it('is deterministic and index-scoped', () => {
            expect(derivedPreimage(0).equals(derivedPreimage(0))).toBe(true);
            expect(derivedPreimage(0).equals(derivedPreimage(1))).toBe(false);
        });

        it('accepts a Uint8Array private key as bip32 returns it', () => {
            const privateKey = Uint8Array.from(Array(32).fill(1));
            expect(deriveSwapPreimage(privateKey)).toEqual(
                crypto.sha256(Buffer.from(privateKey))
            );
        });
    });

    // boltz-client v2.9.0 pkg/boltz/swaptree_test.go, BTC reverse swap
    describe('swapNetworkName', () => {
        it.each([
            [{}, 'mainnet'],
            [undefined, 'mainnet'],
            [{ isTestNet: true }, 'testnet'],
            [{ isSigNet: true }, 'testnet'],
            [{ isMutinynet: true }, 'testnet'],
            [{ isRegTest: true }, 'regtest'],
            [{ isRegTest: true, isTestNet: true }, 'regtest']
        ])('maps %j to %s', (nodeInfo, name) => {
            expect(swapNetworkName(nodeInfo as any)).toBe(name);
        });
    });

    describe('isAlreadyBroadcastError', () => {
        it.each([
            'sendrawtransaction RPC error: {"code":-27,"message":"Transaction already in block chain"}',
            'sendrawtransaction RPC error: {"code":-27,"message":"Transaction outputs already in utxo set"}',
            'txn-already-in-mempool',
            'txn-already-known',
            'transaction already exists'
        ])('treats %s as already broadcast', (message) => {
            expect(isAlreadyBroadcastError(message)).toBe(true);
        });

        it.each([
            'bad-txns-inputs-missingorspent',
            'non-final',
            'min relay fee not met',
            '',
            undefined
        ])('treats %s as a failure', (message) => {
            expect(isAlreadyBroadcastError(message)).toBe(false);
        });
    });

    describe('rescuedLockupFloor', () => {
        it.each([
            [100000, 90000],
            [25000, 22500],
            [10000, 9000],
            // 90% of 33333 is 29999.7, rounded up
            [33333, 30000],
            [1, 1]
        ])('claims %s sats paid without asking from %s sats', (paid, floor) => {
            expect(rescuedLockupFloor(paid)).toBe(floor);
        });
    });

    describe('reverse swap lockup verification', () => {
        const hex = (value: string) => Buffer.from(value, 'hex');
        const pubFromPriv = (priv: string) =>
            Buffer.from(ecc.pointFromScalar(hex(priv), true)!);

        const OUR_PUBKEY = pubFromPriv(
            '7886fd6464350f85c941bd80c824b1ad4f776b0aa1b4783a300b987d69966086'
        );
        const SERVER_PUBKEY =
            '0328baf0584489b39d218d0a59bbee01e93be6fba696b348a4033045f3cdc7dc37';
        const PREIMAGE_HASH = hex(
            'a1164fdb247b47931ed41fa1bd53391205406aa723adf4fda10b9ed013001016'
        );
        const TIMEOUT = 827793;
        const CLAIM_LEAF =
            '82012088a914fedcea7dea7e4c7923984fab9c0b409a4ea7f38a882017ccb3202dd3a3ad29f4bc046f2b51904ece962a6e5b05da73f5eb5eeb99b1b3ac';
        const REFUND_LEAF =
            '2028baf0584489b39d218d0a59bbee01e93be6fba696b348a4033045f3cdc7dc37ad0391a10cb1';
        const LOCKUP_ADDRESS =
            'bc1prmxmvl5z79ddhesfzu3ya0f8ck9k3tfvdcrxfzc8t9s7stm4nfrsyc9hzw';
        // a valid taproot address for a different swap (the submarine
        // vector from the same boltz-client test)
        const OTHER_TAPROOT_ADDRESS =
            'bc1px6up6cxg2vhf049x9g0v8wcztc0vvvd25zjqt6qf3streqvuzm7qm0dpkp';
        const OTHER_PUBKEY = pubFromPriv('01'.repeat(32));

        const response = (overrides: any = {}) => ({
            swapTree: {
                claimLeaf: { version: 192, output: CLAIM_LEAF },
                refundLeaf: { version: 192, output: REFUND_LEAF }
            },
            lockupAddress: LOCKUP_ADDRESS,
            serverPubKey: SERVER_PUBKEY,
            timeoutBlockHeight: TIMEOUT,
            onchainAmount: 100000,
            ourPubKey: OUR_PUBKEY,
            preimageHash: PREIMAGE_HASH,
            ...overrides
        });

        describe('aggregateMusigKeys', () => {
            // BIP 327 key_agg_vectors.json
            const X = [
                '02F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9',
                '03DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659',
                '023590A94E768F8E1815C2F24B4D80A8E3149316C3518CE7B7AD338368D038CA66'
            ].map(hex);

            it.each([
                [
                    [0, 1, 2],
                    '90539EEDE565F5D054F32CC0C220126889ED1E5D193BAF15AEF344FE59D4610C'
                ],
                [
                    [2, 1, 0],
                    '6204DE8B083426DC6EAF9502D27024D53FC826BF7D2012148A0575435DF54B2B'
                ],
                [
                    [0, 0, 0],
                    'B436E3BAD62B8CD409969A224731C193D051162D8C5AE8B109306127DA3AA935'
                ],
                [
                    [0, 0, 1, 1],
                    '69BC22BFA5D106306E48A20679DE1D7389386124D07571D0D872686028C26A3E'
                ]
            ])('matches BIP 327 vector for keys %j', (indices, expected) => {
                expect(
                    aggregateMusigKeys(indices.map((i) => X[i]))
                        .toString('hex')
                        .toUpperCase()
                ).toBe(expected);
            });
        });

        it('rebuilds the boltz-client reverse swap leaves byte for byte', () => {
            const { claimLeaf, refundLeaf } = buildReverseSwapLeaves({
                claimPubKey: OUR_PUBKEY,
                refundPubKey: hex(SERVER_PUBKEY),
                preimageHash: PREIMAGE_HASH,
                timeoutBlockHeight: TIMEOUT
            });
            expect(claimLeaf.toString('hex')).toBe(CLAIM_LEAF);
            expect(refundLeaf.toString('hex')).toBe(REFUND_LEAF);
        });

        // In the app, the buffer polyfill's subarray returns a plain
        // Uint8Array, so the x-only key reached script.compile as one and
        // was compiled as OP_0. Plain Uint8Array keys reproduce that here.
        it('rebuilds the same leaves from plain Uint8Array keys', () => {
            const { claimLeaf, refundLeaf } = buildReverseSwapLeaves({
                claimPubKey: Uint8Array.from(OUR_PUBKEY) as Buffer,
                refundPubKey: Uint8Array.from(hex(SERVER_PUBKEY)) as Buffer,
                preimageHash: PREIMAGE_HASH,
                timeoutBlockHeight: TIMEOUT
            });
            expect(claimLeaf.toString('hex')).toBe(CLAIM_LEAF);
            expect(refundLeaf.toString('hex')).toBe(REFUND_LEAF);
        });

        it('derives the boltz-client reverse swap lockup address', () => {
            const outputKey = deriveReverseSwapOutputKey({
                ourPubKey: OUR_PUBKEY,
                serverPubKey: hex(SERVER_PUBKEY),
                claimLeaf: hex(CLAIM_LEAF),
                refundLeaf: hex(REFUND_LEAF)
            });
            const check = verifyReverseSwapResponse(response());
            expect(check.valid).toBe(true);
            expect(check.valid && check.outputScript.toString('hex')).toBe(
                `5120${outputKey.toString('hex')}`
            );
        });

        describe('verifyReverseSwapResponse', () => {
            const otherClaimLeaf = (
                claimPubKey: Buffer,
                preimageHash: Buffer
            ) =>
                buildReverseSwapLeaves({
                    claimPubKey,
                    refundPubKey: hex(SERVER_PUBKEY),
                    preimageHash,
                    timeoutBlockHeight: TIMEOUT
                }).claimLeaf.toString('hex');

            it('accepts the vector with an on-chain amount above the minimum', () => {
                expect(
                    verifyReverseSwapResponse(
                        response({ minOnchainAmount: 99000 })
                    ).valid
                ).toBe(true);
            });

            it('accepts an on-chain amount equal to the minimum', () => {
                expect(
                    verifyReverseSwapResponse(
                        response({ minOnchainAmount: 100000 })
                    ).valid
                ).toBe(true);
            });

            it('accepts a stored swap with no on-chain amount and no minimum', () => {
                expect(
                    verifyReverseSwapResponse(
                        response({ onchainAmount: undefined })
                    ).valid
                ).toBe(true);
            });

            it.each([
                [
                    'the lockup address is another taproot address',
                    { lockupAddress: OTHER_TAPROOT_ADDRESS },
                    'lockup-address-mismatch'
                ],
                [
                    'the lockup address is not taproot',
                    {
                        lockupAddress:
                            'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
                    },
                    'lockup-address-mismatch'
                ],
                [
                    'the lockup address is garbage',
                    { lockupAddress: 'not-an-address' },
                    'lockup-address-mismatch'
                ],
                [
                    'the claim leaf pays another key',
                    {
                        swapTree: {
                            claimLeaf: {
                                version: 192,
                                output: otherClaimLeaf(
                                    OTHER_PUBKEY,
                                    PREIMAGE_HASH
                                )
                            },
                            refundLeaf: { version: 192, output: REFUND_LEAF }
                        }
                    },
                    'claim-leaf-mismatch'
                ],
                [
                    'the claim leaf commits to another preimage hash',
                    {
                        swapTree: {
                            claimLeaf: {
                                version: 192,
                                output: otherClaimLeaf(
                                    OUR_PUBKEY,
                                    Buffer.alloc(32, 9)
                                )
                            },
                            refundLeaf: { version: 192, output: REFUND_LEAF }
                        }
                    },
                    'claim-leaf-mismatch'
                ],
                [
                    'the refund leaf has another timeout',
                    { timeoutBlockHeight: TIMEOUT + 1 },
                    'refund-leaf-mismatch'
                ],
                [
                    'a leaf has a non-tapscript version',
                    {
                        swapTree: {
                            claimLeaf: { version: 0xc4, output: CLAIM_LEAF },
                            refundLeaf: { version: 192, output: REFUND_LEAF }
                        }
                    },
                    'leaf-version'
                ],
                [
                    'the server key is not the one in the refund leaf',
                    {
                        serverPubKey: OTHER_PUBKEY.toString('hex'),
                        timeoutBlockHeight: undefined
                    },
                    'refund-leaf-mismatch'
                ],
                [
                    'the on-chain amount is not above the minimum',
                    { onchainAmount: 1000, minOnchainAmount: 99000 },
                    'onchain-amount-low'
                ],
                [
                    'the on-chain amount is missing but a minimum is set',
                    { onchainAmount: undefined, minOnchainAmount: 99000 },
                    'onchain-amount-low'
                ],
                [
                    'the on-chain amount is one sat below the minimum',
                    { onchainAmount: 98999, minOnchainAmount: 99000 },
                    'onchain-amount-low'
                ],
                [
                    'the on-chain amount is Infinity',
                    { onchainAmount: Infinity, minOnchainAmount: 99000 },
                    'onchain-amount-invalid'
                ],
                [
                    'the on-chain amount is an array',
                    { onchainAmount: [Infinity], minOnchainAmount: 99000 },
                    'onchain-amount-invalid'
                ],
                [
                    'the on-chain amount is a numeric string',
                    { onchainAmount: '100000', minOnchainAmount: 99000 },
                    'onchain-amount-invalid'
                ],
                [
                    'the on-chain amount is not a whole number',
                    { onchainAmount: 99000.5, minOnchainAmount: 99000 },
                    'onchain-amount-invalid'
                ],
                [
                    'a stored on-chain amount is [null]',
                    { onchainAmount: [null] },
                    'onchain-amount-invalid'
                ],
                [
                    'a stored on-chain amount is 0',
                    { onchainAmount: 0 },
                    'onchain-amount-invalid'
                ],
                [
                    'the swap tree is missing',
                    { swapTree: undefined },
                    'missing-fields'
                ],
                [
                    'the lockup address is missing',
                    { lockupAddress: undefined },
                    'missing-fields'
                ],
                [
                    'the server key is not a point',
                    { serverPubKey: 'ab' },
                    'missing-fields'
                ]
            ])('rejects when %s', (_, overrides, reason) => {
                expect(verifyReverseSwapResponse(response(overrides))).toEqual({
                    valid: false,
                    reason
                });
            });

            it('rejects an uncompressed server key whose lockup address matches the raw-bytes aggregate', () => {
                // The same point in 65-byte form. KeyAgg over those bytes
                // gives another output key than native boltz-client, which
                // aggregates compressed keys, so a host could fund this
                // address, take the preimage from the cooperative claim
                // request, and leave the claim unsignable.
                const uncompressed = Buffer.from(
                    ecc.pointCompress(hex(SERVER_PUBKEY), false)
                );
                expect(uncompressed).toHaveLength(65);
                const rawBytesKey = deriveReverseSwapOutputKey({
                    ourPubKey: OUR_PUBKEY,
                    serverPubKey: uncompressed,
                    claimLeaf: hex(CLAIM_LEAF),
                    refundLeaf: hex(REFUND_LEAF)
                });
                const nativeKey =
                    bitcoinAddress.fromBech32(LOCKUP_ADDRESS).data;
                expect(rawBytesKey.equals(Buffer.from(nativeKey))).toBe(false);

                expect(
                    verifyReverseSwapResponse(
                        response({
                            serverPubKey: uncompressed.toString('hex'),
                            lockupAddress: bitcoinAddress.toBech32(
                                rawBytesKey,
                                1,
                                'bc'
                            )
                        })
                    )
                ).toEqual({ valid: false, reason: 'server-key-encoding' });
            });

            it('rejects an uncompressed server key with the native lockup address', () => {
                expect(
                    verifyReverseSwapResponse(
                        response({
                            serverPubKey: Buffer.from(
                                ecc.pointCompress(hex(SERVER_PUBKEY), false)
                            ).toString('hex')
                        })
                    )
                ).toEqual({ valid: false, reason: 'server-key-encoding' });
            });

            it('accepts a rescued swap without a timeout or leaf versions', () => {
                expect(
                    verifyReverseSwapResponse(
                        response({
                            swapTree: {
                                claimLeaf: { output: CLAIM_LEAF },
                                refundLeaf: { output: REFUND_LEAF }
                            },
                            timeoutBlockHeight: undefined,
                            onchainAmount: undefined
                        })
                    ).valid
                ).toBe(true);
            });

            it('extracts the refund height from the reference script when metadata is absent', () => {
                expect(
                    verifyReverseSwapResponse(
                        response({ timeoutBlockHeight: undefined })
                    )
                ).toMatchObject({
                    valid: true,
                    timeoutBlockHeight: TIMEOUT
                });
            });

            it.each([0, -1, 500000000, 1700000000])(
                'rejects a rescued refund script with non-height CLTV %s',
                (height) => {
                    const { refundLeaf } = buildReverseSwapLeaves({
                        claimPubKey: OUR_PUBKEY,
                        refundPubKey: hex(SERVER_PUBKEY),
                        preimageHash: PREIMAGE_HASH,
                        timeoutBlockHeight: height
                    });
                    expect(
                        verifyReverseSwapResponse(
                            response({
                                timeoutBlockHeight: undefined,
                                swapTree: {
                                    claimLeaf: { output: CLAIM_LEAF },
                                    refundLeaf: {
                                        output: refundLeaf.toString('hex')
                                    }
                                }
                            })
                        )
                    ).toEqual({ valid: false, reason: 'refund-leaf-mismatch' });
                }
            );

            it.each([1, 16, 17, 499999999])(
                'decodes canonical refund height %s including small-integer opcodes',
                (height) => {
                    const { claimLeaf, refundLeaf } = buildReverseSwapLeaves({
                        claimPubKey: OUR_PUBKEY,
                        refundPubKey: hex(SERVER_PUBKEY),
                        preimageHash: PREIMAGE_HASH,
                        timeoutBlockHeight: height
                    });
                    const pubkey = deriveReverseSwapOutputKey({
                        ourPubKey: OUR_PUBKEY,
                        serverPubKey: hex(SERVER_PUBKEY),
                        claimLeaf,
                        refundLeaf
                    });
                    expect(
                        verifyReverseSwapResponse(
                            response({
                                timeoutBlockHeight: undefined,
                                lockupAddress: payments.p2tr({ pubkey })
                                    .address,
                                swapTree: {
                                    claimLeaf: {
                                        output: claimLeaf.toString('hex')
                                    },
                                    refundLeaf: {
                                        output: refundLeaf.toString('hex')
                                    }
                                }
                            })
                        )
                    ).toMatchObject({
                        valid: true,
                        timeoutBlockHeight: height
                    });
                }
            );

            it.each(['0491a10c00', '0691a10c000000', '4c0391a10c'])(
                'rejects nonminimal or oversized refund operands %s',
                (operand) => {
                    expect(
                        verifyReverseSwapResponse(
                            response({
                                timeoutBlockHeight: undefined,
                                swapTree: {
                                    claimLeaf: { output: CLAIM_LEAF },
                                    refundLeaf: {
                                        output: `20${SERVER_PUBKEY.slice(
                                            2
                                        )}ad${operand}b1`
                                    }
                                }
                            })
                        )
                    ).toEqual({ valid: false, reason: 'refund-leaf-mismatch' });
                }
            );
        });

        describe('checkLockupOutput', () => {
            const check = verifyReverseSwapResponse(response());
            const outputScript = check.valid
                ? check.outputScript
                : Buffer.alloc(0);
            const scriptHex = outputScript.toString('hex');
            const tx = (vout: any[], confirmed = true) => ({
                vout,
                status: { confirmed }
            });

            it.each([
                [
                    'a confirmed output for the exact amount',
                    tx([{ scriptpubkey: scriptHex, value: 100000 }]),
                    100000,
                    'ok'
                ],
                [
                    'a confirmed output above the amount',
                    tx([{ scriptpubkey: scriptHex, value: 100500 }]),
                    100000,
                    'ok'
                ],
                [
                    'an unconfirmed output',
                    tx([{ scriptpubkey: scriptHex, value: 100000 }], false),
                    100000,
                    'unconfirmed'
                ],
                [
                    'no output to the lockup script',
                    tx([
                        {
                            scriptpubkey: '0014' + '00'.repeat(20),
                            value: 100000
                        }
                    ]),
                    100000,
                    'missing-output'
                ],
                [
                    'an output far below the amount',
                    tx([{ scriptpubkey: scriptHex, value: 1000 }]),
                    100000,
                    'underfunded'
                ],
                [
                    'two outputs to the script, only the second funded (the claim spends the first)',
                    tx([
                        { scriptpubkey: scriptHex, value: 1000 },
                        { scriptpubkey: scriptHex, value: 100000 }
                    ]),
                    100000,
                    'underfunded'
                ],
                [
                    'two outputs to the script, the first funded',
                    tx([
                        { scriptpubkey: scriptHex, value: 100000 },
                        { scriptpubkey: scriptHex, value: 1000 }
                    ]),
                    100000,
                    'ok'
                ],
                [
                    'a v0 output with the same program ahead of ours (the claim would pick it)',
                    tx([
                        {
                            scriptpubkey: '0020' + scriptHex.slice(4),
                            value: 330
                        },
                        { scriptpubkey: scriptHex, value: 100000 }
                    ]),
                    100000,
                    'missing-output'
                ],
                [
                    'an uppercase script hex',
                    tx([
                        { scriptpubkey: scriptHex.toUpperCase(), value: 100000 }
                    ]),
                    100000,
                    'ok'
                ],
                [
                    'a rescued swap with no recorded amount',
                    tx([{ scriptpubkey: scriptHex, value: 1 }]),
                    undefined,
                    'ok'
                ],
                ['an empty response', {}, 100000, 'missing-output']
            ])(
                'returns the status for %s',
                (_, esploraTx, minAmount, expected) => {
                    expect(
                        checkLockupOutput(
                            esploraTx as any,
                            outputScript,
                            minAmount
                        )
                    ).toBe(expected);
                }
            );
        });
    });

    describe('verifySubmarineSwapResponse', () => {
        const hex = (value: string) => Buffer.from(value, 'hex');
        const pubFromPriv = (priv: string) =>
            Buffer.from(ecc.pointFromScalar(hex(priv), true)!);

        // submarine vector from boltz-client's pkg/boltz/swaptree_test.go
        const OUR_PUBKEY = pubFromPriv(
            '265238cbdc33eafd2ab2c9bfc3b38fcd9b4d610c62973a85ea74662147eeed99'
        );
        const SERVER_PUBKEY =
            '020e9e82ede019c483ef12f0a05a2f602be53a10f72cce88d6975a24592cf9ce07';
        const PREIMAGE_HASH = hex(
            '8cc63191120acf891b9eff49136a92c421e833171ace1ee94a0838052f0c0f86'
        );
        const TIMEOUT = 828670;
        const CLAIM_LEAF =
            'a9140aa6567ec32c5f62f0413be0fddc819f1d6fd0dd88200e9e82ede019c483ef12f0a05a2f602be53a10f72cce88d6975a24592cf9ce07ac';
        const REFUND_LEAF =
            '2078711c01248c5db8436e07c43d651355a1415f3f43d4edf2d2147bfa66c20605ad03fea40cb1';
        const ADDRESS =
            'bc1px6up6cxg2vhf049x9g0v8wcztc0vvvd25zjqt6qf3streqvuzm7qm0dpkp';
        const OTHER_PUBKEY = pubFromPriv('01'.repeat(32));
        const UNRELATED_ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
        // the right witness program under a non-standard bech32 prefix
        const NONSTANDARD_ADDRESS = bitcoinAddress.toBech32(
            Buffer.from(bitcoinAddress.fromBech32(ADDRESS).data),
            1,
            'bc1p@example.com?x='
        );

        // a consistent tree and address for these keys, hash and timeout
        const swap = ({
            claimPubKey = hex(SERVER_PUBKEY),
            refundPubKey = OUR_PUBKEY,
            preimageHash = PREIMAGE_HASH,
            timeoutBlockHeight = TIMEOUT
        } = {}) => {
            const { claimLeaf, refundLeaf } = buildSubmarineSwapLeaves({
                claimPubKey,
                refundPubKey,
                preimageHash,
                timeoutBlockHeight
            });
            const pubkey = deriveReverseSwapOutputKey({
                ourPubKey: refundPubKey,
                serverPubKey: claimPubKey,
                claimLeaf,
                refundLeaf
            });
            return {
                swapTree: {
                    claimLeaf: {
                        version: 192,
                        output: claimLeaf.toString('hex')
                    },
                    refundLeaf: {
                        version: 192,
                        output: refundLeaf.toString('hex')
                    }
                },
                address: payments.p2tr({ pubkey }).address,
                serverPubKey: claimPubKey.toString('hex'),
                timeoutBlockHeight
            };
        };

        const response = (overrides: any = {}) => ({
            swapTree: {
                claimLeaf: { version: 192, output: CLAIM_LEAF },
                refundLeaf: { version: 192, output: REFUND_LEAF }
            },
            address: ADDRESS,
            serverPubKey: SERVER_PUBKEY,
            timeoutBlockHeight: TIMEOUT,
            expectedAmount: 100400,
            ourPubKey: OUR_PUBKEY,
            preimageHash: PREIMAGE_HASH,
            maxExpectedAmount: 100400,
            bech32Prefix: 'bc',
            ...overrides
        });

        it('builds the leaves and address of the boltz-client vector', () => {
            const built = swap();
            expect(built.swapTree.claimLeaf.output).toBe(CLAIM_LEAF);
            expect(built.swapTree.refundLeaf.output).toBe(REFUND_LEAF);
            expect(built.address).toBe(ADDRESS);
        });

        it('accepts the boltz-client vector for our key, hash and amount', () => {
            expect(verifySubmarineSwapResponse(response())).toEqual({
                valid: true
            });
        });

        it('accepts an amount below the quote', () => {
            expect(
                verifySubmarineSwapResponse(
                    response({ expectedAmount: 100399 })
                )
            ).toEqual({ valid: true });
        });

        it('accepts an amount one sat above the quote (host fee rounding)', () => {
            expect(
                verifySubmarineSwapResponse(
                    response({ expectedAmount: 100401 })
                )
            ).toEqual({ valid: true });
        });

        describe("the host's floating point percentage fee", () => {
            // boltz-backend charges Math.ceil(percentage / 100 * amount):
            // 0.07 / 100 * 30000 is 21.000000000000004, so 22 sats
            const invoiceSats = 30000;
            const percentage = 0.07;
            const hostAmount =
                invoiceSats + Math.ceil((percentage / 100) * invoiceSats);
            const maxExpectedAmount = calculateSendAmount(
                new BigNumber(invoiceSats),
                percentage,
                0,
                false
            ).toNumber();

            it('is one sat above the exact quote', () => {
                expect(maxExpectedAmount).toBe(30021);
                expect(hostAmount).toBe(30022);
            });

            it('is accepted', () => {
                expect(
                    verifySubmarineSwapResponse(
                        response({
                            expectedAmount: hostAmount,
                            maxExpectedAmount
                        })
                    )
                ).toEqual({ valid: true });
            });

            it('is rejected when the host asks for 2 sats more', () => {
                expect(
                    verifySubmarineSwapResponse(
                        response({
                            expectedAmount: hostAmount + 1,
                            maxExpectedAmount
                        })
                    )
                ).toEqual({ valid: false, reason: 'expected-amount-high' });
            });
        });

        it('accepts leaves without a version and uppercase hex', () => {
            expect(
                verifySubmarineSwapResponse(
                    response({
                        swapTree: {
                            claimLeaf: { output: CLAIM_LEAF.toUpperCase() },
                            refundLeaf: { output: REFUND_LEAF.toUpperCase() }
                        },
                        serverPubKey: SERVER_PUBKEY.toUpperCase()
                    })
                )
            ).toEqual({ valid: true });
        });

        it('accepts a regtest swap spelled with the regtest prefix', () => {
            const regtest = bitcoinAddress.toBech32(
                Buffer.from(bitcoinAddress.fromBech32(ADDRESS).data),
                1,
                'bcrt'
            );
            expect(
                verifySubmarineSwapResponse(
                    response({ address: regtest, bech32Prefix: 'bcrt' })
                )
            ).toEqual({ valid: true });
        });

        it('the non-standard address decodes to the swap witness program', () => {
            const decoded = bitcoinAddress.fromBech32(NONSTANDARD_ADDRESS);
            expect(decoded.version).toBe(1);
            expect(Buffer.from(decoded.data)).toEqual(
                Buffer.from(bitcoinAddress.fromBech32(ADDRESS).data)
            );
        });

        it.each([
            [
                'the address is an unrelated address',
                { address: UNRELATED_ADDRESS },
                'lockup-address-mismatch'
            ],
            [
                'the address has the right witness program under another prefix',
                { address: NONSTANDARD_ADDRESS },
                'lockup-address-mismatch'
            ],
            [
                'the address is for another network',
                { bech32Prefix: 'tb' },
                'lockup-address-mismatch'
            ],
            [
                'the address is the taproot output of another swap',
                { address: swap({ refundPubKey: OTHER_PUBKEY }).address },
                'lockup-address-mismatch'
            ],
            [
                'the address is a key-path-only output of the server key',
                {
                    address: payments.p2tr({
                        internalPubkey: hex(SERVER_PUBKEY).subarray(1)
                    }).address
                },
                'lockup-address-mismatch'
            ],
            [
                'the address is garbage',
                { address: 'not-an-address' },
                'lockup-address-mismatch'
            ],
            [
                'the whole swap refunds another key',
                swap({ refundPubKey: OTHER_PUBKEY }),
                'refund-leaf-mismatch'
            ],
            [
                'the whole swap commits to another payment hash',
                swap({ preimageHash: Buffer.alloc(32, 9) }),
                'claim-leaf-mismatch'
            ],
            [
                'the claim leaf pays a key other than the stated server key',
                {
                    ...swap({ claimPubKey: OTHER_PUBKEY }),
                    serverPubKey: SERVER_PUBKEY
                },
                'claim-leaf-mismatch'
            ],
            [
                'the claim leaf needs no preimage',
                {
                    swapTree: {
                        claimLeaf: {
                            version: 192,
                            output: `20${SERVER_PUBKEY.slice(2)}ac`
                        },
                        refundLeaf: { version: 192, output: REFUND_LEAF }
                    }
                },
                'claim-leaf-mismatch'
            ],
            [
                'the refund leaf has a later timeout than stated',
                {
                    ...swap({ timeoutBlockHeight: TIMEOUT + 1 }),
                    timeoutBlockHeight: TIMEOUT
                },
                'refund-leaf-mismatch'
            ],
            [
                'the timeout is a timestamp',
                swap({ timeoutBlockHeight: 1700000000 }),
                'timeout'
            ],
            [
                'the timeout is missing',
                { timeoutBlockHeight: undefined },
                'timeout'
            ],
            [
                'the timeout is a string',
                { timeoutBlockHeight: String(TIMEOUT) },
                'timeout'
            ],
            [
                'a leaf has a non-tapscript version',
                {
                    swapTree: {
                        claimLeaf: { version: 192, output: CLAIM_LEAF },
                        refundLeaf: { version: 0xc4, output: REFUND_LEAF }
                    }
                },
                'leaf-version'
            ],
            // Buffer.from stops at the first non-hex character
            [
                'the claim leaf has trailing non-hex characters',
                {
                    swapTree: {
                        claimLeaf: { version: 192, output: `${CLAIM_LEAF}zz` },
                        refundLeaf: { version: 192, output: REFUND_LEAF }
                    }
                },
                'claim-leaf-mismatch'
            ],
            [
                'the refund leaf has trailing non-hex characters',
                {
                    swapTree: {
                        claimLeaf: { version: 192, output: CLAIM_LEAF },
                        refundLeaf: { version: 192, output: `${REFUND_LEAF}zz` }
                    }
                },
                'refund-leaf-mismatch'
            ],
            [
                'the server key has trailing non-hex characters',
                { serverPubKey: `${SERVER_PUBKEY}zz` },
                'server-key-encoding'
            ],
            [
                'the server key is uncompressed',
                {
                    serverPubKey: Buffer.from(
                        ecc.pointCompress(hex(SERVER_PUBKEY), false)
                    ).toString('hex')
                },
                'server-key-encoding'
            ],
            [
                'the server key is not a point',
                { serverPubKey: `02${'ff'.repeat(32)}` },
                'server-key-encoding'
            ],
            [
                'the expected amount is more than one sat above the quoted amount',
                { expectedAmount: 100402 },
                'expected-amount-high'
            ],
            [
                'the expected amount is missing',
                { expectedAmount: undefined },
                'expected-amount-high'
            ],
            [
                'the expected amount is a string',
                { expectedAmount: '100400' },
                'expected-amount-high'
            ],
            [
                'the expected amount is not positive',
                { expectedAmount: 0 },
                'expected-amount-high'
            ],
            [
                'there is no quoted amount to compare with',
                { maxExpectedAmount: NaN },
                'expected-amount-high'
            ],
            [
                'the swap tree is missing',
                { swapTree: undefined },
                'missing-fields'
            ],
            [
                'the address is missing',
                { address: undefined },
                'missing-fields'
            ],
            [
                'the server key is missing',
                { serverPubKey: undefined },
                'missing-fields'
            ],
            [
                'the invoice has no payment hash',
                { preimageHash: Buffer.alloc(0) },
                'missing-fields'
            ]
        ])('rejects when %s', (_, overrides, reason) => {
            expect(verifySubmarineSwapResponse(response(overrides))).toEqual({
                valid: false,
                reason
            });
        });
    });
});

describe('isSwapAmountInRange', () => {
    // reverse limits apply to the lightning amount, which is the on-chain
    // amount plus the network fee, divided by (1 - service fee)
    const reverseInfo = {
        fees: { percentage: 0.5 },
        limits: { minimal: 25000, maximal: 25000000 }
    };
    // submarine limits apply to the invoice amount
    const submarineInfo = {
        fees: { percentage: 0.1 },
        limits: { minimal: 50000, maximal: 1000000 }
    };

    it('is false without a quote', () => {
        expect(isSwapAmountInRange(undefined, 50000, 500, true)).toBe(false);
        expect(isSwapAmountInRange({}, 50000, 500, true)).toBe(false);
        expect(
            isSwapAmountInRange({ fees: { percentage: 0.5 } }, 50000, 500, true)
        ).toBe(false);
    });

    // a host with no minimum would otherwise accept any of these
    it('is false without a positive amount', () => {
        const noMin = { ...reverseInfo, limits: { maximal: 25000000 } };
        expect(isSwapAmountInRange(noMin, 1, 500, true)).toBe(true);
        expect(isSwapAmountInRange(noMin, 0, 500, true)).toBe(false);
        expect(isSwapAmountInRange(noMin, '0', 500, true)).toBe(false);
        expect(isSwapAmountInRange(noMin, undefined, 500, true)).toBe(false);
        expect(isSwapAmountInRange(noMin, -1, 500, true)).toBe(false);
        expect(isSwapAmountInRange(noMin, 'abc', 500, true)).toBe(false);
    });

    it('checks the reverse minimum against the lightning amount', () => {
        // (24375 + 500) / 0.995 = 25000
        expect(isSwapAmountInRange(reverseInfo, 24375, 500, true)).toBe(true);
        // ceil(24874 / 0.995) = 24999
        expect(isSwapAmountInRange(reverseInfo, 24374, 500, true)).toBe(false);
    });

    it('checks the reverse maximum against the lightning amount', () => {
        // (24874500 + 500) / 0.995 = 25000000
        expect(isSwapAmountInRange(reverseInfo, 24874500, 500, true)).toBe(
            true
        );
        expect(isSwapAmountInRange(reverseInfo, 24874501, 500, true)).toBe(
            false
        );
    });

    it('counts the network fee toward the reverse limits', () => {
        expect(isSwapAmountInRange(reverseInfo, 24375, 501, true)).toBe(true);
        expect(isSwapAmountInRange(reverseInfo, 24374, 501, true)).toBe(true);
        expect(isSwapAmountInRange(reverseInfo, 24374, 499, true)).toBe(false);
    });

    it('checks the submarine limits against the invoice amount', () => {
        expect(isSwapAmountInRange(submarineInfo, 50000, 300, false)).toBe(
            true
        );
        expect(isSwapAmountInRange(submarineInfo, 49999, 300, false)).toBe(
            false
        );
        expect(isSwapAmountInRange(submarineInfo, 1000000, 300, false)).toBe(
            true
        );
        expect(isSwapAmountInRange(submarineInfo, 1000001, 300, false)).toBe(
            false
        );
    });

    it('accepts string amounts', () => {
        expect(isSwapAmountInRange(submarineInfo, '50000', 300, false)).toBe(
            true
        );
    });

    // matches the Swaps view, which treats a missing maximum as no maximum
    it('has no upper bound when the maximum is 0', () => {
        const noMax = { ...reverseInfo, limits: { minimal: 25000 } };
        expect(isSwapAmountInRange(noMax, 1e12, 500, true)).toBe(true);
    });
});

describe('keyIndexAfter', () => {
    it('is 0 when no swap has an index', () => {
        expect(keyIndexAfter([])).toBe(0);
        expect(keyIndexAfter([{ id: 'local' }])).toBe(0);
        expect(keyIndexAfter(undefined as any)).toBe(0);
    });

    it('is one past the highest index of stored and listed swaps', () => {
        expect(
            keyIndexAfter([
                { keyIndex: 3 },
                { claimDetails: { keyIndex: 0 } },
                { refundDetails: { keyIndex: 7 } }
            ])
        ).toBe(8);
    });

    it.each([[-1], [1.5], ['-1'], ['1.5'], ['0x4'], [''], [null]])(
        'ignores the index %p',
        (keyIndex) => {
            expect(keyIndexAfter([{ keyIndex }, { keyIndex: 2 }])).toBe(3);
        }
    );

    it.each([[2147483647], ['2147483647'], [2147483648]])(
        'ignores the index %p, whose successor cannot be derived',
        (keyIndex) => {
            expect(keyIndexAfter([{ keyIndex }, { keyIndex: 2 }])).toBe(3);
        }
    );

    it('counts the last index that leaves one to derive', () => {
        expect(keyIndexAfter([{ keyIndex: 2147483646 }])).toBe(2147483647);
    });

    it('ignores an index past the safe integer range', () => {
        expect(
            keyIndexAfter([{ keyIndex: Number.MAX_VALUE }, { keyIndex: 2 }])
        ).toBe(3);
        expect(
            keyIndexAfter([{ keyIndex: '9007199254740993' }, { keyIndex: 2 }])
        ).toBe(3);
    });

    it('counts an index sent as a string of digits', () => {
        expect(
            keyIndexAfter([
                { claimDetails: { keyIndex: '4' } },
                { keyIndex: 2 }
            ])
        ).toBe(5);
    });
});

describe('submarineSwapPaidBySend', () => {
    const SWAP = {
        id: 'swap',
        type: 'Submarine',
        address: 'bc1pswapaddress',
        bip21: 'bitcoin:bc1pswapaddress?amount=0.001004'
    };
    const stack = (swapData: any, destination: any) => [
        { name: 'Wallet' },
        { name: 'SwapDetails', params: { swapData } },
        { name: 'Send', params: { destination } },
        { name: 'VerifyOnChain', params: { destination, fee: '5' } },
        { name: 'SendingOnChain' }
    ];

    it('returns the swap a send from its pay button went to', () => {
        expect(submarineSwapPaidBySend(stack(SWAP, 'bc1pswapaddress'))).toBe(
            'swap'
        );
    });

    it('matches a destination the QR code gave in upper case', () => {
        expect(submarineSwapPaidBySend(stack(SWAP, 'BC1PSWAPADDRESS'))).toBe(
            'swap'
        );
    });

    it('falls back to the lockup address of older swaps', () => {
        const { address: _address, ...older } = SWAP;
        expect(
            submarineSwapPaidBySend(
                stack(
                    { ...older, lockupAddress: 'bc1pswapaddress' },
                    'bc1pswapaddress'
                )
            )
        ).toBe('swap');
    });

    it('ignores a send whose address the user changed', () => {
        expect(
            submarineSwapPaidBySend(stack(SWAP, 'bc1qsomewhereelse'))
        ).toBeUndefined();
    });

    it('ignores reverse swaps, which are paid over Lightning', () => {
        expect(
            submarineSwapPaidBySend(
                stack({ ...SWAP, type: 'Reverse' }, 'bc1pswapaddress')
            )
        ).toBeUndefined();
    });

    it('ignores sends not started from a swap', () => {
        expect(
            submarineSwapPaidBySend([
                { name: 'Wallet' },
                {
                    name: 'VerifyOnChain',
                    params: { destination: 'bc1pswapaddress' }
                },
                { name: 'SendingOnChain' }
            ])
        ).toBeUndefined();
    });

    it('ignores a SwapDetails opened above the send', () => {
        expect(
            submarineSwapPaidBySend([
                {
                    name: 'VerifyOnChain',
                    params: { destination: 'bc1pswapaddress' }
                },
                { name: 'SwapDetails', params: { swapData: SWAP } }
            ])
        ).toBeUndefined();
    });

    it('ignores sends without a VerifyOnChain step', () => {
        expect(
            submarineSwapPaidBySend([
                { name: 'SwapDetails', params: { swapData: SWAP } },
                { name: 'SendingOnChain' }
            ])
        ).toBeUndefined();
    });
});
