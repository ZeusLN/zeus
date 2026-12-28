const mockListBalances = jest.fn();
const mockStatus = jest.fn();
const mockListUtxos = jest.fn();
const mockListPayments = jest.fn();

jest.mock('../ldknode/LdkNodeInjection', () => ({
    __esModule: true,
    default: {
        node: {
            listBalances: (...args: any[]) => mockListBalances(...args),
            status: (...args: any[]) => mockStatus(...args)
        },
        onchain: {
            listUtxos: (...args: any[]) => mockListUtxos(...args)
        },
        payments: {
            listPayments: (...args: any[]) => mockListPayments(...args)
        }
    }
}));

jest.mock('../stores/Stores');

jest.mock('../utils/LocaleUtils');

import LdkNode from './LdkNode';

describe('LdkNode.getBlockchainBalance', () => {
    const onchainPayment = (txid: string, confirmationHeight?: number) => ({
        id: txid,
        kind: { type: 'onchain', txid, confirmationHeight }
    });
    const utxo = (txid: string, value_sats: number) => ({
        txid,
        vout: 0,
        value_sats,
        address: 'bcrt1q',
        is_spent: false
    });
    const mockBalances = (balances: {
        totalOnchainBalanceSats: number;
        spendableOnchainBalanceSats: number;
        totalAnchorChannelsReserveSats: number;
    }) =>
        mockListBalances.mockResolvedValue({
            totalLightningBalanceSats: 0,
            lightningBalances: [],
            pendingBalancesFromChannelClosures: [],
            ...balances
        });

    beforeEach(() => {
        jest.clearAllMocks();
        mockStatus.mockResolvedValue({ currentBestBlock_height: 108 });
    });

    it('does not count an unconfirmed deposit to a change address as confirmed', async () => {
        // LDK treats an unconfirmed output on a change address as trusted,
        // so it is already part of the spendable balance
        mockBalances({
            totalOnchainBalanceSats: 9_899_857,
            spendableOnchainBalanceSats: 9_899_857,
            totalAnchorChannelsReserveSats: 0
        });
        mockListUtxos.mockResolvedValue([
            utxo('change', 8_999_857),
            utxo('deposit', 900_000)
        ]);
        mockListPayments.mockResolvedValue([
            onchainPayment('change', 102),
            onchainPayment('deposit')
        ]);

        expect(await new LdkNode().getBlockchainBalance()).toEqual({
            total_balance: '9899857',
            confirmed_balance: '8999857',
            unconfirmed_balance: '900000',
            reserved_balance_anchor_chan: '0',
            spendable_balance: '9899857'
        });
    });

    it('counts the anchor channel reserve as confirmed', async () => {
        mockBalances({
            totalOnchainBalanceSats: 100_000,
            spendableOnchainBalanceSats: 75_000,
            totalAnchorChannelsReserveSats: 25_000
        });
        mockListUtxos.mockResolvedValue([utxo('deposit', 100_000)]);
        mockListPayments.mockResolvedValue([onchainPayment('deposit', 100)]);

        expect(await new LdkNode().getBlockchainBalance()).toEqual({
            total_balance: '100000',
            confirmed_balance: '100000',
            unconfirmed_balance: '0',
            reserved_balance_anchor_chan: '25000',
            spendable_balance: '75000'
        });
    });

    it('recovers the confirmed balance when spendable is 0', async () => {
        mockBalances({
            totalOnchainBalanceSats: 20_000,
            spendableOnchainBalanceSats: 0,
            totalAnchorChannelsReserveSats: 25_000
        });
        mockListUtxos.mockResolvedValue([
            utxo('change', 15_000),
            utxo('deposit', 5_000)
        ]);
        mockListPayments.mockResolvedValue([
            onchainPayment('change', 100),
            onchainPayment('deposit')
        ]);

        expect(await new LdkNode().getBlockchainBalance()).toEqual({
            total_balance: '20000',
            confirmed_balance: '15000',
            unconfirmed_balance: '5000',
            reserved_balance_anchor_chan: '25000',
            spendable_balance: '0'
        });
    });

    it('never reports more confirmed than the total', async () => {
        mockBalances({
            totalOnchainBalanceSats: 10_000,
            spendableOnchainBalanceSats: 10_000,
            totalAnchorChannelsReserveSats: 0
        });
        mockListUtxos.mockResolvedValue([utxo('a', 12_000)]);
        mockListPayments.mockResolvedValue([onchainPayment('a', 100)]);

        const balance = await new LdkNode().getBlockchainBalance();
        expect(balance.confirmed_balance).toEqual('10000');
        expect(balance.unconfirmed_balance).toEqual('0');
    });

    it('skips the UTXO lookup for an empty wallet', async () => {
        mockBalances({
            totalOnchainBalanceSats: 0,
            spendableOnchainBalanceSats: 0,
            totalAnchorChannelsReserveSats: 0
        });

        expect(await new LdkNode().getBlockchainBalance()).toEqual({
            total_balance: '0',
            confirmed_balance: '0',
            unconfirmed_balance: '0',
            reserved_balance_anchor_chan: '0',
            spendable_balance: '0'
        });
        expect(mockListUtxos).not.toHaveBeenCalled();
    });

    it('ignores a failed payment record when resolving UTXO confirmations', async () => {
        mockBalances({
            totalOnchainBalanceSats: 50_000,
            spendableOnchainBalanceSats: 50_000,
            totalAnchorChannelsReserveSats: 0
        });
        mockListUtxos.mockResolvedValue([utxo('reorged', 50_000)]);
        mockListPayments.mockResolvedValue([
            {
                id: 'reorged',
                status: 'failed',
                kind: {
                    type: 'onchain',
                    txid: 'reorged',
                    status: 'unconfirmed',
                    confirmationHeight: 105
                }
            }
        ]);

        expect(await new LdkNode().getBlockchainBalance()).toEqual({
            total_balance: '50000',
            confirmed_balance: '0',
            unconfirmed_balance: '50000',
            reserved_balance_anchor_chan: '0',
            spendable_balance: '50000'
        });
    });
});

describe('LdkNode.getTransactions', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockStatus.mockResolvedValue({ currentBestBlock_height: 150 });
    });

    it('excludes failed on-chain payments such as replaced RBF transactions', async () => {
        mockListPayments.mockResolvedValue([
            {
                id: 'old-replaced-tx',
                direction: 'inbound',
                status: 'failed',
                amountMsat: 500_000_000,
                latestUpdateTimestamp: 1700000000,
                kind: {
                    type: 'onchain',
                    txid: 'old-replaced-tx',
                    status: 'unconfirmed'
                }
            },
            {
                id: 'new-confirmed-tx',
                direction: 'inbound',
                status: 'succeeded',
                amountMsat: 499_000_000,
                latestUpdateTimestamp: 1700000600,
                kind: {
                    type: 'onchain',
                    txid: 'new-confirmed-tx',
                    status: 'confirmed',
                    confirmationHeight: 113,
                    confirmationTimestamp: 1700000600
                }
            },
            {
                id: 'still-pending-tx',
                direction: 'outbound',
                status: 'pending',
                amountMsat: 100_000_000,
                latestUpdateTimestamp: 1700001000,
                kind: {
                    type: 'onchain',
                    txid: 'still-pending-tx',
                    status: 'unconfirmed'
                }
            },
            {
                id: 'ln-payment',
                direction: 'outbound',
                status: 'succeeded',
                amountMsat: 50_000_000,
                latestUpdateTimestamp: 1700001200,
                kind: {
                    type: 'bolt11',
                    hash: 'abcd'
                }
            }
        ]);

        const { transactions } = await new LdkNode().getTransactions();

        expect(transactions).toEqual([
            {
                tx_hash: 'new-confirmed-tx',
                amount: '499000',
                num_confirmations: 38,
                block_height: 113,
                time_stamp: '1700000600',
                dest_addresses: [],
                total_fees: '0',
                status: 'confirmed'
            },
            {
                tx_hash: 'still-pending-tx',
                amount: '-100000',
                num_confirmations: 0,
                block_height: 0,
                time_stamp: '1700001000',
                dest_addresses: [],
                total_fees: '0',
                status: 'pending'
            }
        ]);
    });

    it('keeps a confirmed on-chain payment whose status is still pending before threshold confirmations', async () => {
        mockListPayments.mockResolvedValue([
            {
                id: 'recent-confirmed-tx',
                direction: 'inbound',
                status: 'pending',
                amountMsat: 250_000_000,
                latestUpdateTimestamp: 1700002000,
                kind: {
                    type: 'onchain',
                    txid: 'recent-confirmed-tx',
                    status: 'confirmed',
                    confirmationHeight: 149,
                    confirmationTimestamp: 1700002000
                }
            }
        ]);

        const { transactions } = await new LdkNode().getTransactions();

        expect(transactions).toEqual([
            {
                tx_hash: 'recent-confirmed-tx',
                amount: '250000',
                num_confirmations: 2,
                block_height: 149,
                time_stamp: '1700002000',
                dest_addresses: [],
                total_fees: '0',
                status: 'confirmed'
            }
        ]);
    });
});
