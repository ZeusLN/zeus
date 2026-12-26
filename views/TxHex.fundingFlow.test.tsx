jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ ButtonGroup: 'ButtonGroup' }));
jest.mock('../components/Amount', () => 'Amount');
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
jest.mock('../utils/PrivacyUtils', () => ({ __esModule: true, default: {} }));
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
    supportsAnnouncedChannels: jest.fn(() => true),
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

import TxHex from './TxHex';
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

const psbtSpending = (inputs: Array<{ txid: string; vout: number }>) => {
    const psbt = new bitcoin.Psbt();
    inputs.forEach(({ txid, vout }) =>
        psbt.addInput({
            hash: txid,
            index: vout,
            witnessUtxo: { script: P2WPKH, value: 100000 }
        })
    );
    FUNDING_OUTPUTS.forEach((output) => psbt.addOutput(output));
    return psbt.toBase64();
};

const txSpending = (
    inputs: Array<{ txid: string; vout: number }>,
    outputs = FUNDING_OUTPUTS
) => {
    const tx = new bitcoin.Transaction();
    inputs.forEach(({ txid, vout }, index) => {
        tx.addInput(Buffer.from(txid, 'hex').reverse(), vout);
        // a signature and public key, as an external signer adds them for
        // a P2WPKH input, so the transaction is serialized with witnesses
        tx.setWitness(index, [Buffer.alloc(71, 1), Buffer.alloc(33, 2)]);
    });
    outputs.forEach(({ script, value }) => tx.addOutput(script, value));
    return tx.toHex();
};

// the PSBT LND funded for the channel, and the raw transaction the user
// signed from it
const FUNDED_PSBT = psbtSpending(FUNDING_INPUTS);
const FUNDING_TX = txSpending(FUNDING_INPUTS);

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

// LND answers a psbt_finalize with the signed transaction with `finalize`,
// whichever pending channel it names, and fails its own attempt to finalize
// a channel whose PSBT is not signed
const lndFinalizes = (finalize: () => Promise<any>, signed = FUNDING_TX) =>
    jest
        .mocked(BackendUtils.fundingStateStep)
        .mockImplementation((step: any) => {
            if (!step.psbt_finalize) return Promise.resolve({});
            if (step.psbt_finalize.final_raw_tx === signed) {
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

const FINALIZE_FLOW = 'views.TxHex.finalizeFlowAndBroadcast';
const BROADCAST = 'views.TxHex.broadcast';
// shown for a transaction that funds no pending channel
const NO_CHANNEL_WARNING = 'views.TxHex.channelWarning';

// The TxHex screen hands a raw transaction that funds the pending channel
// back to LND's funding flow and broadcasts any other transaction itself.
// Broadcasting a funding transaction outside the flow can strand the funds
// in the 2-of-2 output.
describe('TxHex screen with a channel waiting for its signed transaction', () => {
    let channelsStore: ChannelsStore;
    let transactionsStore: TransactionsStore;
    let navigation: { navigate: jest.Mock; popTo: jest.Mock };
    let broadcast: jest.SpyInstance;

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
        // the PSBT handed to the user is recorded, so the signed
        // transaction matches
        expect(channelsStore.pendingChanIdsFor({ txHex: FUNDING_TX })).toEqual([
            CHAN_1
        ]);

        broadcast = jest.spyOn(transactionsStore, 'broadcast');
    });

    // LND publishes a funding transaction when it finalizes it, so the
    // screen must not broadcast it as well
    const expectNoBroadcastByScreen = () => {
        expect(broadcast).not.toHaveBeenCalled();
        expect(BackendUtils.publishTransaction).not.toHaveBeenCalled();
    };

    const screenFor = (txHex: string) => {
        const view = new TxHex({
            navigation,
            ChannelsStore: channelsStore,
            NodeInfoStore: { testnet: false },
            SettingsStore: { implementation: 'lnd' },
            TransactionsStore: transactionsStore,
            route: { params: { txHex } }
        } as unknown as React.ComponentProps<typeof TxHex>);
        const find = (predicate: (node: any) => boolean) =>
            findAll(view.render(), predicate);
        const buttonTitles = () =>
            find((node) => node.type === 'Button').map(
                (node) => node.props.title
            );
        return {
            buttonTitles,
            warnings: () =>
                find((node) => node.type === 'WarningMessage').map(
                    (node) => node.props.message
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
            press: async (title: string) => {
                const buttons = find(
                    (node) =>
                        node.type === 'Button' && node.props.title === title
                );
                expect(buttons).toHaveLength(1);
                await buttons[0].props.onPress();
                await flushPromises();
            }
        };
    };

    const psbtFinalizeCalls = () =>
        jest
            .mocked(BackendUtils.fundingStateStep)
            .mock.calls.filter(([step]: any) => step.psbt_finalize);

    it('shows the channel ID and offers the funding flow for the signed funding transaction', () => {
        const screen = screenFor(FUNDING_TX);

        expect(screen.shownChannelIds()).toEqual(['01'.repeat(32)]);
        expect(screen.buttonTitles()).toContain(FINALIZE_FLOW);
        expect(screen.buttonTitles()).not.toContain(BROADCAST);
        expect(screen.warnings()).toEqual([]);
    });

    it.each([
        ['spends other inputs', txSpending(OTHER_INPUTS)],
        [
            'spends the funding inputs to other outputs',
            txSpending(FUNDING_INPUTS, SEND_OUTPUTS)
        ]
    ])(
        'broadcasts a transaction that %s itself, with the no-channel warning',
        async (_, txHex) => {
            broadcast.mockResolvedValue(undefined);
            const screen = screenFor(txHex);
            const channelFinalizesBefore = psbtFinalizeCalls().length;

            expect(screen.shownChannelIds()).toEqual([]);
            expect(screen.warnings()).toEqual([NO_CHANNEL_WARNING]);
            expect(screen.buttonTitles()).not.toContain(FINALIZE_FLOW);

            await screen.press(BROADCAST);

            expect(broadcast).toHaveBeenCalledTimes(1);
            expect(broadcast).toHaveBeenCalledWith(txHex);
            expect(psbtFinalizeCalls()).toHaveLength(channelFinalizesBefore);
            expect(channelsStore.pending_chan_ids).toEqual([CHAN_1]);
        }
    );

    it('offers no broadcast button while a broadcast is in progress', () => {
        transactionsStore.loading = true;
        const screen = screenFor(FUNDING_TX);

        expect(screen.buttonTitles()).not.toContain(FINALIZE_FLOW);
        expect(screen.buttonTitles()).not.toContain(BROADCAST);
        expect(screen.loadingIndicators()).toHaveLength(1);
    });

    it('keeps the channel when LND reports a publish error, so the transaction can go to the funding flow again', async () => {
        lndFinalizes(() =>
            Promise.resolve({ publish_error: 'insufficient fee' })
        );
        const screen = screenFor(FUNDING_TX);

        await screen.press(FINALIZE_FLOW);

        expect(psbtFinalizeCalls().at(-1)).toEqual([
            {
                psbt_finalize: {
                    final_raw_tx: FUNDING_TX,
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
        expectNoBroadcastByScreen();

        // back on the screen, the transaction still funds the channel
        const retry = screenFor(FUNDING_TX);
        expect(retry.buttonTitles()).toContain(FINALIZE_FLOW);
        const finalizeCalls = psbtFinalizeCalls().length;
        await retry.press(FINALIZE_FLOW);
        expect(psbtFinalizeCalls()).toHaveLength(finalizeCalls + 1);
        expectNoBroadcastByScreen();
    });

    it('ends the funding flow once LND has finalized the transaction', async () => {
        const screen = screenFor(FUNDING_TX);

        await screen.press(FINALIZE_FLOW);

        expect(navigation.navigate).toHaveBeenCalledWith('SendingOnChain');
        expect(transactionsStore.publishSuccess).toBe(true);
        expect(channelsStore.pending_chan_ids).toEqual([]);
        expectNoBroadcastByScreen();
        // the published transaction no longer funds a pending channel
        expect(screenFor(FUNDING_TX).shownChannelIds()).toEqual([]);
    });

    it('sends the signed transaction of a batch open to the last channel of the batch', async () => {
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

        const signed = txSpending(BATCH_INPUTS);
        lndFinalizes(() => Promise.resolve({}), signed);
        const screen = screenFor(signed);
        expect(screen.shownChannelIds()).toEqual([
            '02'.repeat(32),
            '03'.repeat(32)
        ]);
        expect(screen.buttonTitles()).toContain(FINALIZE_FLOW);
        expect(screen.buttonTitles()).not.toContain(BROADCAST);

        await screen.press(FINALIZE_FLOW);

        // LND finalizes the whole batch through its last channel
        expect(psbtFinalizeCalls().at(-1)).toEqual([
            {
                psbt_finalize: {
                    final_raw_tx: signed,
                    pending_chan_id: CHAN_3
                }
            }
        ]);
        expect(transactionsStore.publishSuccess).toBe(true);
        expect(channelsStore.pending_chan_ids).toEqual([]);
        expectNoBroadcastByScreen();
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
        const screen = screenFor(FUNDING_TX);

        const pressed = screen.press(FINALIZE_FLOW);
        await flushPromises();
        await openChannelForSigner(
            channelsStore,
            CHAN_2,
            psbtSpending(OTHER_INPUTS)
        );
        expect(channelsStore.pending_chan_ids).toEqual([CHAN_2]);

        finalized({});
        await pressed;

        expect(channelsStore.pending_chan_ids).toEqual([CHAN_2]);
        // the result belongs to the older open, not to the one on screen now
        expect(navigation.navigate).not.toHaveBeenCalled();
        expectNoBroadcastByScreen();
        warn.mockRestore();
    });
});
