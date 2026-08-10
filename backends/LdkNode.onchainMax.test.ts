const mockListBalances = jest.fn();
const mockStatus = jest.fn();
const mockListUtxos = jest.fn();
const mockListPayments = jest.fn();
const mockSendAll = jest.fn();
const mockSendAllWithUtxos = jest.fn();
const mockOpenChannelFundMax = jest.fn();

jest.mock('../ldknode/LdkNodeInjection', () => ({
    __esModule: true,
    default: {
        node: {
            listBalances: (...args: any[]) => mockListBalances(...args),
            status: (...args: any[]) => mockStatus(...args)
        },
        onchain: {
            listUtxos: (...args: any[]) => mockListUtxos(...args),
            sendAllToOnchainAddress: (...args: any[]) => mockSendAll(...args),
            sendAllToOnchainAddressWithUtxos: (...args: any[]) =>
                mockSendAllWithUtxos(...args)
        },
        channel: {
            openChannelFundMax: (...args: any[]) =>
                mockOpenChannelFundMax(...args)
        },
        payments: {
            listPayments: (...args: any[]) => mockListPayments(...args)
        }
    }
}));

jest.mock('../stores/Stores');

jest.mock('../utils/LocaleUtils', () => ({ localeString: (s: string) => s }));

import LdkNode from './LdkNode';

const onchainPayment = (txid: string, confirmationHeight?: number) => ({
    id: txid,
    kind: { type: 'onchain', txid, confirmationHeight }
});
const utxo = (txid: string, value_sats: number, vout = 0) => ({
    txid,
    vout,
    value_sats,
    address: 'bcrt1q',
    is_spent: false
});

// two confirmed UTXOs, the wallet's own unconfirmed change and an unconfirmed
// deposit from someone else
const mockMixedWallet = () => {
    mockListUtxos.mockResolvedValue([
        utxo('confirmedA', 300_000, 1),
        utxo('change', 150_000, 1),
        utxo('confirmedB', 200_000),
        utxo('deposit', 50_000)
    ]);
    mockListPayments.mockResolvedValue([
        onchainPayment('confirmedA', 100),
        onchainPayment('confirmedB', 108),
        onchainPayment('change'),
        onchainPayment('deposit')
    ]);
    mockListBalances.mockResolvedValue({
        totalOnchainBalanceSats: 700_000,
        spendableOnchainBalanceSats: 650_000
    });
};

const mockUnconfirmedWallet = () => {
    mockListUtxos.mockResolvedValue([utxo('change', 500_000)]);
    mockListPayments.mockResolvedValue([onchainPayment('change')]);
};

const mockConfirmedWallet = () => {
    mockListUtxos.mockResolvedValue([
        utxo('confirmedA', 300_000, 1),
        utxo('confirmedB', 200_000)
    ]);
    mockListPayments.mockResolvedValue([
        onchainPayment('confirmedA', 100),
        onchainPayment('confirmedB', 108)
    ]);
};

const mockEmptyWallet = () => {
    mockListUtxos.mockResolvedValue([]);
    mockListPayments.mockResolvedValue([]);
};

const confirmedOutpoints = [
    { txid: 'confirmedA', vout: 1 },
    { txid: 'confirmedB', vout: 0 }
];

describe('LdkNode on-chain max amounts', () => {
    let node: any;

    beforeEach(() => {
        jest.clearAllMocks();
        mockStatus.mockResolvedValue({ currentBestBlock_height: 108 });
        mockSendAll.mockResolvedValue('txid');
        mockSendAllWithUtxos.mockResolvedValue('txid');
        mockOpenChannelFundMax.mockResolvedValue('userChannelId');
        node = new LdkNode();
        // settle the open as soon as it waits for the channel events
        node.subscribeToEvents = (onEvent: any) => {
            setTimeout(() =>
                onEvent({
                    type: 'channelPending',
                    userChannelId: 'userChannelId',
                    fundingTxo_txid: 'funding',
                    fundingTxo_vout: 1
                })
            );
            return jest.fn();
        };
    });

    describe('send all', () => {
        it('spends only the confirmed UTXOs', async () => {
            mockMixedWallet();

            expect(
                await node.sendCoins({ addr: 'bcrt1qdest', send_all: true })
            ).toEqual({ txid: 'txid' });

            expect(mockSendAll).not.toHaveBeenCalled();
            expect(mockSendAllWithUtxos).toHaveBeenCalledWith({
                address: 'bcrt1qdest',
                retainReserve: false,
                utxos: confirmedOutpoints,
                satPerVbyte: -1
            });
        });

        it('spends the confirmed balance the Send screen shows', async () => {
            mockMixedWallet();

            const { confirmed_balance } = await node.getBlockchainBalance();
            await node.sendCoins({ addr: 'bcrt1qdest', send_all: true });

            const wallet = await mockListUtxos();
            const spent = mockSendAllWithUtxos.mock.calls[0][0].utxos.reduce(
                (sum: number, { txid, vout }: any) =>
                    sum +
                    wallet.find((u: any) => u.txid === txid && u.vout === vout)
                        .value_sats,
                0
            );
            expect(spent.toString()).toEqual(confirmed_balance);
        });

        // ldk-node refuses a list with an output reserved for a pending open
        it('passes no list when every UTXO is confirmed', async () => {
            mockConfirmedWallet();

            await node.sendCoins({ addr: 'bcrt1qdest', send_all: true });

            expect(mockSendAll).toHaveBeenCalledWith('bcrt1qdest', false, -1);
            expect(mockSendAllWithUtxos).not.toHaveBeenCalled();
        });

        it('sends nothing when no UTXO is confirmed', async () => {
            mockUnconfirmedWallet();

            await expect(
                node.sendCoins({ addr: 'bcrt1qdest', send_all: true })
            ).rejects.toThrow('error.ldk.noConfirmedOnchainBalance');

            expect(mockSendAll).not.toHaveBeenCalled();
            expect(mockSendAllWithUtxos).not.toHaveBeenCalled();
        });

        it('sends nothing when the wallet is empty', async () => {
            mockEmptyWallet();

            await expect(
                node.sendCoins({ addr: 'bcrt1qdest', send_all: true })
            ).rejects.toThrow('error.ldk.noConfirmedOnchainBalance');

            expect(mockSendAll).not.toHaveBeenCalled();
            expect(mockSendAllWithUtxos).not.toHaveBeenCalled();
        });

        it('spends the selected UTXOs, also unconfirmed ones', async () => {
            mockMixedWallet();

            await node.sendCoins({
                addr: 'bcrt1qdest',
                send_all: true,
                utxos: ['change:1']
            });

            expect(mockSendAllWithUtxos).toHaveBeenCalledWith({
                address: 'bcrt1qdest',
                retainReserve: false,
                utxos: [{ txid: 'change', vout: 1 }],
                satPerVbyte: -1
            });
        });
    });

    describe('channel fund max', () => {
        const openRequest = {
            node_pubkey_string: 'pubkey',
            host: 'host:9735',
            fundMax: true,
            privateChannel: true
        };

        it('funds the channel from only the confirmed UTXOs', async () => {
            mockMixedWallet();

            expect(await node.openChannelSync(openRequest)).toEqual({
                user_channel_id: 'userChannelId',
                funding_txid_str: 'funding',
                output_index: 1
            });

            expect(mockOpenChannelFundMax).toHaveBeenCalledWith(
                expect.objectContaining({ utxos: confirmedOutpoints })
            );
        });

        it('passes no list when every UTXO is confirmed', async () => {
            mockConfirmedWallet();

            await node.openChannelSync(openRequest);

            expect(mockOpenChannelFundMax).toHaveBeenCalledWith(
                expect.objectContaining({ utxos: null })
            );
        });

        it('opens nothing when no UTXO is confirmed', async () => {
            mockUnconfirmedWallet();

            await expect(node.openChannelSync(openRequest)).rejects.toThrow(
                'error.ldk.noConfirmedOnchainBalance'
            );

            expect(mockOpenChannelFundMax).not.toHaveBeenCalled();
        });

        it('opens nothing when the wallet is empty', async () => {
            mockEmptyWallet();

            await expect(node.openChannelSync(openRequest)).rejects.toThrow(
                'error.ldk.noConfirmedOnchainBalance'
            );

            expect(mockOpenChannelFundMax).not.toHaveBeenCalled();
        });

        it('funds the channel from the selected UTXOs', async () => {
            mockMixedWallet();

            await node.openChannelSync({ ...openRequest, utxos: ['change:1'] });

            expect(mockOpenChannelFundMax).toHaveBeenCalledWith(
                expect.objectContaining({
                    utxos: [{ txid: 'change', vout: 1 }]
                })
            );
        });
    });
});
