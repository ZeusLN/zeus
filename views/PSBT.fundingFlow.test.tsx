jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ ButtonGroup: 'ButtonGroup' }));
jest.mock('../components/AnimatedQRDisplay', () => 'AnimatedQRDisplay');
jest.mock('../components/Button', () => 'Button');
jest.mock('../components/Header', () => 'Header');
jest.mock('../components/KeyValue', () => 'KeyValue');
jest.mock('../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../components/Screen', () => 'Screen');
jest.mock('../components/SuccessErrorMessage', () => ({
    WarningMessage: 'WarningMessage'
}));
jest.mock('../utils/buttonGroupStyles', () => ({
    getButtonGroupStyles: () => ({})
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
// the real ChannelsStore and TransactionsStore, on a mocked backend
jest.mock('../stores/Stores', () => ({}));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('react-native-randombytes', () => ({
    randomBytes: () => Buffer.alloc(32)
}));
jest.mock('../stores/SettingsStore', () => ({}));
jest.mock('../stores/NodeInfoStore', () => ({}));
jest.mock('../stores/BalanceStore', () => ({}));
jest.mock('../stores/ModalStore', () => ({}));
jest.mock('../utils/BackendUtils', () => ({
    connectPeer: jest.fn(),
    openChannelStream: jest.fn(),
    fundPsbt: jest.fn(),
    signPsbt: jest.fn(),
    fundingStateStep: jest.fn(),
    publishTransaction: jest.fn(),
    // so a stray broadcast reaches publishTransaction instead of throwing
    getClass: () => ({ publishTransaction: true }),
    isLNDBased: () => true
}));
jest.mock('../utils/GraphSyncUtils', () => ({
    checkGraphSyncBeforePayment: jest.fn(() => true)
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/ErrorUtils', () => ({
    errorToUserFriendly: (e: any) => String(e)
}));
jest.mock('../utils/UrlUtils', () => ({
    __esModule: true,
    default: {}
}));

import * as React from 'react';
import { Text } from 'react-native';

import PSBT from './PSBT';
import ChannelsStore from '../stores/ChannelsStore';
import TransactionsStore from '../stores/TransactionsStore';
import BackendUtils from '../utils/BackendUtils';

const bitcoin = require('bitcoinjs-lib');

// pending channel IDs as LND's REST API returns them, in base64
const CHAN_1 = Buffer.alloc(32, 1).toString('base64');
const CHAN_2 = Buffer.alloc(32, 2).toString('base64');
const CHAN_3 = Buffer.alloc(32, 3).toString('base64');

const P2WPKH = Buffer.from(`0014${'11'.repeat(20)}`, 'hex');
const FUNDING_INPUTS = [
    { txid: 'aa'.repeat(32), vout: 1 },
    { txid: 'bb'.repeat(32), vout: 0 }
];
const OTHER_INPUTS = [{ txid: 'cc'.repeat(32), vout: 0 }];
const BATCH_INPUTS = [{ txid: 'dd'.repeat(32), vout: 0 }];
// the channel's 2-of-2 output, then the change
const FUNDING_OUTPUTS = [
    { script: Buffer.from(`0020${'22'.repeat(32)}`, 'hex'), value: 100000 },
    { script: P2WPKH, value: 49000 }
];
// a send that spends the funding inputs to another address
const SEND_OUTPUTS = [
    { script: Buffer.from(`0014${'33'.repeat(20)}`, 'hex'), value: 149000 }
];

const psbtSpending = (
    inputs: Array<{ txid: string; vout: number }>,
    signed = false,
    outputs = FUNDING_OUTPUTS
) => {
    const psbt = new bitcoin.Psbt();
    inputs.forEach(({ txid, vout }, index) => {
        psbt.addInput({
            hash: txid,
            index: vout,
            witnessUtxo: { script: P2WPKH, value: 100000 }
        });
        if (signed) {
            psbt.updateInput(index, {
                finalScriptWitness: Buffer.from('00', 'hex')
            });
        }
    });
    outputs.forEach((output) => psbt.addOutput(output));
    return psbt.toBase64();
};

// the PSBT LND funded for the channel, and the one the user signed
const FUNDED_PSBT = psbtSpending(FUNDING_INPUTS);
const SIGNED_PSBT = psbtSpending(FUNDING_INPUTS, true);

const flushPromises = () => new Promise(setImmediate);

const openRequest = {
    node_pubkey_string:
        '03cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd',
    host: '203.0.113.7:9735',
    local_funding_amount: '100000',
    sat_per_vbyte: '2',
    account: 'signer'
} as any;

// LND funds a PSBT for the channel but cannot sign for the imported
// account, so the PSBT is left for the user to sign on an external signer
const openChannelForSigner = async (
    channelsStore: ChannelsStore,
    pending_chan_id: string,
    funded_psbt: string
) => {
    jest.mocked(BackendUtils.openChannelStream).mockResolvedValue({
        result: {
            pending_chan_id,
            psbt_fund: { funding_address: 'bc1qfunding', funding_amount: 1 }
        }
    });
    jest.mocked(BackendUtils.fundPsbt).mockResolvedValue({ funded_psbt });
    await channelsStore.connectPeer(openRequest);
    await flushPromises();
};

// LND answers a psbt_finalize with the signed PSBT with `finalize`,
// whichever pending channel it names, and fails its own attempt to finalize
// a channel whose PSBT is not signed
const lndFinalizes = (finalize: () => Promise<any>, signed = SIGNED_PSBT) =>
    jest
        .mocked(BackendUtils.fundingStateStep)
        .mockImplementation((step: any) => {
            if (!step.psbt_finalize) return Promise.resolve({});
            if (step.psbt_finalize.signed_psbt === signed) {
                return finalize();
            }
            return Promise.reject(new Error('not signed'));
        });

const childrenOf = (element: any): any[] =>
    React.Children.toArray(element?.props?.children);

const findAll = (node: any, predicate: (node: any) => boolean): any[] => {
    if (!React.isValidElement(node)) return [];
    const matches = predicate(node) ? [node] : [];
    return matches.concat(
        ...childrenOf(node).map((child) => findAll(child, predicate))
    );
};

const FINALIZE = 'views.PSBT.finalizePsbtAndBroadcast';

// The PSBT screen hands a PSBT that funds the pending channel back to LND's
// funding flow and publishes any other PSBT itself. Broadcasting a funding
// transaction outside the flow can strand the funds in the 2-of-2 output.
describe('PSBT screen with a channel waiting for its signed PSBT', () => {
    let channelsStore: ChannelsStore;
    let transactionsStore: TransactionsStore;
    let navigation: { navigate: jest.Mock; popTo: jest.Mock };
    let broadcast: jest.SpyInstance;
    let finalizePsbtAndBroadcast: jest.SpyInstance;

    beforeEach(async () => {
        jest.clearAllMocks();
        jest.mocked(BackendUtils.connectPeer).mockResolvedValue({});
        jest.mocked(BackendUtils.signPsbt).mockResolvedValue({});
        jest.mocked(BackendUtils.publishTransaction).mockResolvedValue({});
        lndFinalizes(() => Promise.resolve({}));

        channelsStore = new ChannelsStore(
            { implementation: 'lnd' } as any,
            {} as any
        );
        transactionsStore = new TransactionsStore(
            { implementation: 'lnd', settings: {} } as any,
            {} as any,
            channelsStore,
            {} as any,
            {} as any
        );
        navigation = { navigate: jest.fn(), popTo: jest.fn() };

        await openChannelForSigner(channelsStore, CHAN_1, FUNDED_PSBT);
        expect(channelsStore.pending_chan_ids).toEqual([CHAN_1]);
        // the PSBT handed to the user is recorded, so the signed one matches
        expect(channelsStore.pendingChanIdsFor({ psbt: SIGNED_PSBT })).toEqual([
            CHAN_1
        ]);

        broadcast = jest.spyOn(transactionsStore, 'broadcast');
        finalizePsbtAndBroadcast = jest.spyOn(
            transactionsStore,
            'finalizePsbtAndBroadcast'
        );
    });

    // LND publishes a funding transaction when it finalizes the PSBT, so the
    // screen must not publish it as well
    const expectNoPublishByScreen = () => {
        expect(finalizePsbtAndBroadcast).not.toHaveBeenCalled();
        expect(broadcast).not.toHaveBeenCalled();
        expect(BackendUtils.publishTransaction).not.toHaveBeenCalled();
    };

    const screenFor = (psbt: string) => {
        const view = new PSBT({
            navigation,
            ChannelsStore: channelsStore,
            NodeInfoStore: { testnet: false, regtest: false },
            TransactionsStore: transactionsStore,
            route: { params: { psbt } }
        } as unknown as React.ComponentProps<typeof PSBT>);
        const find = (predicate: (node: any) => boolean) =>
            findAll(view.render(), predicate);
        return {
            warnings: () =>
                find((node) => node.type === 'WarningMessage').map(
                    (node) => node.props.message
                ),
            finalizeButtons: () =>
                find(
                    (node) =>
                        node.type === 'Button' && node.props.title === FINALIZE
                ),
            loadingIndicators: () =>
                find((node) => node.type === 'LoadingIndicator'),
            // the pending channel IDs, in hex
            shownChannelIds: () =>
                find((node) => node.type === Text)
                    .map((node) => childrenOf(node).join(''))
                    // a batch's IDs are joined into one Text
                    .flatMap((text) => text.split(', '))
                    .filter((text) => /^[0-9a-f]{64}$/.test(text)),
            pressFinalize: async () => {
                const buttons = find(
                    (node) =>
                        node.type === 'Button' && node.props.title === FINALIZE
                );
                expect(buttons).toHaveLength(1);
                buttons[0].props.onPress();
                await flushPromises();
            }
        };
    };

    const psbtFinalizeCalls = () =>
        jest
            .mocked(BackendUtils.fundingStateStep)
            .mock.calls.filter(([step]: any) => step.psbt_finalize);

    it('shows the channel ID and the funding flow warning for the signed funding PSBT', () => {
        const screen = screenFor(SIGNED_PSBT);

        expect(screen.shownChannelIds()).toEqual(['01'.repeat(32)]);
        expect(screen.warnings()).toEqual(['views.PSBT.channelWarning']);
    });

    it.each([
        ['spends other inputs', psbtSpending(OTHER_INPUTS, true)],
        [
            'spends the funding inputs to other outputs',
            psbtSpending(FUNDING_INPUTS, true, SEND_OUTPUTS)
        ]
    ])(
        'publishes a PSBT that %s itself, with the external warning instead of the funding flow warning',
        async (_, psbt) => {
            finalizePsbtAndBroadcast.mockResolvedValue(undefined as any);
            const screen = screenFor(psbt);
            const channelFinalizesBefore = psbtFinalizeCalls().length;

            expect(screen.shownChannelIds()).toEqual([]);
            expect(screen.warnings()).toEqual(['views.TxHex.channelWarning']);

            await screen.pressFinalize();

            expect(finalizePsbtAndBroadcast).toHaveBeenCalledTimes(1);
            expect(finalizePsbtAndBroadcast).toHaveBeenCalledWith(psbt);
            expect(psbtFinalizeCalls()).toHaveLength(channelFinalizesBefore);
            expect(channelsStore.pending_chan_ids).toEqual([CHAN_1]);
        }
    );

    it('offers no finalize button while a broadcast is in progress', () => {
        transactionsStore.loading = true;
        const screen = screenFor(SIGNED_PSBT);

        expect(screen.finalizeButtons()).toHaveLength(0);
        expect(screen.loadingIndicators()).toHaveLength(1);
    });

    it('keeps the channel when LND reports a publish error, so the PSBT can go to the funding flow again', async () => {
        lndFinalizes(() =>
            Promise.resolve({ publish_error: 'insufficient fee' })
        );
        const screen = screenFor(SIGNED_PSBT);

        await screen.pressFinalize();

        expect(psbtFinalizeCalls().at(-1)).toEqual([
            {
                psbt_finalize: {
                    signed_psbt: SIGNED_PSBT,
                    pending_chan_id: CHAN_1
                }
            }
        ]);
        // SendingOnChain shows the error
        expect(navigation.navigate).toHaveBeenCalledWith('SendingOnChain');
        expect(transactionsStore.error).toBe(true);
        expect(transactionsStore.error_msg).toBe('insufficient fee');
        expect(transactionsStore.publishSuccess).toBe(false);
        expect(channelsStore.pending_chan_ids).toEqual([CHAN_1]);
        expectNoPublishByScreen();

        // back on the screen, the PSBT still funds the channel
        const retry = screenFor(SIGNED_PSBT);
        expect(retry.warnings()).toEqual(['views.PSBT.channelWarning']);
        const finalizeCalls = psbtFinalizeCalls().length;
        await retry.pressFinalize();
        expect(psbtFinalizeCalls()).toHaveLength(finalizeCalls + 1);
        expectNoPublishByScreen();
    });

    it('ends the funding flow once LND has finalized the PSBT', async () => {
        const screen = screenFor(SIGNED_PSBT);

        await screen.pressFinalize();

        expect(navigation.navigate).toHaveBeenCalledWith('SendingOnChain');
        expect(transactionsStore.publishSuccess).toBe(true);
        expect(channelsStore.pending_chan_ids).toEqual([]);
        expectNoPublishByScreen();
        // the published PSBT no longer funds a pending channel
        expect(screenFor(SIGNED_PSBT).shownChannelIds()).toEqual([]);
    });

    it('sends the signed PSBT of a batch open to the last channel of the batch', async () => {
        const batchIds = [CHAN_2, CHAN_3];
        let opened = 0;
        jest.mocked(BackendUtils.openChannelStream).mockImplementation(
            async () => {
                opened++;
                return {
                    result: {
                        pending_chan_id: batchIds[opened - 1],
                        psbt_fund: {
                            funding_address: `bc1qfunding${opened}`,
                            funding_amount: 1,
                            psbt: ''
                        }
                    },
                    // every channel before the last must reach chan_pending
                    chanPending: Promise.resolve()
                };
            }
        );
        jest.mocked(BackendUtils.fundPsbt).mockResolvedValue({
            funded_psbt: psbtSpending(BATCH_INPUTS)
        });
        await channelsStore.connectPeer({
            ...openRequest,
            additionalChannels: [
                {
                    node_pubkey_string: `02${'ef'.repeat(32)}`,
                    host: '203.0.113.8:9735',
                    satAmount: 100000
                }
            ]
        });
        await flushPromises();
        expect(channelsStore.pending_chan_ids).toEqual(batchIds);

        const signed = psbtSpending(BATCH_INPUTS, true);
        lndFinalizes(() => Promise.resolve({}), signed);
        const screen = screenFor(signed);
        expect(screen.shownChannelIds()).toEqual([
            '02'.repeat(32),
            '03'.repeat(32)
        ]);
        expect(screen.warnings()).toEqual(['views.PSBT.channelsWarning']);

        await screen.pressFinalize();

        // LND finalizes the whole batch through its last channel
        expect(psbtFinalizeCalls().at(-1)).toEqual([
            { psbt_finalize: { signed_psbt: signed, pending_chan_id: CHAN_3 } }
        ]);
        expect(transactionsStore.publishSuccess).toBe(true);
        expect(channelsStore.pending_chan_ids).toEqual([]);
        expectNoPublishByScreen();
    });

    it('keeps a channel opened while the finalize was pending', async () => {
        // a dropped result is logged
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        let finalized: (data: any) => void = () => {};
        lndFinalizes(
            () =>
                new Promise((resolve) => {
                    finalized = resolve;
                })
        );
        const screen = screenFor(SIGNED_PSBT);

        await screen.pressFinalize();
        await openChannelForSigner(
            channelsStore,
            CHAN_2,
            psbtSpending(OTHER_INPUTS)
        );
        expect(channelsStore.pending_chan_ids).toEqual([CHAN_2]);

        finalized({});
        await flushPromises();

        expect(channelsStore.pending_chan_ids).toEqual([CHAN_2]);
        // the result belongs to the older open, not to the one on screen now
        expect(navigation.navigate).not.toHaveBeenCalled();
        expectNoPublishByScreen();
        warn.mockRestore();
    });
});
