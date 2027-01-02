jest.mock('./utils', () => ({
    sendCommand: jest.fn()
}));
jest.mock('react-native', () => ({
    NativeModules: { LndMobile: { sendCommand: jest.fn() } }
}));

import { NativeModules } from 'react-native';
import { sendCommand } from './utils';
import { walletrpc } from '../proto/lightning';
import {
    bumpFee,
    bumpForceCloseFee,
    estimateFeeRate,
    fundPsbt,
    publishTransaction,
    releaseOutput
} from './wallet';

describe('wallet', () => {
    const sentOptions = () =>
        (sendCommand as jest.Mock).mock.lastCall[0].options;

    beforeEach(() => (sendCommand as jest.Mock).mockClear());

    // the BumpFee view passes the fee rate and budget as typed
    it.each([
        ['2', '50000', '2', '50000'],
        ['1.00000001', '1000000.5', '1', '1000000']
    ])(
        'sends a fee rate of %p and a budget of %p as %p and %p',
        async (feeRate, budget, expectedFeeRate, expectedBudget) => {
            await bumpFee({
                outpoint: {} as any,
                sat_per_vbyte: feeRate as any,
                budget: budget as any
            });
            expect(sentOptions().sat_per_vbyte.toString()).toBe(
                expectedFeeRate
            );
            expect(sentOptions().budget.toString()).toBe(expectedBudget);

            await bumpForceCloseFee({
                chan_point: {} as any,
                starting_feerate: feeRate as any,
                budget: budget as any
            });
            expect(sentOptions().starting_feerate.toString()).toBe(
                expectedFeeRate
            );
            expect(sentOptions().budget.toString()).toBe(expectedBudget);
        }
    );

    // Number() makes these NaN or below 1, which Long.fromNumber sent as
    // 0, so LND chose its own value instead of the one typed
    describe.each(['0.5', 'abc', '1,5', '-2', 'Infinity'])(
        'given %p',
        (value) => {
            it('refuses it as a fee rate', async () => {
                await expect(
                    bumpFee({
                        outpoint: {} as any,
                        sat_per_vbyte: value as any
                    })
                ).rejects.toThrow('Fee rate must be at least 1 sat/vB');
                await expect(
                    bumpForceCloseFee({
                        chan_point: {} as any,
                        starting_feerate: value as any
                    })
                ).rejects.toThrow('Fee rate must be at least 1 sat/vB');
                expect(sendCommand).not.toHaveBeenCalled();
            });

            it('refuses it as a budget', async () => {
                await expect(
                    bumpFee({
                        outpoint: {} as any,
                        sat_per_vbyte: '2' as any,
                        budget: value as any
                    })
                ).rejects.toThrow('Budget must be at least 1 sat');
                await expect(
                    bumpForceCloseFee({
                        chan_point: {} as any,
                        starting_feerate: '2' as any,
                        budget: value as any
                    })
                ).rejects.toThrow('Budget must be at least 1 sat');
                expect(sendCommand).not.toHaveBeenCalled();
            });
        }
    );

    it('leaves the fee rate and budget to LND when not given', async () => {
        await bumpFee({ outpoint: {} as any, target_conf: 6 });
        expect(sentOptions().sat_per_vbyte).toBeUndefined();
        expect(sentOptions().budget).toBeUndefined();

        await bumpForceCloseFee({ chan_point: {} as any, immediate: true });
        expect(sentOptions().starting_feerate).toBeUndefined();
        expect(sentOptions().budget).toBeUndefined();
    });

    it('queries WalletKitEstimateFee with the confirmation target', async () => {
        await estimateFeeRate(6);

        const { method, request, response, options } = (
            sendCommand as jest.Mock
        ).mock.lastCall[0];
        expect(method).toBe('WalletKitEstimateFee');
        expect(request).toBe(walletrpc.EstimateFeeRequest);
        expect(response).toBe(walletrpc.EstimateFeeResponse);
        expect(options).toEqual({ conf_target: 6 });
    });

    it('releases a leased output with WalletKitReleaseOutput', async () => {
        const id = new Uint8Array([1, 2, 3]);
        const outpoint = { txid_str: 'aa', output_index: 1 };

        await releaseOutput({ id, outpoint });

        const { method, options } = (sendCommand as jest.Mock).mock.lastCall[0];
        expect(method).toBe('WalletKitReleaseOutput');
        expect(options).toEqual({ id, outpoint });
    });

    it('encodes a lease from a decoded FundPsbt response unchanged', async () => {
        const id = new Uint8Array(32).fill(7);
        const txidBytes = new Uint8Array(32).map((_, i) => i);
        // the response as sendCommand decodes it for EmbeddedLND.fundPsbt
        const funded = walletrpc.FundPsbtResponse.decode(
            walletrpc.FundPsbtResponse.encode(
                walletrpc.FundPsbtResponse.create({
                    funded_psbt: new Uint8Array([1]),
                    locked_utxos: [
                        {
                            id,
                            outpoint: {
                                txid_bytes: txidBytes,
                                output_index: 3
                            }
                        }
                    ]
                })
            ).finish()
        );
        const lease = funded.locked_utxos[0];

        await releaseOutput({ id: lease.id, outpoint: lease.outpoint });

        const { options } = (sendCommand as jest.Mock).mock.lastCall[0];
        const sent = walletrpc.ReleaseOutputRequest.decode(
            walletrpc.ReleaseOutputRequest.encode(
                walletrpc.ReleaseOutputRequest.create(options)
            ).finish()
        );
        expect(Array.from(sent.id)).toEqual(Array.from(id));
        expect(Array.from(sent.outpoint!.txid_bytes!)).toEqual(
            Array.from(txidBytes)
        );
        expect(sent.outpoint!.output_index).toBe(3);
    });

    describe('fundPsbt', () => {
        // sendCoinsLNDCoinControl passes Number(fee rate)
        it.each([
            [2, '2'],
            [1.5, '1'],
            ['1.00000001', '1']
        ])('sends a fee rate of %p as %p', async (feeRate, expected) => {
            await fundPsbt({ sat_per_vbyte: feeRate as any });
            expect(sentOptions().sat_per_vbyte.toString()).toBe(expected);
        });

        // Long.fromValue sent 0.5 as 0, so LND chose its own fee
        it.each([0.5, -2, Infinity])(
            'refuses a fee rate of %p',
            async (feeRate) => {
                await expect(
                    fundPsbt({ sat_per_vbyte: feeRate as any })
                ).rejects.toThrow('Fee rate must be at least 1 sat/vB');
                expect(sendCommand).not.toHaveBeenCalled();
            }
        );

        it.each([undefined, NaN])(
            'leaves a fee rate of %p to LND',
            async (feeRate) => {
                await fundPsbt({ sat_per_vbyte: feeRate as any });
                expect(sentOptions().sat_per_vbyte).toBeUndefined();
            }
        );
    });

    // EmbeddedLND passes tx_hex as base64, so these go through the real
    // sendCommand to the native module. lnd answers a published transaction
    // with an empty response and a failed one with an error, which rejects
    describe('publishTransaction', () => {
        const LndMobile = NativeModules.LndMobile as unknown as {
            sendCommand: jest.Mock;
        };
        // 02000000000101ff, as EmbeddedLND converts it
        const TX_BASE64 = 'AgAAAAABAf8=';

        const sentTransaction = () =>
            walletrpc.Transaction.decode(
                Buffer.from(LndMobile.sendCommand.mock.lastCall[1], 'base64')
            );
        const respondWith = (properties: walletrpc.IPublishResponse) =>
            LndMobile.sendCommand.mockResolvedValueOnce({
                data: Buffer.from(
                    walletrpc.PublishResponse.encode(
                        walletrpc.PublishResponse.create(properties)
                    ).finish()
                ).toString('base64')
            });

        beforeEach(() => {
            LndMobile.sendCommand.mockReset();
            (sendCommand as jest.Mock).mockImplementation(
                jest.requireActual('./utils').sendCommand
            );
        });

        afterEach(() => (sendCommand as jest.Mock).mockReset());

        it('sends the raw transaction to WalletKitPublishTransaction', async () => {
            respondWith({});

            await publishTransaction({ tx_hex: TX_BASE64 as any });

            expect(LndMobile.sendCommand).toHaveBeenCalledTimes(1);
            expect(LndMobile.sendCommand.mock.lastCall[0]).toBe(
                'WalletKitPublishTransaction'
            );
            expect(Buffer.from(sentTransaction().tx_hex).toString('hex')).toBe(
                '02000000000101ff'
            );
        });

        it('decodes publish_error from the response', async () => {
            respondWith({ publish_error: 'insufficient fee' });

            const response = await publishTransaction({
                tx_hex: TX_BASE64 as any
            });

            expect(response.publish_error).toBe('insufficient fee');
        });

        // the native module sends empty bytes as '' on Android and as null
        // on iOS
        it.each([
            ['Android', ''],
            ['iOS', null]
        ])(
            'returns an empty publish_error for an empty %s response',
            async (_, data) => {
                LndMobile.sendCommand.mockResolvedValueOnce({ data });

                const response = await publishTransaction({
                    tx_hex: TX_BASE64 as any
                });

                expect(response.publish_error).toBe('');
            }
        );

        it('rejects when the native call fails', async () => {
            LndMobile.sendCommand.mockRejectedValueOnce(
                new Error('lnd is not running')
            );

            await expect(
                publishTransaction({ tx_hex: TX_BASE64 as any })
            ).rejects.toThrow('lnd is not running');
        });
    });
});
