const mockPostRequest = jest.fn();
const mockGetNode = jest.fn();

// the handler constructs its CLNRest instance at import time, so postRequest
// has to resolve the mock lazily
jest.mock('./CLNRest', () => ({
    __esModule: true,
    default: class {
        postRequest(...args: Array<any>) {
            return mockPostRequest(...args);
        }
        getNode(...args: Array<any>) {
            return mockGetNode(...args);
        }
    }
}));
// only used by getChainTransactions, but importing it pulls in the whole
// store graph
jest.mock('../utils/AddressUtils', () => ({ __esModule: true, default: {} }));

import {
    getBalance,
    getOffchainBalance,
    getUTXOs,
    knownWalletTxids,
    listClosedChannels,
    listPeerChannels,
    listPeers
} from './CoreLightningRequestHandler';

const listfunds = (outputs: Array<any>) => ({ outputs, channels: [] });

const respond = (funds: any, info?: any, txs?: any) =>
    mockPostRequest.mockImplementation((route: string) => {
        if (route === '/v1/listfunds') return Promise.resolve(funds);
        if (route === '/v1/getinfo')
            return info
                ? Promise.resolve(info)
                : Promise.reject(new Error('getinfo failed'));
        if (route === '/v1/listtransactions')
            return txs
                ? Promise.resolve(txs)
                : Promise.reject(new Error('listtransactions failed'));
        return Promise.reject(new Error(`unexpected route ${route}`));
    });

describe('CoreLightningRequestHandler.getBalance', () => {
    const output = (amountMsat: number, status: string, reserved: boolean) => ({
        amount_msat: amountMsat,
        status,
        reserved
    });

    it('leaves out outputs spent by an unconfirmed transaction', () => {
        // listfunds right after a fund max channel open on regtest (#4840)
        const result = getBalance(
            listfunds([
                // spent earlier by the unconfirmed 8714ec
                output(25_000_000, 'confirmed', true),
                // both spent by the funding transaction
                output(100_000_000, 'confirmed', true),
                output(24_888_000, 'unconfirmed', true),
                // change of the funding transaction
                output(25_000_000, 'unconfirmed', false)
            ])
        );

        expect(result).toEqual({
            total_balance: 25_000,
            confirmed_balance: 0,
            unconfirmed_balance: 25_000
        });
    });

    it('does not count a channel funding input next to its change', () => {
        // 500,000 sat channel opened from a single 1,000,000 sat output,
        // before the funding transaction confirms. The channel itself is
        // reported by getOffchainBalance as pending_open_balance
        const result = getBalance(
            listfunds([
                output(1_000_000_000, 'confirmed', true),
                output(499_845_000, 'unconfirmed', false)
            ])
        );

        expect(result).toEqual({
            total_balance: 499_845,
            confirmed_balance: 0,
            unconfirmed_balance: 499_845
        });
    });

    it('counts outputs that are not reserved', () => {
        const result = getBalance(
            listfunds([
                output(100_000_000, 'confirmed', false),
                output(50_000_000, 'unconfirmed', false),
                // older nodes may leave out the reserved key
                { amount_msat: 20_000_000, status: 'confirmed' }
            ])
        );

        expect(result).toEqual({
            total_balance: 170_000,
            confirmed_balance: 120_000,
            unconfirmed_balance: 50_000
        });
    });

    it('leaves out coins a buggy CLN migration resurrected', () => {
        // a CLN v26.12 migration brings ancient spent coins back as
        // unconfirmed with no blockheight (#6259); listtransactions never
        // mentions them, so they must not count toward the balance
        const result = getBalance(
            listfunds([
                { txid: 'live', amount_msat: 100_000_000, status: 'confirmed' },
                {
                    txid: 'pending',
                    amount_msat: 50_000_000,
                    status: 'unconfirmed'
                },
                {
                    txid: 'zombie',
                    amount_msat: 999_000_000,
                    status: 'unconfirmed'
                }
            ]),
            knownWalletTxids({
                transactions: [{ hash: 'live' }, { hash: 'pending' }]
            })
        );

        expect(result).toEqual({
            total_balance: 150_000,
            confirmed_balance: 100_000,
            unconfirmed_balance: 50_000
        });
    });

    it('keeps every output when no txid list is supplied', () => {
        // listtransactions may be unavailable; fall back rather than hide funds
        const result = getBalance(
            listfunds([
                {
                    txid: 'pending',
                    amount_msat: 50_000_000,
                    status: 'unconfirmed'
                }
            ])
        );

        expect(result.unconfirmed_balance).toBe(50_000);
    });
});

describe('CoreLightningRequestHandler.getOffchainBalance', () => {
    const channel = (state: string, ourMsat: number, connected = true) => ({
        state,
        connected,
        our_amount_msat: ourMsat,
        amount_msat: 1_000_000_000
    });

    it('reports channels awaiting lockin under pending_open_balance', () => {
        const result: any = getOffchainBalance({
            channels: [
                channel('CHANNELD_NORMAL', 400_000_000),
                channel('CHANNELD_AWAITING_LOCKIN', 250_000_000),
                channel('DUALOPEND_AWAITING_LOCKIN', 100_000_000)
            ]
        });

        // BalanceStore reads pending_open_balance, the key the other
        // backends return
        expect(result.pending_open_balance).toBe(350_000);
        expect(result.pending_balance).toBeUndefined();
        expect(result.balance).toBe(400_000);
    });

    it('keeps the balance of a channel being spliced', () => {
        const result: any = getOffchainBalance({
            channels: [
                channel('CHANNELD_AWAITING_SPLICE', 400_000_000),
                channel('CHANNELD_AWAITING_SPLICE', 50_000_000, false)
            ]
        });

        expect(result.balance).toBe(400_000);
        expect(result.remote_balance).toBe(600_000);
        expect(result.inactive_balance).toBe(50_000);
    });

    it('reports 0 pending when no channel is awaiting lockin', () => {
        const result: any = getOffchainBalance({
            channels: [
                channel('CHANNELD_NORMAL', 400_000_000),
                channel('CHANNELD_NORMAL', 50_000_000, false)
            ]
        });

        expect(result.pending_open_balance).toBe(0);
        expect(result.inactive_balance).toBe(50_000);
    });
});

describe('CoreLightningRequestHandler.getUTXOs', () => {
    beforeEach(() => mockPostRequest.mockReset());

    it('derives a confirmation count from the blockheight and the tip', async () => {
        // listfunds outputs carry no confirmations field; before this was
        // normalized every CLN UTXO reported 0 confirmations
        respond(listfunds([{ txid: 'a', blockheight: 108 }]), {
            blockheight: 200
        });

        const { outputs } = await getUTXOs();

        expect(outputs[0].confirmations).toBe(93);
    });

    it('counts the tip block as one confirmation', async () => {
        respond(listfunds([{ txid: 'a', blockheight: 200 }]), {
            blockheight: 200
        });

        const { outputs } = await getUTXOs();

        expect(outputs[0].confirmations).toBe(1);
    });

    it('reports 0 for an output with no blockheight', async () => {
        respond(listfunds([{ txid: 'a', status: 'unconfirmed' }]), {
            blockheight: 200
        });

        const { outputs } = await getUTXOs();

        expect(outputs[0].confirmations).toBe(0);
    });

    it('omits the count when the tip is unknown', async () => {
        respond(listfunds([{ txid: 'a', blockheight: 108 }]));

        const { outputs } = await getUTXOs();

        expect(outputs[0]).not.toHaveProperty('confirmations');
    });

    it('preserves the rest of the listfunds response', async () => {
        respond(
            listfunds([
                {
                    txid: 'a',
                    output: 1,
                    amount_msat: 984857000,
                    blockheight: 108
                }
            ]),
            { blockheight: 200 }
        );

        const { outputs, channels } = await getUTXOs();

        expect(outputs[0]).toMatchObject({
            txid: 'a',
            output: 1,
            amount_msat: 984857000,
            blockheight: 108
        });
        expect(channels).toEqual([]);
    });

    it('leaves out outputs that are reserved', async () => {
        respond(
            listfunds([
                // spent by an unconfirmed transaction
                { txid: 'a', blockheight: 108, reserved: true },
                { txid: 'b', blockheight: 108, reserved: false },
                // older nodes may leave out the reserved key
                { txid: 'c', blockheight: 108 }
            ]),
            { blockheight: 200 }
        );

        const { outputs } = await getUTXOs();

        expect(outputs.map((output: any) => output.txid)).toEqual(['b', 'c']);
    });

    it('leaves out reserved outputs when the tip is unknown', async () => {
        // getinfo fails, so the tip is unknown
        respond(
            listfunds([
                { txid: 'a', blockheight: 108, reserved: true },
                { txid: 'b', blockheight: 108, reserved: false }
            ])
        );

        const { outputs } = await getUTXOs();

        expect(outputs.map((output: any) => output.txid)).toEqual(['b']);
    });

    it('rejects when listfunds fails', async () => {
        mockPostRequest.mockImplementation((route: string) =>
            route === '/v1/listfunds'
                ? Promise.reject(new Error('listfunds failed'))
                : Promise.resolve({ blockheight: 200 })
        );

        await expect(getUTXOs()).rejects.toThrow('listfunds failed');
    });

    it('leaves out coins a buggy CLN migration resurrected', async () => {
        // unconfirmed with no blockheight and no listtransactions row: an
        // ancient spent coin CLN v26.12 brought back (#6259). Coin control
        // must not offer it; spending it builds an invalid transaction
        respond(
            listfunds([
                { txid: 'live', blockheight: 108 },
                { txid: 'pending', status: 'unconfirmed' },
                { txid: 'zombie', status: 'unconfirmed' }
            ]),
            { blockheight: 200 },
            { transactions: [{ hash: 'live' }, { hash: 'pending' }] }
        );

        const { outputs } = await getUTXOs();

        expect(outputs.map((output: any) => output.txid)).toEqual([
            'live',
            'pending'
        ]);
    });

    it('keeps every output when listtransactions is unavailable', async () => {
        // no txs passed, so listtransactions rejects; fall back to keeping the
        // output rather than risk hiding real funds
        respond(listfunds([{ txid: 'a', status: 'unconfirmed' }]), {
            blockheight: 200
        });

        const { outputs } = await getUTXOs();

        expect(outputs.map((output: any) => output.txid)).toEqual(['a']);
    });

    it('reads listtransactions only after listfunds resolves', async () => {
        // a deposit that arrives between the two snapshots would be missing
        // from listtransactions and wrongly dropped, so the request must not
        // be issued until listfunds has returned (#6259)
        let resolveFunds: (value: any) => void = () => {};
        const fundsPromise = new Promise((resolve) => {
            resolveFunds = resolve;
        });
        const calls: string[] = [];
        mockPostRequest.mockImplementation((route: string) => {
            calls.push(route);
            if (route === '/v1/listfunds') return fundsPromise;
            if (route === '/v1/getinfo')
                return Promise.resolve({ blockheight: 200 });
            if (route === '/v1/listtransactions')
                return Promise.resolve({ transactions: [] });
            return Promise.reject(new Error(`unexpected route ${route}`));
        });

        const pending = getUTXOs();
        await Promise.resolve();
        expect(calls).not.toContain('/v1/listtransactions');

        resolveFunds(listfunds([{ txid: 'a', status: 'unconfirmed' }]));
        await pending;
        expect(calls).toContain('/v1/listtransactions');
    });
});

describe('CoreLightningRequestHandler.listPeerChannels', () => {
    const channel = (overrides: any = {}): any => ({
        state: 'CHANNELD_NORMAL',
        peer_connected: true,
        peer_id: 'peer-1',
        ...overrides
    });

    beforeEach(() => {
        mockGetNode.mockReset();
        mockGetNode.mockResolvedValue({ nodes: [] });
    });

    it('reports 0 sats for a channel that carries no amounts yet', async () => {
        // CLN sends the msat fields only once the channel is funded, and
        // OPENINGD is not one of the states this mapper filters out, so the
        // arithmetic used to produce "NaN" for every amount on the row
        const { channels } = await listPeerChannels({
            channels: [channel({ state: 'OPENINGD' })]
        });

        expect(channels[0]).toMatchObject({
            capacity: '0',
            local_balance: '0',
            remote_balance: '0',
            total_satoshis_sent: '0',
            total_satoshis_received: '0',
            num_updates: '0',
            local_chan_reserve_sat: '0',
            remote_chan_reserve_sat: '0'
        });
    });

    it('converts msat amounts to sats', async () => {
        const { channels } = await listPeerChannels({
            channels: [
                channel({
                    total_msat: 1000000,
                    to_us_msat: 400000,
                    out_fulfilled_msat: 20000,
                    in_fulfilled_msat: 5000
                })
            ]
        });

        expect(channels[0]).toMatchObject({
            capacity: '1000',
            local_balance: '400',
            remote_balance: '600',
            total_satoshis_sent: '20',
            total_satoshis_received: '5'
        });
    });

    it('reports our to_self_delay as the CSV delay', async () => {
        const { channels } = await listPeerChannels({
            channels: [
                channel({ our_to_self_delay: 144, their_to_self_delay: 2016 })
            ]
        });

        expect(channels[0].csv_delay).toBe(144);
    });

    it('drops channels that are closed or not yet locked in', async () => {
        const { channels } = await listPeerChannels({
            channels: [
                channel({ state: 'ONCHAIN' }),
                channel({ state: 'CHANNELD_AWAITING_LOCKIN' }),
                channel({ state: 'CHANNELD_NORMAL' })
            ]
        });

        expect(channels).toHaveLength(1);
        expect(channels[0].active).toBe(true);
    });

    describe('a splice in progress', () => {
        const splicing = (inflight: any[], overrides: any = {}) =>
            channel({
                state: 'CHANNELD_AWAITING_SPLICE',
                funding_txid: 'old-funding',
                total_msat: 300_000_000,
                inflight,
                ...overrides
            });
        const inflight = (
            splice_amount: number,
            total_funding_msat: number
        ) => ({
            funding_txid: 'splice-txid',
            funding_outnum: 1,
            total_funding_msat,
            splice_amount
        });

        it('reports our splice-in with the capacity it locks at', async () => {
            const { channels } = await listPeerChannels({
                channels: [splicing([inflight(50000, 350_000_000)])]
            });

            expect(channels[0].channel_point).toBe('old-funding');
            expect(channels[0].capacity).toBe('300000');
            expect(channels[0].pending_splice).toEqual({
                txid: 'splice-txid',
                vout: 1,
                initiator: 'local',
                direction: 'in',
                amountSats: 50000,
                capacitySats: 350000
            });
        });

        it('reports our splice-out', async () => {
            const { channels } = await listPeerChannels({
                channels: [splicing([inflight(-30188, 269_812_000)])]
            });

            expect(channels[0].pending_splice).toMatchObject({
                initiator: 'local',
                direction: 'out',
                amountSats: 30188
            });
        });

        it("reports the peer's splice, which adds nothing of ours", async () => {
            const { channels } = await listPeerChannels({
                channels: [splicing([inflight(0, 340_002_000)])]
            });

            expect(channels[0].pending_splice).toEqual({
                txid: 'splice-txid',
                vout: 1,
                initiator: 'remote',
                direction: 'in',
                amountSats: undefined,
                capacitySats: 340002
            });
        });

        it('takes the newest candidate after a fee bump', async () => {
            const { channels } = await listPeerChannels({
                channels: [
                    splicing([
                        inflight(50000, 350_000_000),
                        {
                            ...inflight(50000, 350_000_000),
                            funding_txid: 'bumped'
                        }
                    ])
                ]
            });

            expect(channels[0].pending_splice.txid).toBe('bumped');
        });

        it('reports none without a candidate funding transaction', async () => {
            const { channels } = await listPeerChannels({
                channels: [splicing([]), channel()]
            });

            expect(channels[0].pending_splice).toBeUndefined();
            expect(channels[1].pending_splice).toBeUndefined();
        });

        it('takes the candidates of a dual-funded open for no splice', async () => {
            const { channels } = await listPeerChannels({
                channels: [
                    splicing([inflight(0, 350_000_000)], {
                        state: 'DUALOPEND_AWAITING_LOCKIN'
                    })
                ]
            });

            expect(channels[0].pending_splice).toBeUndefined();
        });
    });

    it('attaches the peer alias when the node is known', async () => {
        mockGetNode.mockResolvedValue({ nodes: [{ alias: 'ACINQ' }] });

        const { channels } = await listPeerChannels({
            channels: [channel()]
        });

        expect(channels[0].alias).toBe('ACINQ');
    });
});

describe('CoreLightningRequestHandler.listClosedChannels', () => {
    const closed = (overrides: any = {}): any => ({
        channel_id: 'chan-1',
        opener: 'local',
        private: false,
        funding_txid: 'txid-1',
        total_msat: 1000000,
        final_to_us_msat: 400000,
        min_to_us_msat: 300000,
        max_to_us_msat: 900000,
        total_htlcs_sent: 7,
        close_cause: 'user',
        ...overrides
    });

    it('reports 0 sats when no commitment fee was recorded', () => {
        // last_commitment_fee_msat is the fee on last_commitment_txid, and
        // neither is present for a channel that never had a commitment tx
        const { channels } = listClosedChannels({
            closedchannels: [closed()]
        });

        expect(channels[0].last_commitment_fee_satoshis).toBe('0');
    });

    it('maps a fully populated closed channel', () => {
        const { channels } = listClosedChannels({
            closedchannels: [
                closed({
                    peer_id: 'peer-1',
                    short_channel_id: '122x1x1',
                    last_commitment_txid: 'commit-1',
                    last_commitment_fee_msat: 2895000,
                    closer: 'remote',
                    channel_type: {
                        bits: [12],
                        names: ['static_remotekey/even']
                    }
                })
            ]
        });

        expect(channels[0]).toMatchObject({
            remote_pubkey: 'peer-1',
            short_channel_id: '122x1x1',
            capacity: '1000',
            closing_txid: 'commit-1',
            last_commitment_fee_satoshis: '2895',
            opener: 'local',
            closer: 'remote',
            close_cause: 'user',
            channel_type: ['static_remotekey/even'],
            total_htlcs_sent: '7',
            to_us_msat: '400000'
        });
    });

    it('reports no channel type when the node did not send one', () => {
        // channel_type only became a required field in CLN v26.06
        const { channels } = listClosedChannels({
            closedchannels: [closed()]
        });

        expect(channels[0].channel_type).toEqual([]);
    });
});

describe('CoreLightningRequestHandler.listPeers', () => {
    beforeEach(() => {
        mockGetNode.mockReset();
        mockGetNode.mockResolvedValue({ nodes: [] });
    });

    it('maps a disconnected peer that carries no address or features', () => {
        // the schema requires netaddr and features only while connected
        return listPeers({
            peers: [{ id: 'peer-1', connected: false, num_channels: 0 }]
        }).then(({ peersWithAliases }) => {
            expect(peersWithAliases[0]).toMatchObject({
                id: 'peer-1',
                connected: false,
                num_channels: 0,
                alias: ''
            });
        });
    });

    it('attaches the peer alias when the node is known', async () => {
        mockGetNode.mockResolvedValue({ nodes: [{ alias: 'ACINQ' }] });

        const { peersWithAliases } = await listPeers({
            peers: [
                {
                    id: 'peer-1',
                    connected: true,
                    num_channels: 2,
                    netaddr: ['1.2.3.4:9735'],
                    features: '08a0000a0a69a2'
                }
            ]
        });

        expect(peersWithAliases[0]).toMatchObject({
            alias: 'ACINQ',
            netaddr: ['1.2.3.4:9735'],
            features: '08a0000a0a69a2'
        });
    });
});
