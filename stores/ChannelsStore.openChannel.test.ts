jest.mock('react-native-randombytes', () => ({
    randomBytes: (n: number) => jest.requireActual('crypto').randomBytes(n)
}));
jest.mock('../utils/BackendUtils', () => ({
    isLNDBased: jest.fn(() => true),
    supportsChannelMemo: jest.fn(() => true),
    openChannelSync: jest.fn(),
    openChannelStream: jest.fn(),
    fundPsbt: jest.fn(),
    signPsbt: jest.fn(),
    fundingStateStep: jest.fn(),
    releaseOutput: jest.fn(),
    abandonChannel: jest.fn(),
    connectPeer: jest.fn(),
    getPendingChannels: jest.fn(),
    getChannels: jest.fn(),
    supportsClosedChannels: () => false,
    supportsPendingChannels: () => false,
    supportsAnnouncedChannels: jest.fn(() => true)
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/ChannelOpenUtils', () => ({
    ...jest.requireActual('../utils/ChannelOpenUtils'),
    getFundingOutpoints: jest.fn(() => []),
    // the stub PSBTs here do not parse; the tests that check inputs
    // use the real check
    signingKeepsTxid: jest.fn(() => true)
}));
jest.mock('../utils/ErrorUtils', () => ({
    errorToUserFriendly: (e: any) => e?.message ?? String(e)
}));

import * as bitcoin from 'bitcoinjs-lib';

import ChannelsStore from './ChannelsStore';
import BackendUtils from '../utils/BackendUtils';
import OpenChannelRequest from '../models/OpenChannelRequest';
import {
    OPEN_MEMO_PREFIX,
    getFundingOutpoints,
    signingKeepsTxid
} from '../utils/ChannelOpenUtils';

const isLNDBased = BackendUtils.isLNDBased as jest.Mock;
const supportsChannelMemo = BackendUtils.supportsChannelMemo as jest.Mock;
const openChannelSync = BackendUtils.openChannelSync as jest.Mock;
const getPendingChannels = BackendUtils.getPendingChannels as jest.Mock;
const getChannels = BackendUtils.getChannels as jest.Mock;
const openChannelStream = BackendUtils.openChannelStream as jest.Mock;
const fundPsbt = BackendUtils.fundPsbt as jest.Mock;
const signPsbt = BackendUtils.signPsbt as jest.Mock;
const fundingStateStep = BackendUtils.fundingStateStep as jest.Mock;
const releaseOutput = BackendUtils.releaseOutput as jest.Mock;
const abandonChannel = BackendUtils.abandonChannel as jest.Mock;
const connectPeer = BackendUtils.connectPeer as jest.Mock;

// cln-rest skips the node-info enrichment reaction; the open path only
// looks at the implementation to decide whether to keep the host
const makeStore = () =>
    new ChannelsStore(
        { implementation: 'cln-rest' } as any,
        { setPendingCloseBalance: jest.fn() } as any
    );

const open = (store: ChannelsStore) =>
    (store as any).openChannel(
        new OpenChannelRequest({
            node_pubkey_string: '02peer',
            local_funding_amount: '100000',
            sat_per_vbyte: '2',
            account: 'default'
        })
    );

const sentRequest = () => openChannelSync.mock.calls[0][0];

// runs the open, then every lookup and the 5s waits between them
const settle = async () => {
    for (let i = 0; i < 4; i++) await jest.advanceTimersByTimeAsync(5000);
};

describe('ChannelsStore.openChannel through openChannelSync', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        isLNDBased.mockReturnValue(true);
        supportsChannelMemo.mockReturnValue(true);
        getPendingChannels.mockResolvedValue({ pending_open_channels: [] });
        getChannels.mockResolvedValue({ channels: [] });
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('attaches a memo on LND nodes that store one', async () => {
        openChannelSync.mockResolvedValue({
            funding_txid_str: 'abc',
            output_index: 0
        });
        open(makeStore());
        await settle();

        expect(sentRequest().memo.startsWith(OPEN_MEMO_PREFIX)).toBe(true);
    });

    it('attaches no memo where the node cannot store one', async () => {
        supportsChannelMemo.mockReturnValue(false);
        openChannelSync.mockResolvedValue({
            funding_txid_str: 'abc',
            output_index: 0
        });
        open(makeStore());
        await settle();

        expect(sentRequest().memo).toBeUndefined();
    });

    it('reports a timed out open that went through as opened', async () => {
        openChannelSync.mockRejectedValue(
            new Error('lnrpc.Lightning.OpenChannelSync timed out after 60000ms')
        );
        getPendingChannels.mockImplementation(async () => ({
            pending_open_channels: [
                {
                    channel: {
                        channel_point: 'funding:1',
                        memo: sentRequest().memo
                    }
                }
            ]
        }));
        const store = makeStore();
        open(store);
        await settle();

        expect(store.channelSuccess).toBe(true);
        expect(store.funding_txid_str).toBe('funding');
        expect(store.output_index).toBe(1);
        expect(store.errorOpenChannel).toBe(false);
        expect(store.openOutcomeUnknown).toBe(false);
        expect(store.openingChannel).toBe(false);
    });

    it('blocks a second open when a timed out one cannot be found', async () => {
        openChannelSync.mockRejectedValue(new Error('Request timeout'));
        const store = makeStore();
        open(store);
        await settle();

        expect(getPendingChannels).toHaveBeenCalledTimes(3);
        expect(store.channelSuccess).toBe(false);
        expect(store.errorOpenChannel).toBe(true);
        expect(store.openOutcomeUnknown).toBe(true);
        expect(store.errorMsgChannel).toBe(
            'stores.ChannelsStore.openOutcomeUnknown'
        );
        expect(store.openingChannel).toBe(false);
    });

    it('treats a timeout as unknown without looking when no memo was sent', async () => {
        supportsChannelMemo.mockReturnValue(false);
        openChannelSync.mockRejectedValue(new Error('Request timeout'));
        const store = makeStore();
        open(store);
        await settle();

        expect(getPendingChannels).not.toHaveBeenCalled();
        expect(store.openOutcomeUnknown).toBe(true);
    });

    it('shows a node error as before, without looking it up', async () => {
        openChannelSync.mockRejectedValue(new Error('peer is not online'));
        const store = makeStore();
        open(store);
        await settle();

        expect(getPendingChannels).not.toHaveBeenCalled();
        expect(store.openOutcomeUnknown).toBe(false);
        expect(store.errorMsgChannel).toBe('peer is not online');
    });

    it('blocks a second open after a timeout on other backends', async () => {
        // e.g. CLN's fundchannel past the 30s REST timeout
        isLNDBased.mockReturnValue(false);
        openChannelSync.mockRejectedValue(new Error('Request timeout'));
        const store = makeStore();
        open(store);
        await settle();

        expect(sentRequest().memo).toBeUndefined();
        expect(getPendingChannels).not.toHaveBeenCalled();
        expect(store.openOutcomeUnknown).toBe(true);
        expect(store.errorMsgChannel).toBe(
            'stores.ChannelsStore.openOutcomeUnknown'
        );
    });

    it('shows a node error as before on other backends', async () => {
        isLNDBased.mockReturnValue(false);
        openChannelSync.mockRejectedValue(new Error('peer is not online'));
        const store = makeStore();
        open(store);
        await settle();

        expect(store.openOutcomeUnknown).toBe(false);
        expect(store.errorMsgChannel).toBe('peer is not online');
    });

    it('drops a lookup result that lands after a reset', async () => {
        openChannelSync.mockRejectedValue(new Error('Request timeout'));
        let answerLookup: (pending: any) => void = () => undefined;
        getPendingChannels.mockReturnValueOnce(
            new Promise((resolve) => {
                answerLookup = resolve;
            })
        );
        const store = makeStore();
        open(store);
        // the open has timed out and the lookup is waiting on its first call
        await jest.advanceTimersByTimeAsync(0);
        expect(getPendingChannels).toHaveBeenCalledTimes(1);
        store.resetOpenChannel();
        answerLookup({
            pending_open_channels: [
                {
                    channel: {
                        channel_point: 'funding:1',
                        memo: sentRequest().memo
                    }
                }
            ]
        });
        await settle();

        expect(store.channelSuccess).toBe(false);
        expect(store.funding_txid_str).toBe(null);
    });

    it('does not look up an open that timed out after a reset', async () => {
        openChannelSync.mockRejectedValue(new Error('Request timeout'));
        const store = makeStore();
        open(store);
        store.resetOpenChannel();
        await settle();

        expect(getPendingChannels).not.toHaveBeenCalled();
        expect(getChannels).not.toHaveBeenCalled();
        expect(store.openOutcomeUnknown).toBe(false);
    });

    it('drops an unknown outcome that lands after a reset', async () => {
        openChannelSync.mockRejectedValue(new Error('Request timeout'));
        const store = makeStore();
        open(store);
        await jest.advanceTimersByTimeAsync(0);
        store.resetOpenChannel();
        await settle();

        expect(store.openOutcomeUnknown).toBe(false);
        expect(store.errorOpenChannel).toBe(false);
        expect(store.errorMsgChannel).toBe(null);
    });

    it("does not end a newer open with an earlier open's error", async () => {
        let rejectFirst: (error: Error) => void = () => undefined;
        openChannelSync.mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectFirst = reject;
            })
        );
        const store = makeStore();
        open(store);

        openChannelSync.mockReturnValueOnce(new Promise(() => undefined));
        open(store);
        rejectFirst(new Error('peer is not online'));
        await settle();

        expect(store.errorOpenChannel).toBe(false);
        expect(store.errorMsgChannel).toBeFalsy();
        expect(store.openingChannel).toBe(true);
    });

    it('clears an unknown outcome when the open screen resets', async () => {
        openChannelSync.mockRejectedValue(new Error('Request timeout'));
        const store = makeStore();
        open(store);
        await settle();
        expect(store.openOutcomeUnknown).toBe(true);

        store.resetOpenChannel();
        expect(store.openOutcomeUnknown).toBe(false);
    });
});

describe('ChannelsStore.syncOpensInFlight', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        isLNDBased.mockReturnValue(true);
        supportsChannelMemo.mockReturnValue(true);
        getPendingChannels.mockResolvedValue({ pending_open_channels: [] });
        getChannels.mockResolvedValue({ channels: [] });
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('counts an open until it settles, across a reset', async () => {
        let rejectOpen: (error: Error) => void = () => undefined;
        openChannelSync.mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectOpen = reject;
            })
        );
        const store = makeStore();
        expect(store.syncOpensInFlight).toBe(0);
        open(store);
        expect(store.syncOpensInFlight).toBe(1);

        // the user leaves the spinner and comes back to the screen
        store.resetOpenChannel();
        expect(store.openingChannel).toBe(false);
        expect(store.syncOpensInFlight).toBe(1);

        rejectOpen(new Error('Request timeout'));
        await settle();
        expect(store.syncOpensInFlight).toBe(0);
    });

    it('counts a timed out open until its lookup finishes', async () => {
        openChannelSync.mockRejectedValue(new Error('Request timeout'));
        const store = makeStore();
        open(store);

        // first lookup done, waiting 5s before the second
        await jest.advanceTimersByTimeAsync(0);
        expect(getPendingChannels).toHaveBeenCalledTimes(1);
        expect(store.syncOpensInFlight).toBe(1);

        await settle();
        expect(getPendingChannels).toHaveBeenCalledTimes(3);
        expect(store.syncOpensInFlight).toBe(0);
    });

    it.each([
        [
            'an open',
            () =>
                openChannelSync.mockResolvedValue({
                    funding_txid_str: 'abc',
                    output_index: 0
                })
        ],
        [
            'a node error',
            () =>
                openChannelSync.mockRejectedValue(
                    new Error('peer is not online')
                )
        ],
        [
            'a timeout found by memo',
            () => {
                openChannelSync.mockRejectedValue(new Error('Request timeout'));
                getPendingChannels.mockImplementation(async () => ({
                    pending_open_channels: [
                        {
                            channel: {
                                channel_point: 'funding:1',
                                memo: sentRequest().memo
                            }
                        }
                    ]
                }));
            }
        ]
    ])('stops counting after %s', async (_outcome, setUp) => {
        setUp();
        const store = makeStore();
        open(store);
        await settle();

        expect(store.syncOpensInFlight).toBe(0);
    });

    it('counts each open', async () => {
        openChannelSync.mockReturnValue(new Promise(() => undefined));
        const store = makeStore();
        open(store);
        open(store);

        expect(store.syncOpensInFlight).toBe(2);
    });
});

describe('ChannelsStore.openChannel through openChannelStream', () => {
    const PSBT = 'cHNidP8BAFICAAAAAQ==';
    const never = () => new Promise<any>(() => undefined);

    const held = () => {
        let resolve: (value: any) => void = () => undefined;
        let reject: (error: Error) => void = () => undefined;
        const promise = new Promise<any>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    };

    // the peer signs at once: chanPending has resolved
    const psbtFund = (pending_chan_id: string) => ({
        result: {
            pending_chan_id,
            psbt_fund: {
                funding_address: `bc1q${pending_chan_id}`,
                funding_amount: 1,
                psbt: PSBT
            }
        },
        chanPending: Promise.resolve({}) as Promise<any> | undefined
    });

    // an account other than the default one funds the channel through a
    // PSBT, so the open goes through openChannelStream
    const openStreamed = (store: ChannelsStore) =>
        (store as any).openChannel(
            new OpenChannelRequest({
                node_pubkey_string: '02peer',
                local_funding_amount: '100000',
                sat_per_vbyte: '2',
                account: 'imported'
            })
        );

    const openBatchOf3 = (store: ChannelsStore) =>
        (store as any).openChannel(
            new OpenChannelRequest({
                node_pubkey_string: '02peer',
                local_funding_amount: '100000',
                sat_per_vbyte: '2',
                account: 'default',
                additionalChannels: [
                    { node_pubkey_string: '02b', satAmount: '50000' },
                    { node_pubkey_string: '02c', satAmount: '50000' }
                ]
            })
        );

    // as OpenChannel does on mount
    const enterScreen = (store: ChannelsStore) => store.resetOpenChannel();

    const fundingSteps = () =>
        fundingStateStep.mock.calls.map(([step]: any) => step);

    const flush = async () => {
        for (let i = 0; i < 10; i++) {
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
    };

    beforeEach(() => {
        // fake timers drop the stream timeouts of opens left pending;
        // flush() waits on setImmediate
        jest.useFakeTimers({ doNotFake: ['setImmediate'] });
        [
            openChannelStream,
            fundPsbt,
            signPsbt,
            fundingStateStep,
            releaseOutput,
            abandonChannel,
            connectPeer,
            openChannelSync
        ].forEach((mock) => mock.mockReset());
        releaseOutput.mockResolvedValue({});
        abandonChannel.mockResolvedValue({});
        (getFundingOutpoints as jest.Mock).mockReset();
        (getFundingOutpoints as jest.Mock).mockReturnValue([]);
        // a newer open stays pending unless a test answers it
        openChannelStream.mockImplementation(never);
        openChannelSync.mockImplementation(never);
        fundPsbt.mockResolvedValue({ funded_psbt: PSBT });
        signPsbt.mockResolvedValue({ signed_psbt: PSBT });
        fundingStateStep.mockResolvedValue({});
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('shows a current streamed open as opened', async () => {
        openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
        const store = makeStore();
        enterScreen(store);
        openStreamed(store);
        await flush();

        expect(fundingSteps()).toEqual([
            { psbt_verify: { funded_psbt: PSBT, pending_chan_id: 'chan-1' } },
            {
                psbt_finalize: { signed_psbt: PSBT, pending_chan_id: 'chan-1' }
            }
        ]);
        expect(store.channelSuccess).toBe(true);
        expect(store.errorOpenChannel).toBe(false);
        expect(store.openingChannel).toBe(false);
    });

    it.each([
        [
            'the stream',
            (error: Error) => openChannelStream.mockRejectedValueOnce(error)
        ],
        [
            'funding the PSBT',
            (error: Error) => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                fundPsbt.mockRejectedValueOnce(error);
            }
        ],
        [
            'verifying the PSBT',
            (error: Error) => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                fundingStateStep.mockRejectedValueOnce(error);
            }
        ],
        [
            'publishing',
            (error: Error) => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                fundingStateStep.mockResolvedValueOnce({
                    publish_error: error.message
                });
            }
        ]
    ])('shows a current streamed open failing at %s', async (_, failWith) => {
        failWith(new Error('peer is not online'));
        const store = makeStore();
        enterScreen(store);
        openStreamed(store);
        await flush();

        expect(store.errorOpenChannel).toBe(true);
        expect(store.errorMsgChannel).toBe('peer is not online');
        expect(store.openingChannel).toBe(false);
        expect(store.channelSuccess).toBe(false);
    });

    it("hands a current open's unsigned PSBT to the PSBT screen", async () => {
        openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
        // an imported account has no keys on the node
        signPsbt.mockRejectedValue(new Error('no keys'));
        fundingStateStep.mockImplementation(async (step: any) =>
            step.psbt_finalize ? { publish_error: 'not signed' } : {}
        );
        const store = makeStore();
        enterScreen(store);
        openStreamed(store);
        await flush();

        expect(store.funded_psbt).toBe(PSBT);
        expect(store.errorOpenChannel).toBe(true);
        expect(store.openingChannel).toBe(false);
    });

    it("does not show a superseded open's channel as the newer open's", async () => {
        const first = held();
        openChannelStream.mockReturnValueOnce(first.promise);
        const store = makeStore();
        enterScreen(store);
        openStreamed(store);

        // the user leaves the spinner, comes back and opens again
        enterScreen(store);
        openStreamed(store);
        first.resolve(psbtFund('chan-1'));
        await flush();

        expect(store.channelSuccess).toBe(false);
        expect(store.errorOpenChannel).toBe(false);
        expect(store.openingChannel).toBe(true);
        expect(store.funding_txid_str).toBe(null);
        // the earlier open still funds its own channel on the node, and
        // its channel stays out of the newer open's list
        expect(fundingSteps()).toEqual([
            { psbt_verify: { funded_psbt: PSBT, pending_chan_id: 'chan-1' } },
            {
                psbt_finalize: { signed_psbt: PSBT, pending_chan_id: 'chan-1' }
            }
        ]);
        expect(store.pending_chan_ids).toEqual([]);
    });

    it.each([
        [
            'the stream',
            (hold: Promise<any>) => openChannelStream.mockReturnValueOnce(hold)
        ],
        [
            'funding the PSBT',
            (hold: Promise<any>) => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                fundPsbt.mockReturnValueOnce(hold);
            }
        ],
        [
            'verifying the PSBT',
            (hold: Promise<any>) => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                fundingStateStep.mockReturnValueOnce(hold);
            }
        ]
    ])(
        "does not end a newer open with a superseded open's error at %s",
        async (_, holdAt) => {
            const step = held();
            holdAt(step.promise);
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            await flush();

            enterScreen(store);
            openStreamed(store);
            step.reject(new Error('peer is not online'));
            await flush();

            expect(store.errorOpenChannel).toBe(false);
            expect(store.errorMsgChannel).toBe(null);
            // submit stays disabled while the newer open runs
            expect(store.openingChannel).toBe(true);
        }
    );

    it("does not end a newer open with a superseded open's publish error", async () => {
        const verify = held();
        openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
        fundingStateStep.mockReturnValueOnce(verify.promise);
        const store = makeStore();
        enterScreen(store);
        openStreamed(store);
        await flush();

        enterScreen(store);
        openStreamed(store);
        verify.resolve({ publish_error: 'peer is not online' });
        await flush();

        expect(store.errorOpenChannel).toBe(false);
        expect(store.errorMsgChannel).toBe(null);
        expect(store.openingChannel).toBe(true);
    });

    it.each([
        ['is refused', (finalize: any) => finalize.reject(new Error('no'))],
        [
            'reports a publish error',
            (finalize: any) => finalize.resolve({ publish_error: 'not signed' })
        ]
    ])(
        "does not hand a superseded open's PSBT to the PSBT screen when its finalize %s",
        async (_, land) => {
            const finalize = held();
            openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
            signPsbt.mockRejectedValue(new Error('no keys'));
            fundingStateStep.mockImplementation((step: any) =>
                step.psbt_finalize ? finalize.promise : Promise.resolve({})
            );
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            await flush();
            expect(fundingSteps()).toHaveLength(2);

            enterScreen(store);
            openStreamed(store);
            land(finalize);
            await flush();

            // OpenChannel navigates to the PSBT screen when this is set
            expect(store.funded_psbt).toBe('');
            expect(store.errorOpenChannel).toBe(false);
            expect(store.openingChannel).toBe(true);
        }
    );

    it('funds a newer open with only its own channel when a superseded stream lands mid-open', async () => {
        const first = held();
        const secondFunding = held();
        openChannelStream
            .mockReturnValueOnce(first.promise)
            .mockResolvedValueOnce(psbtFund('chan-2'));
        fundPsbt
            .mockReturnValueOnce(secondFunding.promise)
            .mockResolvedValueOnce({ funded_psbt: 'psbt-1' });
        // keep each open's PSBT so the steps show which open sent them
        signPsbt.mockResolvedValue({});
        const store = makeStore();
        enterScreen(store);
        openStreamed(store);

        enterScreen(store);
        openStreamed(store);
        await flush();
        first.resolve(psbtFund('chan-1'));
        await flush();
        secondFunding.resolve({ funded_psbt: 'psbt-2' });
        await flush();

        expect(fundingSteps()).toHaveLength(4);
        expect(fundingSteps()).toEqual(
            expect.arrayContaining([
                {
                    psbt_verify: {
                        funded_psbt: 'psbt-1',
                        pending_chan_id: 'chan-1'
                    }
                },
                {
                    psbt_finalize: {
                        signed_psbt: 'psbt-1',
                        pending_chan_id: 'chan-1'
                    }
                },
                {
                    psbt_verify: {
                        funded_psbt: 'psbt-2',
                        pending_chan_id: 'chan-2'
                    }
                },
                {
                    psbt_finalize: {
                        signed_psbt: 'psbt-2',
                        pending_chan_id: 'chan-2'
                    }
                }
            ])
        );
        // lnd finalized the newer open, which ends its funding flow
        expect(store.pending_chan_ids).toEqual([]);
        expect(store.channelSuccess).toBe(true);
        expect(store.openingChannel).toBe(false);
    });

    it('verifies a superseded batch with only its own channels when a newer open starts while it signs', async () => {
        openChannelStream
            .mockResolvedValueOnce(psbtFund('chan-a'))
            .mockResolvedValueOnce(psbtFund('chan-b'))
            .mockResolvedValueOnce(psbtFund('chan-c'))
            .mockResolvedValueOnce(psbtFund('chan-new'));
        // the newer open's funding stays pending
        fundPsbt
            .mockResolvedValueOnce({ funded_psbt: PSBT })
            .mockImplementationOnce(never);
        const signing = held();
        signPsbt.mockReturnValueOnce(signing.promise);
        const store = makeStore();
        enterScreen(store);
        openBatchOf3(store);
        await flush();
        expect(signPsbt).toHaveBeenCalledTimes(1);

        // the newer open replaces pending_chan_ids between fundPsbt and
        // the batch's first psbt_verify
        enterScreen(store);
        openStreamed(store);
        await flush();
        expect(store.pending_chan_ids).toEqual(['chan-new']);

        signing.resolve({ signed_psbt: PSBT });
        await flush();

        expect(fundingSteps()).toEqual([
            {
                psbt_verify: {
                    funded_psbt: PSBT,
                    pending_chan_id: 'chan-a',
                    skip_finalize: true
                }
            },
            {
                psbt_verify: {
                    funded_psbt: PSBT,
                    pending_chan_id: 'chan-b',
                    skip_finalize: true
                }
            },
            {
                psbt_verify: {
                    funded_psbt: PSBT,
                    pending_chan_id: 'chan-c'
                }
            },
            {
                psbt_finalize: {
                    signed_psbt: PSBT,
                    pending_chan_id: 'chan-c'
                }
            }
        ]);
        expect(store.pending_chan_ids).toEqual(['chan-new']);
        expect(store.channelSuccess).toBe(false);
        expect(store.openingChannel).toBe(true);
    });

    it.each([
        ['connects', (connect: any) => connect.resolve({})],
        [
            'was already connected',
            (connect: any) =>
                connect.reject(new Error('already connected to peer'))
        ]
    ])(
        'does not open a channel when a peer that %s lands after a reset',
        async (_, land) => {
            const connect = held();
            connectPeer.mockReturnValueOnce(connect.promise);
            const store = makeStore();
            const connecting = store.connectPeer(
                new OpenChannelRequest({
                    node_pubkey_string: '02peer',
                    host: 'peer.example.com:9735',
                    local_funding_amount: '100000',
                    sat_per_vbyte: '2',
                    account: 'default'
                })
            );
            await flush();

            // the user leaves while the peer connects and comes back
            enterScreen(store);
            land(connect);
            await connecting;
            await flush();

            expect(store.channelRequest).toBeFalsy();
            expect(openChannelSync).not.toHaveBeenCalled();
            expect(openChannelStream).not.toHaveBeenCalled();
        }
    );

    describe('syncOpensInFlight', () => {
        const openBatch = (store: ChannelsStore, extra = 1) =>
            (store as any).openChannel(
                new OpenChannelRequest({
                    node_pubkey_string: '02peer',
                    local_funding_amount: '100000',
                    sat_per_vbyte: '2',
                    account: 'default',
                    additionalChannels: Array.from(
                        { length: extra },
                        (_, i) => ({
                            node_pubkey_string: `02extra${i}`,
                            satAmount: '50000'
                        })
                    )
                })
            );

        it('counts a streamed open until it finishes, across a reset', async () => {
            const first = held();
            openChannelStream.mockReturnValueOnce(first.promise);
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            expect(store.syncOpensInFlight).toBe(1);

            // the user leaves the spinner and comes back to the screen
            enterScreen(store);
            expect(store.openingChannel).toBe(false);
            // so OpenChannel offers no second open yet
            expect(store.syncOpensInFlight).toBe(1);

            first.resolve(psbtFund('chan-1'));
            await flush();
            expect(store.syncOpensInFlight).toBe(0);
        });

        it.each([
            ['opens', () => undefined],
            [
                'fails at the stream',
                () => {
                    // drop the answer queued below
                    openChannelStream.mockReset();
                    openChannelStream.mockRejectedValueOnce(
                        new Error('peer is not online')
                    );
                }
            ],
            [
                'fails funding the PSBT',
                () => fundPsbt.mockRejectedValueOnce(new Error('no funds'))
            ],
            [
                'fails verifying the PSBT',
                () =>
                    fundingStateStep.mockRejectedValueOnce(
                        new Error('psbt invalid')
                    )
            ],
            [
                'gets a publish error on verify',
                () =>
                    fundingStateStep.mockResolvedValueOnce({
                        publish_error: 'peer is not online'
                    })
            ],
            [
                'fails finalizing',
                () =>
                    fundingStateStep.mockImplementation(async (step: any) => {
                        if (step.psbt_finalize) throw new Error('no');
                        return {};
                    })
            ],
            [
                'hands the PSBT to the user to sign',
                () => {
                    signPsbt.mockRejectedValue(new Error('no keys'));
                    fundingStateStep.mockImplementation(async (step: any) =>
                        step.psbt_finalize
                            ? { publish_error: 'not signed' }
                            : {}
                    );
                }
            ]
        ])('stops counting a streamed open that %s', async (_, setUp) => {
            openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
            setUp();
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            expect(store.syncOpensInFlight).toBe(1);

            await flush();
            expect(store.syncOpensInFlight).toBe(0);
        });

        it.each([
            ['opens', (first: any) => first.resolve(psbtFund('chan-1'))],
            [
                'fails',
                (first: any) => first.reject(new Error('peer is not online'))
            ]
        ])(
            'stops counting a superseded streamed open that %s',
            async (_, land) => {
                const first = held();
                openChannelStream.mockReturnValueOnce(first.promise);
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);

                enterScreen(store);
                openStreamed(store);
                expect(store.syncOpensInFlight).toBe(2);

                land(first);
                await flush();
                // the newer open is still pending
                expect(store.syncOpensInFlight).toBe(1);
            }
        );

        it('counts a batch open once until the batch finishes', async () => {
            const last = held();
            openChannelStream
                .mockResolvedValueOnce(psbtFund('chan-a'))
                .mockReturnValueOnce(last.promise);
            const store = makeStore();
            enterScreen(store);
            openBatch(store);
            await flush();
            expect(store.syncOpensInFlight).toBe(1);

            last.resolve(psbtFund('chan-b'));
            await flush();
            expect(store.channelSuccess).toBe(true);
            expect(store.syncOpensInFlight).toBe(0);
        });

        it('stops counting a batch once when a channel fails', async () => {
            openChannelStream
                .mockResolvedValueOnce(psbtFund('chan-a'))
                .mockRejectedValueOnce(new Error('peer is not online'))
                .mockResolvedValueOnce(psbtFund('chan-c'));
            const store = makeStore();
            enterScreen(store);
            openBatch(store, 2);
            expect(store.syncOpensInFlight).toBe(1);

            await flush();
            // the batch stops at the failed channel, so the last one is
            // not opened
            expect(openChannelStream).toHaveBeenCalledTimes(2);
            expect(store.syncOpensInFlight).toBe(0);
        });

        describe('a stream that never answers', () => {
            const STREAM_TIMEOUT_MS = 60000;

            beforeEach(() => {
                // flush() waits on setImmediate
                jest.useFakeTimers({ doNotFake: ['setImmediate'] });
            });

            afterEach(() => {
                jest.useRealTimers();
            });

            it('stops counting the open and ends it with an error', async () => {
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                expect(store.syncOpensInFlight).toBe(1);

                await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS - 1);
                expect(store.syncOpensInFlight).toBe(1);
                expect(store.openingChannel).toBe(true);

                await jest.advanceTimersByTimeAsync(1);
                await flush();
                expect(store.syncOpensInFlight).toBe(0);
                expect(store.openingChannel).toBe(false);
                expect(store.errorOpenChannel).toBe(true);
                expect(store.errorMsgChannel).toBe(
                    'stores.ChannelsStore.openStreamTimeout'
                );
            });

            it('does not fund a channel whose stream answers after the timeout', async () => {
                const first = held();
                openChannelStream.mockReturnValueOnce(first.promise);
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);

                await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS);
                first.resolve(psbtFund('chan-1'));
                await flush();

                expect(fundPsbt).not.toHaveBeenCalled();
                expect(
                    fundingSteps().filter((step: any) => !step.shim_cancel)
                ).toEqual([]);
                expect(store.pending_chan_ids).toEqual([]);
                expect(store.channelSuccess).toBe(false);
                expect(store.syncOpensInFlight).toBe(0);
            });

            it('stops counting a superseded open without ending the newer one', async () => {
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS / 2);

                enterScreen(store);
                openStreamed(store);
                expect(store.syncOpensInFlight).toBe(2);

                await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS / 2);
                await flush();
                expect(store.syncOpensInFlight).toBe(1);
                expect(store.openingChannel).toBe(true);
                expect(store.errorOpenChannel).toBe(false);
            });

            it('stops counting a batch whose first stream never answers', async () => {
                const store = makeStore();
                enterScreen(store);
                openBatch(store);
                expect(store.syncOpensInFlight).toBe(1);

                await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS);
                await flush();
                expect(openChannelStream).toHaveBeenCalledTimes(1);
                expect(store.syncOpensInFlight).toBe(0);
                expect(store.errorOpenChannel).toBe(true);
            });

            describe('stopping the node-side flow', () => {
                // the pending_chan_id ZEUS put in each stream's funding shim,
                // read when the stream starts since a batch reuses the
                // request object
                let shimIds: string[];
                const answerStreams = (...answers: Array<() => Promise<any>>) =>
                    openChannelStream.mockImplementation((req: any) => {
                        shimIds.push(
                            req.funding_shim.psbt_shim.pending_chan_id
                        );
                        const next = answers.shift();
                        return next ? next() : never();
                    });
                const cancels = () =>
                    fundingSteps()
                        .filter((step: any) => step.shim_cancel)
                        .map((step: any) => step.shim_cancel.pending_chan_id);
                const psbtSteps = () =>
                    fundingSteps().filter((step: any) => !step.shim_cancel);

                beforeEach(() => {
                    shimIds = [];
                });

                it('cancels the shim of a stream that times out', async () => {
                    answerStreams();
                    const store = makeStore();
                    enterScreen(store);
                    openStreamed(store);

                    await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS);
                    await flush();
                    expect(shimIds).toHaveLength(1);
                    expect(cancels()).toEqual(shimIds);
                });

                it('cancels the shim again when its psbt_fund arrives after the timeout', async () => {
                    const first = held();
                    answerStreams(() => first.promise);
                    const store = makeStore();
                    enterScreen(store);
                    openStreamed(store);

                    await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS);
                    first.resolve(psbtFund('chan-1'));
                    await flush();
                    expect(cancels()).toEqual([shimIds[0], shimIds[0]]);
                    expect(fundPsbt).not.toHaveBeenCalled();
                });

                it('cancels the shim of a stream that fails', async () => {
                    answerStreams(() =>
                        Promise.reject(new Error('peer is not online'))
                    );
                    const store = makeStore();
                    enterScreen(store);
                    openStreamed(store);
                    await flush();

                    expect(cancels()).toEqual(shimIds);
                    expect(store.errorMsgChannel).toBe('peer is not online');
                });

                it('does not cancel a shim whose open went through', async () => {
                    answerStreams(() => Promise.resolve(psbtFund('chan-1')));
                    const store = makeStore();
                    enterScreen(store);
                    openStreamed(store);
                    await flush();

                    expect(store.channelSuccess).toBe(true);
                    expect(cancels()).toEqual([]);
                });

                it('stops a batch when a channel fails, without funding the rest', async () => {
                    answerStreams(
                        () => Promise.resolve(psbtFund('chan-a')),
                        () => Promise.reject(new Error('peer is not online')),
                        () => Promise.resolve(psbtFund('chan-c'))
                    );
                    const store = makeStore();
                    enterScreen(store);
                    openBatch(store, 2);
                    await flush();

                    // the last channel is never opened
                    expect(shimIds).toHaveLength(2);
                    expect(fundPsbt).not.toHaveBeenCalled();
                    expect(psbtSteps()).toEqual([]);
                    expect(new Set(cancels())).toEqual(new Set(shimIds));
                    expect(store.syncOpensInFlight).toBe(0);
                    expect(store.errorOpenChannel).toBe(true);
                    expect(store.channelSuccess).toBe(false);
                });

                it('stops a batch whose middle stream times out before the last one answers', async () => {
                    const last = held();
                    answerStreams(
                        () => Promise.resolve(psbtFund('chan-a')),
                        never,
                        () => last.promise
                    );
                    const store = makeStore();
                    enterScreen(store);
                    openBatch(store, 2);
                    await flush();
                    expect(store.syncOpensInFlight).toBe(1);

                    await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS);
                    await flush();
                    expect(store.syncOpensInFlight).toBe(0);
                    expect(store.errorMsgChannel).toBe(
                        'stores.ChannelsStore.openStreamTimeout'
                    );
                    expect(new Set(cancels())).toEqual(new Set(shimIds));

                    last.resolve(psbtFund('chan-c'));
                    await flush();
                    expect(fundPsbt).not.toHaveBeenCalled();
                    expect(psbtSteps()).toEqual([]);
                    expect(store.channelSuccess).toBe(false);
                });

                // the final channel, which starts the funding, is opened
                // only after the middle one answers
                describe('a batch whose middle stream answers late', () => {
                    const startBatch = (middle: () => Promise<any>) => {
                        answerStreams(
                            () => Promise.resolve(psbtFund('chan-a')),
                            middle,
                            () => Promise.resolve(psbtFund('chan-c'))
                        );
                        const store = makeStore();
                        enterScreen(store);
                        openBatch(store, 2);
                        return store;
                    };

                    it('does not fund before every stream has answered', async () => {
                        const store = startBatch(never);
                        await flush();

                        expect(fundPsbt).not.toHaveBeenCalled();
                        expect(store.syncOpensInFlight).toBe(1);
                        expect(store.openingChannel).toBe(true);
                    });

                    it('stops the batch with the middle channel failure', async () => {
                        const middle = held();
                        const store = startBatch(() => middle.promise);
                        await flush();

                        middle.reject(new Error('peer is not online'));
                        await flush();
                        expect(fundPsbt).not.toHaveBeenCalled();
                        expect(psbtSteps()).toEqual([]);
                        expect(new Set(cancels())).toEqual(new Set(shimIds));
                        expect(store.errorOpenChannel).toBe(true);
                        expect(store.errorMsgChannel).toBe(
                            'peer is not online'
                        );
                        expect(store.channelSuccess).toBe(false);
                        expect(store.syncOpensInFlight).toBe(0);
                    });

                    it('stops the batch when the middle channel times out', async () => {
                        const store = startBatch(never);
                        await flush();

                        await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS);
                        await flush();
                        expect(fundPsbt).not.toHaveBeenCalled();
                        expect(new Set(cancels())).toEqual(new Set(shimIds));
                        expect(store.errorMsgChannel).toBe(
                            'stores.ChannelsStore.openStreamTimeout'
                        );
                        expect(store.syncOpensInFlight).toBe(0);
                    });

                    it('funds every channel, finalizing the last, once the middle one answers', async () => {
                        const middle = held();
                        const store = startBatch(() => middle.promise);
                        await flush();

                        middle.resolve(psbtFund('chan-b'));
                        await flush();
                        expect(fundPsbt).toHaveBeenCalledTimes(1);
                        expect(fundPsbt.mock.calls[0][0].raw.outputs).toEqual({
                            'bc1qchan-a': 1,
                            'bc1qchan-b': 1,
                            'bc1qchan-c': 1
                        });
                        expect(psbtSteps()).toEqual([
                            {
                                psbt_verify: {
                                    funded_psbt: PSBT,
                                    pending_chan_id: 'chan-a',
                                    skip_finalize: true
                                }
                            },
                            {
                                psbt_verify: {
                                    funded_psbt: PSBT,
                                    pending_chan_id: 'chan-b',
                                    skip_finalize: true
                                }
                            },
                            {
                                psbt_verify: {
                                    funded_psbt: PSBT,
                                    pending_chan_id: 'chan-c'
                                }
                            },
                            {
                                psbt_finalize: {
                                    signed_psbt: PSBT,
                                    pending_chan_id: 'chan-c'
                                }
                            }
                        ]);
                        expect(cancels()).toEqual([]);
                        expect(store.channelSuccess).toBe(true);
                        expect(store.syncOpensInFlight).toBe(0);
                    });
                });

                it('stops counting a batch whose funding cannot start', async () => {
                    answerStreams(
                        () => Promise.resolve(psbtFund('chan-a')),
                        () => Promise.resolve(psbtFund('chan-b'))
                    );
                    // BackendUtils.call() returns false for a missing method
                    fundPsbt.mockReturnValueOnce(false);
                    const store = makeStore();
                    enterScreen(store);
                    openBatch(store);
                    await flush();

                    expect(store.syncOpensInFlight).toBe(0);
                    expect(store.errorOpenChannel).toBe(true);
                });
            });

            it('does not end an open whose stream answered in time', async () => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                await flush();
                expect(store.channelSuccess).toBe(true);

                await jest.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS);
                expect(store.channelSuccess).toBe(true);
                expect(store.errorOpenChannel).toBe(false);
                expect(store.syncOpensInFlight).toBe(0);
            });
        });
    });

    describe('funds on failure', () => {
        // the inputs fundPsbt leased for the funding transaction
        const LOCKED = [
            { id: 'lock-id', outpoint: { txid_str: 'aa', output_index: 0 } },
            { id: 'lock-id', outpoint: { txid_str: 'bb', output_index: 1 } }
        ];
        const released = () =>
            releaseOutput.mock.calls.map(([request]: any) => request);
        const cancels = () =>
            fundingSteps()
                .filter((step: any) => step.shim_cancel)
                .map((step: any) => step.shim_cancel.pending_chan_id);
        const failStep = (kind: 'psbt_verify' | 'psbt_finalize', result: any) =>
            fundingStateStep.mockImplementation(async (step: any) => {
                if (step[kind] && !step[kind].skip_finalize) {
                    if (result instanceof Error) throw result;
                    return result;
                }
                return {};
            });
        beforeEach(() => {
            fundPsbt.mockResolvedValue({
                funded_psbt: PSBT,
                locked_utxos: LOCKED
            });
        });

        it('releases the leased inputs and cancels the shim when verifying fails', async () => {
            openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
            failStep('psbt_verify', new Error('psbt invalid'));
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            await flush();

            expect(released()).toEqual(LOCKED);
            expect(cancels()).toEqual(['chan-1']);
            expect(store.errorOpenChannel).toBe(true);
        });

        it('releases the leased inputs and cancels the shim on a verify publish error', async () => {
            openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
            failStep('psbt_verify', { publish_error: 'peer is not online' });
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            await flush();

            expect(released()).toEqual(LOCKED);
            expect(cancels()).toEqual(['chan-1']);
        });

        it('releases the leased inputs and cancels every shim when a batch channel fails to verify', async () => {
            openChannelStream
                .mockResolvedValueOnce(psbtFund('chan-a'))
                .mockResolvedValueOnce(psbtFund('chan-b'))
                .mockResolvedValueOnce(psbtFund('chan-c'));
            fundingStateStep.mockImplementation(async (step: any) => {
                if (step.psbt_verify?.pending_chan_id === 'chan-b')
                    throw new Error('psbt invalid');
                return {};
            });
            const store = makeStore();
            enterScreen(store);
            openBatchOf3(store);
            await flush();

            expect(released()).toEqual(LOCKED);
            expect(new Set(cancels())).toEqual(
                new Set(['chan-a', 'chan-b', 'chan-c'])
            );
            expect(store.syncOpensInFlight).toBe(0);
        });

        it('releases the inputs of a superseded open that fails to verify', async () => {
            const first = held();
            openChannelStream.mockReturnValueOnce(first.promise);
            failStep('psbt_verify', new Error('psbt invalid'));
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            enterScreen(store);

            first.resolve(psbtFund('chan-1'));
            await flush();
            expect(released()).toEqual(LOCKED);
            expect(cancels()).toEqual(['chan-1']);
        });

        it('cancels the shim but has nothing to release when funding fails', async () => {
            openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
            fundPsbt.mockRejectedValueOnce(new Error('no funds'));
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            await flush();

            expect(releaseOutput).not.toHaveBeenCalled();
            expect(cancels()).toEqual(['chan-1']);
        });

        // the two ways psbt_finalize hands the PSBT back
        const FINALIZE_FAILURES: Array<[string, any]> = [
            ['reports a publish error', { publish_error: 'not signed' }],
            ['throws', new Error('no')]
        ];

        it.each(FINALIZE_FAILURES)(
            'keeps the leases and the shim of a PSBT handed to the user to sign when finalize %s',
            async (_, result) => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                signPsbt.mockRejectedValue(new Error('no keys'));
                failStep('psbt_finalize', result);
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                await flush();

                expect(store.funded_psbt).toBe(PSBT);
                expect(releaseOutput).not.toHaveBeenCalled();
                expect(cancels()).toEqual([]);
            }
        );

        it.each(FINALIZE_FAILURES)(
            'releases the inputs of a superseded open whose finalize %s, but keeps its shim',
            async (_, result) => {
                const first = held();
                openChannelStream.mockReturnValueOnce(first.promise);
                failStep('psbt_finalize', result);
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                enterScreen(store);

                first.resolve(psbtFund('chan-1'));
                await flush();
                expect(released()).toEqual(LOCKED);
                // the funding transaction may have been published
                expect(cancels()).toEqual([]);
                expect(store.funded_psbt).toBe('');
            }
        );

        it('keeps the inputs of an open that went through', async () => {
            openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            await flush();

            expect(store.channelSuccess).toBe(true);
            expect(releaseOutput).not.toHaveBeenCalled();
            expect(cancels()).toEqual([]);
        });

        describe('channels lnd already verified', () => {
            // the outpoints lnd recorded for the batch's channels
            const OUTPOINTS = [
                { funding_txid_str: 'unsigned-txid', output_index: 0 },
                { funding_txid_str: 'unsigned-txid', output_index: 2 }
            ];
            const abandoned = () =>
                abandonChannel.mock.calls.map(([params]: any) => params);
            const failVerifyOf = (pendingChanId: string) =>
                fundingStateStep.mockImplementation(async (step: any) => {
                    if (step.psbt_verify?.pending_chan_id === pendingChanId)
                        throw new Error('psbt invalid');
                    return {};
                });
            const startBatch = () => {
                openChannelStream
                    .mockResolvedValueOnce(psbtFund('chan-a'))
                    .mockResolvedValueOnce(psbtFund('chan-b'))
                    .mockResolvedValueOnce(psbtFund('chan-c'));
                const store = makeStore();
                enterScreen(store);
                openBatchOf3(store);
                return store;
            };

            beforeEach(() => {
                (getFundingOutpoints as jest.Mock).mockReturnValue(OUTPOINTS);
            });

            it('abandons them when the last verify fails', async () => {
                failVerifyOf('chan-c');
                startBatch();
                await flush();

                // chan-c failed its verify, so lnd never committed it
                expect(getFundingOutpoints).toHaveBeenCalledTimes(1);
                expect(getFundingOutpoints).toHaveBeenCalledWith(PSBT, [
                    'bc1qchan-a',
                    'bc1qchan-b'
                ]);
                // pending_funding_shim_only fails for a PSBT channel: lnd
                // treats only channels with a thaw height as shim funded
                expect(abandoned()).toEqual([
                    ['unsigned-txid', '0', false, true],
                    ['unsigned-txid', '2', false, true]
                ]);
                // and the leases and shims go back as before
                expect(released()).toEqual(LOCKED);
                expect(new Set(cancels())).toEqual(
                    new Set(['chan-a', 'chan-b', 'chan-c'])
                );
            });

            it('abandons only the channels verified before a later skip_finalize verify fails', async () => {
                failVerifyOf('chan-b');
                startBatch();
                await flush();

                expect(getFundingOutpoints).toHaveBeenCalledTimes(1);
                expect(getFundingOutpoints).toHaveBeenCalledWith(PSBT, [
                    'bc1qchan-a'
                ]);
                expect(abandoned()).toHaveLength(2);
            });

            it('abandons every channel when the last verify reports a publish error', async () => {
                fundingStateStep.mockImplementation(async (step: any) =>
                    step.psbt_verify && !step.psbt_verify.skip_finalize
                        ? { publish_error: 'peer is not online' }
                        : {}
                );
                const store = startBatch();
                await flush();

                expect(getFundingOutpoints).toHaveBeenCalledWith(PSBT, [
                    'bc1qchan-a',
                    'bc1qchan-b',
                    'bc1qchan-c'
                ]);
                expect(
                    fundingSteps().filter((step: any) => step.psbt_finalize)
                ).toEqual([]);
                expect(store.errorMsgChannel).toBe('peer is not online');
            });

            it('abandons nothing when the psbt_finalize call throws', async () => {
                // the call left ZEUS before it failed, so the funding
                // transaction may have been published
                fundingStateStep.mockImplementation((step: any) => {
                    if (step.psbt_finalize) throw new Error('no');
                    return Promise.resolve({});
                });
                const store = startBatch();
                await flush();

                expect(abandonChannel).not.toHaveBeenCalled();
                expect(releaseOutput).not.toHaveBeenCalled();
                expect(cancels()).toEqual([]);
                expect(store.syncOpensInFlight).toBe(0);
            });

            it('abandons nothing for a batch whose finalize fails', async () => {
                failStep('psbt_finalize', new Error('no'));
                startBatch();
                await flush();

                expect(abandonChannel).not.toHaveBeenCalled();
                expect(cancels()).toEqual([]);
            });

            it('abandons nothing when the first verify fails', async () => {
                failVerifyOf('chan-a');
                startBatch();
                await flush();

                expect(abandonChannel).not.toHaveBeenCalled();
                expect(released()).toEqual(LOCKED);
            });

            it('abandons nothing for a single open whose verify fails', async () => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                failStep('psbt_verify', new Error('psbt invalid'));
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                await flush();

                expect(abandonChannel).not.toHaveBeenCalled();
            });

            it('abandons nothing once psbt_finalize was sent', async () => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                failStep('psbt_finalize', new Error('no'));
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                await flush();

                // the funding transaction may have been published
                expect(abandonChannel).not.toHaveBeenCalled();
                expect(store.funded_psbt).toBe(PSBT);
            });

            it('abandons nothing for a superseded open whose finalize fails', async () => {
                const first = held();
                openChannelStream.mockReturnValueOnce(first.promise);
                failStep('psbt_finalize', new Error('no'));
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                enterScreen(store);

                first.resolve(psbtFund('chan-1'));
                await flush();
                expect(abandonChannel).not.toHaveBeenCalled();
            });

            it('still ends the open when abandoning fails', async () => {
                failVerifyOf('chan-c');
                abandonChannel.mockRejectedValue(new Error('offline'));
                (getFundingOutpoints as jest.Mock).mockImplementation(() => {
                    throw new Error('bad psbt');
                });
                const store = startBatch();
                await flush();

                expect(store.errorMsgChannel).toBe('psbt invalid');
                expect(store.syncOpensInFlight).toBe(0);
                expect(released()).toEqual(LOCKED);
            });
        });

        describe('inputs whose signature changes the txid', () => {
            // lnd keys the channels verified with skip_finalize by the
            // unsigned txid, and publishes the signed transaction (#5701)
            const fundedFrom = (script: string) => {
                const psbt = new bitcoin.Psbt();
                psbt.addInput({
                    hash: Buffer.alloc(32, 1),
                    index: 0,
                    witnessUtxo: {
                        script: Buffer.from(script, 'hex'),
                        value: 1000000
                    }
                });
                psbt.addOutput({
                    script: Buffer.from('0020' + '02'.repeat(32), 'hex'),
                    value: 200000
                });
                return psbt.toBase64();
            };
            const NESTED = fundedFrom('a914' + '09'.repeat(20) + '87');
            const NATIVE = fundedFrom('0014' + '09'.repeat(20));
            const verifies = () =>
                fundingSteps().filter((step: any) => step.psbt_verify);
            const startBatch = (funded_psbt: string) => {
                fundPsbt.mockResolvedValue({
                    funded_psbt,
                    locked_utxos: LOCKED
                });
                openChannelStream
                    .mockResolvedValueOnce(psbtFund('chan-a'))
                    .mockResolvedValueOnce(psbtFund('chan-b'))
                    .mockResolvedValueOnce(psbtFund('chan-c'));
                const store = makeStore();
                enterScreen(store);
                openBatchOf3(store);
                return store;
            };

            beforeEach(() => {
                (signingKeepsTxid as jest.Mock).mockImplementation(
                    jest.requireActual('../utils/ChannelOpenUtils')
                        .signingKeepsTxid
                );
            });

            afterEach(() => {
                (signingKeepsTxid as jest.Mock).mockImplementation(() => true);
            });

            it('stops a batch funded from a nested SegWit input before signing or verifying', async () => {
                const store = startBatch(NESTED);
                await flush();

                expect(signPsbt).not.toHaveBeenCalled();
                expect(verifies()).toEqual([]);
                expect(released()).toEqual(LOCKED);
                expect(new Set(cancels())).toEqual(
                    new Set(['chan-a', 'chan-b', 'chan-c'])
                );
                // nothing was verified, so there is nothing to abandon
                expect(abandonChannel).not.toHaveBeenCalled();
                expect(store.errorOpenChannel).toBe(true);
                expect(store.errorMsgChannel).toBe(
                    'stores.ChannelsStore.batchNeedsNativeSegWit'
                );
                expect(store.syncOpensInFlight).toBe(0);
            });

            it('funds a batch from native SegWit inputs as before', async () => {
                const store = startBatch(NATIVE);
                await flush();

                expect(verifies()).toEqual([
                    {
                        psbt_verify: {
                            funded_psbt: PSBT,
                            pending_chan_id: 'chan-a',
                            skip_finalize: true
                        }
                    },
                    {
                        psbt_verify: {
                            funded_psbt: PSBT,
                            pending_chan_id: 'chan-b',
                            skip_finalize: true
                        }
                    },
                    {
                        psbt_verify: {
                            funded_psbt: PSBT,
                            pending_chan_id: 'chan-c'
                        }
                    }
                ]);
                expect(store.channelSuccess).toBe(true);
                expect(releaseOutput).not.toHaveBeenCalled();
            });

            it('funds a single channel from a nested SegWit input', async () => {
                // psbt_finalize gives lnd the signed transaction
                fundPsbt.mockResolvedValue({
                    funded_psbt: NESTED,
                    locked_utxos: LOCKED
                });
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                await flush();

                expect(signPsbt).toHaveBeenCalledWith({ funded_psbt: NESTED });
                expect(store.channelSuccess).toBe(true);
                expect(releaseOutput).not.toHaveBeenCalled();
            });
        });

        it('still ends the open when a release fails', async () => {
            openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
            failStep('psbt_verify', new Error('psbt invalid'));
            releaseOutput.mockRejectedValue(new Error('offline'));
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            await flush();

            expect(store.errorMsgChannel).toBe('psbt invalid');
            expect(store.syncOpensInFlight).toBe(0);
        });
    });

    // lnd publishes a batch once the final channel's peer signs, so every
    // earlier channel must report chan_pending before psbt_finalize (#5240)
    describe('a batch waiting for its earlier channels to be pending', () => {
        const PENDING_TIMEOUT_MS = 60000;
        const LOCKED = [
            { id: 'lock-id', outpoint: { txid_str: 'aa', output_index: 0 } }
        ];
        const released = () =>
            releaseOutput.mock.calls.map(([request]: any) => request);
        const cancels = () =>
            fundingSteps()
                .filter((step: any) => step.shim_cancel)
                .map((step: any) => step.shim_cancel.pending_chan_id);
        const psbtSteps = () =>
            fundingSteps().filter((step: any) => !step.shim_cancel);
        const finalizes = () =>
            fundingSteps().filter((step: any) => step.psbt_finalize);
        const withPending = (
            pending_chan_id: string,
            chanPending: Promise<any> | undefined
        ) => ({ ...psbtFund(pending_chan_id), chanPending });
        const abandonedFor = () =>
            (getFundingOutpoints as jest.Mock).mock.calls.map(
                ([, addresses]: any) => addresses
            );
        const startBatch = (
            pendingA: Promise<any> | undefined,
            pendingB: Promise<any> | undefined
        ) => {
            openChannelStream
                .mockResolvedValueOnce(withPending('chan-a', pendingA))
                .mockResolvedValueOnce(withPending('chan-b', pendingB))
                .mockResolvedValueOnce(psbtFund('chan-c'));
            const store = makeStore();
            enterScreen(store);
            openBatchOf3(store);
            return store;
        };

        beforeEach(() => {
            fundPsbt.mockResolvedValue({
                funded_psbt: PSBT,
                locked_utxos: LOCKED
            });
            (getFundingOutpoints as jest.Mock).mockReturnValue([
                { funding_txid_str: 'unsigned-txid', output_index: 0 }
            ]);
        });

        it('finalizes the final channel only after every earlier one is pending', async () => {
            const pendingB = held();
            const store = startBatch(Promise.resolve({}), pendingB.promise);
            await flush();

            // A and B are verified, but B's peer has not signed yet
            expect(psbtSteps()).toEqual([
                {
                    psbt_verify: {
                        funded_psbt: PSBT,
                        pending_chan_id: 'chan-a',
                        skip_finalize: true
                    }
                },
                {
                    psbt_verify: {
                        funded_psbt: PSBT,
                        pending_chan_id: 'chan-b',
                        skip_finalize: true
                    }
                }
            ]);
            expect(store.openingChannel).toBe(true);
            expect(store.syncOpensInFlight).toBe(1);

            pendingB.resolve({});
            await flush();
            expect(finalizes()).toEqual([
                {
                    psbt_finalize: {
                        signed_psbt: PSBT,
                        pending_chan_id: 'chan-c'
                    }
                }
            ]);
            expect(cancels()).toEqual([]);
            expect(releaseOutput).not.toHaveBeenCalled();
            expect(abandonChannel).not.toHaveBeenCalled();
            expect(store.channelSuccess).toBe(true);
            expect(store.syncOpensInFlight).toBe(0);
        });

        it("does not wait on the final channel's own chan_pending", async () => {
            // the final channel turns pending only after its
            // psbt_finalize, so waiting on it would stall every batch
            openChannelStream
                .mockResolvedValueOnce(psbtFund('chan-a'))
                .mockResolvedValueOnce(psbtFund('chan-b'))
                .mockResolvedValueOnce(withPending('chan-c', never()));
            const store = makeStore();
            enterScreen(store);
            openBatchOf3(store);
            await flush();

            expect(finalizes()).toEqual([
                {
                    psbt_finalize: {
                        signed_psbt: PSBT,
                        pending_chan_id: 'chan-c'
                    }
                }
            ]);
            expect(store.channelSuccess).toBe(true);
            expect(store.syncOpensInFlight).toBe(0);
        });

        it('publishes nothing when an earlier peer fails after its psbt_verify', async () => {
            const pendingB = held();
            const store = startBatch(Promise.resolve({}), pendingB.promise);
            await flush();

            pendingB.reject(new Error('remote canceled funding'));
            await flush();
            expect(finalizes()).toEqual([]);
            // the final channel is not verified either
            expect(psbtSteps()).toHaveLength(2);
            // the leases go back, the shims are cancelled and the
            // verified channels are abandoned
            expect(released()).toEqual(LOCKED);
            expect(new Set(cancels())).toEqual(
                new Set(['chan-a', 'chan-b', 'chan-c'])
            );
            expect(abandonedFor()).toEqual([['bc1qchan-a', 'bc1qchan-b']]);
            expect(store.errorOpenChannel).toBe(true);
            expect(store.errorMsgChannel).toBe('remote canceled funding');
            expect(store.channelSuccess).toBe(false);
            expect(store.syncOpensInFlight).toBe(0);
        });

        it('waits for the other earlier channels to settle before abandoning', async () => {
            const pendingB = held();
            const store = startBatch(
                Promise.reject(new Error('peer a went away')),
                pendingB.promise
            );
            await flush();

            // B's peer may still sign, and lnd can only abandon a channel
            // it has recorded
            expect(abandonChannel).not.toHaveBeenCalled();
            expect(releaseOutput).not.toHaveBeenCalled();
            expect(store.syncOpensInFlight).toBe(1);

            pendingB.resolve({});
            await flush();
            expect(finalizes()).toEqual([]);
            expect(abandonedFor()).toEqual([['bc1qchan-a', 'bc1qchan-b']]);
            expect(store.errorMsgChannel).toBe('peer a went away');
            expect(store.syncOpensInFlight).toBe(0);
        });

        it('shows the error of the earlier peer that failed first', async () => {
            const pendingA = held();
            const pendingB = held();
            const store = startBatch(pendingA.promise, pendingB.promise);
            await flush();

            // B fails before A, so the batch order does not decide it
            pendingB.reject(new Error('peer b went away'));
            await flush();
            expect(abandonChannel).not.toHaveBeenCalled();

            pendingA.reject(new Error('peer a went away'));
            await flush();
            expect(finalizes()).toEqual([]);
            expect(abandonedFor()).toEqual([['bc1qchan-a', 'bc1qchan-b']]);
            expect(store.errorMsgChannel).toBe('peer b went away');
            expect(store.syncOpensInFlight).toBe(0);
        });

        it('shows batchNotPending for an earlier peer that fails without an error', async () => {
            const store = startBatch(
                Promise.reject(undefined),
                Promise.resolve({})
            );
            await flush();

            expect(finalizes()).toEqual([]);
            expect(abandonedFor()).toEqual([['bc1qchan-a', 'bc1qchan-b']]);
            expect(store.errorOpenChannel).toBe(true);
            expect(store.errorMsgChannel).toBe(
                'stores.ChannelsStore.batchNotPending'
            );
        });

        it('gives up after the timeout and abandons a channel that turns pending later', async () => {
            const pendingB = held();
            const store = startBatch(Promise.resolve({}), pendingB.promise);
            await flush();

            await jest.advanceTimersByTimeAsync(PENDING_TIMEOUT_MS - 1);
            await flush();
            expect(releaseOutput).not.toHaveBeenCalled();
            expect(abandonChannel).not.toHaveBeenCalled();
            expect(store.errorOpenChannel).toBe(false);
            expect(store.syncOpensInFlight).toBe(1);

            await jest.advanceTimersByTimeAsync(1);
            await flush();
            expect(finalizes()).toEqual([]);
            expect(released()).toEqual(LOCKED);
            expect(abandonedFor()).toEqual([['bc1qchan-a', 'bc1qchan-b']]);
            expect(store.errorMsgChannel).toBe(
                'stores.ChannelsStore.batchNotPending'
            );
            expect(store.syncOpensInFlight).toBe(0);

            pendingB.resolve({});
            await flush();
            expect(finalizes()).toEqual([]);
            expect(abandonedFor()).toEqual([
                ['bc1qchan-a', 'bc1qchan-b'],
                ['bc1qchan-b']
            ]);
        });

        it("shows an earlier peer's error when another channel is not pending at the timeout", async () => {
            const pendingB = held();
            const store = startBatch(
                Promise.reject(new Error('peer a went away')),
                pendingB.promise
            );
            await flush();
            expect(store.syncOpensInFlight).toBe(1);

            await jest.advanceTimersByTimeAsync(PENDING_TIMEOUT_MS);
            await flush();
            expect(finalizes()).toEqual([]);
            expect(released()).toEqual(LOCKED);
            expect(abandonedFor()).toEqual([['bc1qchan-a', 'bc1qchan-b']]);
            expect(store.errorMsgChannel).toBe('peer a went away');
            expect(store.syncOpensInFlight).toBe(0);

            // B is still abandoned when it turns pending later
            pendingB.resolve({});
            await flush();
            expect(finalizes()).toEqual([]);
            expect(abandonedFor()).toEqual([
                ['bc1qchan-a', 'bc1qchan-b'],
                ['bc1qchan-b']
            ]);
        });

        describe('when a later earlier channel fails its psbt_verify', () => {
            const failVerify = (pending_chan_id: string) =>
                fundingStateStep.mockImplementation(async (step: any) => {
                    if (step.psbt_verify?.pending_chan_id === pending_chan_id)
                        throw new Error(`${pending_chan_id} psbt invalid`);
                    return {};
                });

            it('waits for the channels verified before it to be pending before abandoning', async () => {
                failVerify('chan-b');
                const pendingA = held();
                const store = startBatch(pendingA.promise, never());
                await flush();

                // A's peer may still sign, and lnd can only abandon a
                // channel it has recorded
                expect(abandonChannel).not.toHaveBeenCalled();
                expect(releaseOutput).not.toHaveBeenCalled();
                expect(cancels()).toEqual([]);
                expect(store.errorOpenChannel).toBe(false);
                expect(store.syncOpensInFlight).toBe(1);

                pendingA.resolve({});
                await flush();
                expect(finalizes()).toEqual([]);
                expect(released()).toEqual(LOCKED);
                expect(new Set(cancels())).toEqual(
                    new Set(['chan-a', 'chan-b', 'chan-c'])
                );
                expect(abandonedFor()).toEqual([['bc1qchan-a']]);
                expect(store.errorOpenChannel).toBe(true);
                expect(store.errorMsgChannel).toBe('chan-b psbt invalid');
                expect(store.syncOpensInFlight).toBe(0);
            });

            it('abandons a verified channel that turns pending after the timeout', async () => {
                failVerify('chan-b');
                const pendingA = held();
                const store = startBatch(pendingA.promise, never());
                await flush();

                await jest.advanceTimersByTimeAsync(PENDING_TIMEOUT_MS);
                await flush();
                expect(finalizes()).toEqual([]);
                expect(released()).toEqual(LOCKED);
                expect(abandonedFor()).toEqual([['bc1qchan-a']]);
                // the failed verify says more than the timeout
                expect(store.errorMsgChannel).toBe('chan-b psbt invalid');
                expect(store.syncOpensInFlight).toBe(0);

                pendingA.resolve({});
                await flush();
                expect(finalizes()).toEqual([]);
                expect(abandonedFor()).toEqual([
                    ['bc1qchan-a'],
                    ['bc1qchan-a']
                ]);
            });

            it('does not wait on the channel whose psbt_verify failed', async () => {
                // A was never verified, so its stream settles only once
                // abandon() cancels its shim
                failVerify('chan-a');
                const store = startBatch(never(), never());
                await flush();

                expect(abandonChannel).not.toHaveBeenCalled();
                expect(released()).toEqual(LOCKED);
                expect(new Set(cancels())).toEqual(
                    new Set(['chan-a', 'chan-b', 'chan-c'])
                );
                expect(store.errorMsgChannel).toBe('chan-a psbt invalid');
                expect(store.syncOpensInFlight).toBe(0);
            });
        });

        it('publishes nothing when the backend cannot report chan_pending', async () => {
            const store = startBatch(Promise.resolve({}), undefined);
            await flush();

            expect(finalizes()).toEqual([]);
            expect(released()).toEqual(LOCKED);
            expect(store.errorMsgChannel).toBe(
                'stores.ChannelsStore.batchNotPending'
            );
            expect(store.syncOpensInFlight).toBe(0);
        });

        it('waits for the first channel of a two-channel batch', async () => {
            const pendingA = held();
            openChannelStream
                .mockResolvedValueOnce(withPending('chan-a', pendingA.promise))
                .mockResolvedValueOnce(psbtFund('chan-b'));
            const store = makeStore();
            enterScreen(store);
            (store as any).openChannel(
                new OpenChannelRequest({
                    node_pubkey_string: '02peer',
                    local_funding_amount: '100000',
                    sat_per_vbyte: '2',
                    account: 'default',
                    additionalChannels: [
                        { node_pubkey_string: '02b', satAmount: '50000' }
                    ]
                })
            );
            await flush();
            expect(finalizes()).toEqual([]);

            pendingA.resolve({});
            await flush();
            expect(finalizes()).toEqual([
                {
                    psbt_finalize: {
                        signed_psbt: PSBT,
                        pending_chan_id: 'chan-b'
                    }
                }
            ]);
            expect(store.channelSuccess).toBe(true);
        });

        it('does not wait on a single PSBT-funded open', async () => {
            openChannelStream.mockResolvedValueOnce(
                withPending('chan-1', new Promise<any>(() => undefined))
            );
            const store = makeStore();
            enterScreen(store);
            openStreamed(store);
            await flush();

            expect(finalizes()).toHaveLength(1);
            expect(store.channelSuccess).toBe(true);
        });
    });

    describe('a silent connectPeer', () => {
        // the LSP connects ZEUS makes on its own (LSPStore info refresh,
        // the LSP invoice in InvoicesStore, the LSPS1 screen)
        const lspConnect = (store: ChannelsStore) =>
            store.connectPeer(
                {
                    node_pubkey_string: '03lsp',
                    host: 'lsp.example.com:9735',
                    local_funding_amount: ''
                } as any,
                false,
                true,
                true
            );

        const userConnect = (store: ChannelsStore, connectPeerOnly = false) =>
            store.connectPeer(
                new OpenChannelRequest({
                    node_pubkey_string: '02peer',
                    host: 'peer.example.com:9735',
                    local_funding_amount: '100000',
                    sat_per_vbyte: '2',
                    account: 'default'
                }),
                false,
                connectPeerOnly
            );

        const openState = (store: ChannelsStore) => ({
            channelSuccess: store.channelSuccess,
            openingChannel: store.openingChannel,
            errorOpenChannel: store.errorOpenChannel,
            errorMsgChannel: store.errorMsgChannel,
            funding_txid_str: store.funding_txid_str,
            output_index: store.output_index,
            funded_psbt: store.funded_psbt,
            pending_chan_ids: [...store.pending_chan_ids],
            channelRequest: store.channelRequest,
            peerSuccess: store.peerSuccess,
            connectingToPeer: store.connectingToPeer,
            errorPeerConnect: store.errorPeerConnect,
            errorMsgPeer: store.errorMsgPeer
        });

        const lspAnswers: Array<[string, () => void]> = [
            ['connects', () => connectPeer.mockResolvedValueOnce({})],
            [
                'fails',
                () =>
                    connectPeer.mockRejectedValueOnce(
                        new Error('peer is not online')
                    )
            ]
        ];

        it.each(lspAnswers)(
            "lets the user's channel open when a silent connect %s during the user's connect",
            async (_, lspAnswer) => {
                const user = held();
                connectPeer.mockReturnValueOnce(user.promise);
                const store = makeStore();
                enterScreen(store);
                const connecting = userConnect(store);
                await flush();

                lspAnswer();
                await lspConnect(store).catch(() => undefined);
                expect(store.connectingToPeer).toBe(true);

                user.resolve({});
                await connecting;
                await flush();

                expect(openChannelSync).toHaveBeenCalledTimes(1);
                expect(
                    openChannelSync.mock.calls[0][0].node_pubkey_string
                ).toBe('02peer');
                expect(store.openingChannel).toBe(true);
            }
        );

        it.each(lspAnswers)(
            'keeps an open running when a silent connect %s',
            async (_, lspAnswer) => {
                const first = held();
                openChannelSync.mockReturnValueOnce(first.promise);
                const store = makeStore();
                enterScreen(store);
                open(store);

                lspAnswer();
                await lspConnect(store).catch(() => undefined);
                // submit stays disabled while the open runs
                expect(store.openingChannel).toBe(true);

                first.resolve({ funding_txid_str: 'abc', output_index: 0 });
                await flush();

                expect(store.channelSuccess).toBe(true);
                expect(store.funding_txid_str).toBe('abc');
            }
        );

        it.each(lspAnswers)(
            "leaves an opened channel's state alone when a silent connect %s",
            async (_, lspAnswer) => {
                openChannelSync.mockResolvedValueOnce({
                    funding_txid_str: 'abc',
                    output_index: 0
                });
                const store = makeStore();
                enterScreen(store);
                open(store);
                await flush();
                expect(store.channelSuccess).toBe(true);
                const before = openState(store);

                lspAnswer();
                await lspConnect(store).catch(() => undefined);

                expect(openState(store)).toEqual(before);
            }
        );

        it.each(lspAnswers)(
            'leaves a PSBT handed to the user alone when a silent connect %s',
            async (_, lspAnswer) => {
                openChannelStream.mockResolvedValueOnce(psbtFund('chan-1'));
                signPsbt.mockRejectedValue(new Error('no keys'));
                fundingStateStep.mockImplementation(async (step: any) =>
                    step.psbt_finalize ? { publish_error: 'not signed' } : {}
                );
                const store = makeStore();
                enterScreen(store);
                openStreamed(store);
                await flush();
                expect(store.funded_psbt).toBe(PSBT);
                expect(store.pending_chan_ids).toEqual(['chan-1']);
                const before = openState(store);

                lspAnswer();
                await lspConnect(store).catch(() => undefined);

                expect(openState(store)).toEqual(before);
            }
        );

        it.each(lspAnswers)(
            "leaves the user's peer error alone when a silent connect %s",
            async (_, lspAnswer) => {
                connectPeer.mockRejectedValueOnce(
                    new Error('connection refused')
                );
                const store = makeStore();
                enterScreen(store);
                await userConnect(store, true).catch(() => undefined);
                expect(store.errorMsgPeer).toBe('connection refused');
                const before = openState(store);

                lspAnswer();
                await lspConnect(store).catch(() => undefined);

                expect(openState(store)).toEqual(before);
            }
        );

        it("rejects a failed silent connect with its own error, not the form's", async () => {
            connectPeer.mockRejectedValueOnce(new Error('connection refused'));
            const store = makeStore();
            enterScreen(store);
            await userConnect(store, true).catch(() => undefined);
            expect(store.errorMsgPeer).toBe('connection refused');

            connectPeer.mockRejectedValueOnce(new Error('peer is not online'));
            await expect(lspConnect(store)).rejects.toBe('peer is not online');
            expect(store.errorMsgPeer).toBe('connection refused');
        });

        it('rejects a failed silent connect with its error on a fresh form', async () => {
            const store = makeStore();
            enterScreen(store);

            connectPeer.mockRejectedValueOnce(new Error('peer is not online'));
            await expect(lspConnect(store)).rejects.toBe('peer is not online');
            expect(store.errorMsgPeer).toBeNull();
        });

        it("still resets an opened channel's state for the user's own connect", async () => {
            openChannelSync.mockResolvedValueOnce({
                funding_txid_str: 'abc',
                output_index: 0
            });
            connectPeer.mockResolvedValueOnce({});
            const store = makeStore();
            enterScreen(store);
            open(store);
            await flush();
            expect(store.channelSuccess).toBe(true);

            await userConnect(store, true);

            expect(store.channelSuccess).toBe(false);
            expect(store.funding_txid_str).toBe(null);
            expect(store.peerSuccess).toBe(true);
        });

        it("still drops an open's result after the user's own connect", async () => {
            const first = held();
            openChannelSync.mockReturnValueOnce(first.promise);
            connectPeer.mockResolvedValueOnce({});
            const store = makeStore();
            enterScreen(store);
            open(store);

            await userConnect(store, true);
            first.resolve({ funding_txid_str: 'abc', output_index: 0 });
            await flush();

            expect(store.channelSuccess).toBe(false);
            expect(store.funding_txid_str).toBe(null);
        });
    });
});
