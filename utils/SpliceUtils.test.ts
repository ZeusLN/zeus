jest.mock('./LocaleUtils', () => ({
    localeString: (key: string, substitutions?: { [key: string]: any }) => {
        let text: string = require('../locales/en.json')[key];
        Object.keys(substitutions || {}).forEach((subKey) => {
            text = text.replace(
                `{{${subKey}}}`,
                String(substitutions![subKey])
            );
        });
        return text;
    }
}));

import {
    SPLICE_OUT_MIN_SATS,
    findListedChannel,
    formatSpliceConfirmations,
    getSpliceAmountError,
    getSpliceChannelError,
    getSpliceErrorMessage,
    getSpliceInAvailableSats,
    getSpliceOutAvailableSats
} from './SpliceUtils';

const en = require('../locales/en.json');

describe('SpliceUtils', () => {
    describe('formatSpliceConfirmations', () => {
        it('counts up to the lock depth and stops there', () => {
            expect(formatSpliceConfirmations({ current: 2, total: 6 })).toEqual(
                '2 / 6'
            );
            expect(formatSpliceConfirmations({ current: 9, total: 6 })).toEqual(
                '6 / 6'
            );
        });

        it('shows the count alone when the depth is unknown', () => {
            expect(formatSpliceConfirmations({ current: 2 })).toEqual('2');
        });
    });

    describe('getSpliceInAvailableSats', () => {
        it('keeps the anchor reserve out of the confirmed balance', () => {
            expect(getSpliceInAvailableSats(100000, 25000)).toEqual(75000);
        });

        it('is the full confirmed balance without anchor channels', () => {
            expect(getSpliceInAvailableSats(100000, 0)).toEqual(100000);
        });

        it('never goes below zero when the reserve exceeds the balance', () => {
            expect(getSpliceInAvailableSats(10000, 25000)).toEqual(0);
        });
    });

    describe('getSpliceOutAvailableSats', () => {
        it('rounds a fractional outbound capacity down', () => {
            expect(getSpliceOutAvailableSats('299999.999')).toEqual(299999);
        });

        it('accepts numbers', () => {
            expect(getSpliceOutAvailableSats(150000)).toEqual(150000);
        });

        it('treats a missing capacity as zero', () => {
            expect(getSpliceOutAvailableSats('')).toEqual(0);
            expect(getSpliceOutAvailableSats('0')).toEqual(0);
        });
    });

    describe('getSpliceAmountError', () => {
        it('rejects zero and non-numeric amounts', () => {
            const message = en['views.Splice.error.amountNotPositive'];
            expect(getSpliceAmountError('in', 0, 100000)).toEqual(message);
            expect(getSpliceAmountError('out', NaN, 100000)).toEqual(message);
            expect(getSpliceAmountError('out', -1, 100000)).toEqual(message);
        });

        it('rejects a splice-in above the available on-chain funds', () => {
            expect(getSpliceAmountError('in', 75001, 75000)).toEqual(
                en['views.Splice.error.insufficientOnchainFunds']
            );
        });

        it('rejects a splice-out above the channel balance', () => {
            expect(getSpliceAmountError('out', 300000, 299999)).toEqual(
                en['views.Splice.error.insufficientChannelBalance']
            );
        });

        it('accepts exactly the available amount', () => {
            expect(getSpliceAmountError('in', 75000, 75000)).toBeNull();
            expect(getSpliceAmountError('out', 299999, 299999)).toBeNull();
        });

        it('rejects a splice-out below the dust limit', () => {
            expect(
                getSpliceAmountError('out', SPLICE_OUT_MIN_SATS - 1, 100000)
            ).toEqual('Splice-out amount must be at least 546 sats');
            expect(
                getSpliceAmountError('out', SPLICE_OUT_MIN_SATS, 100000)
            ).toBeNull();
        });

        it('has no minimum for a splice-in', () => {
            expect(getSpliceAmountError('in', 1, 100000)).toBeNull();
        });
    });

    describe('getSpliceErrorMessage', () => {
        it('explains the generic splicing failure', () => {
            expect(getSpliceErrorMessage('Failed to splice channel.')).toEqual(
                en['views.Splice.error.spliceRefused']
            );
        });

        it('explains an unreachable peer', () => {
            expect(getSpliceErrorMessage('Network connection closed.')).toEqual(
                en['views.Splice.error.peerOffline']
            );
        });

        it('explains an invalid address', () => {
            expect(
                getSpliceErrorMessage('The given address is invalid.')
            ).toEqual(en['views.Splice.error.invalidAddress']);
        });

        it('explains insufficient on-chain funds', () => {
            expect(
                getSpliceErrorMessage(
                    'The available funds are insufficient to complete the given operation.'
                )
            ).toEqual(en['views.Splice.error.insufficientOnchainFunds']);
        });

        it('recognises a node error inside a longer message', () => {
            expect(
                getSpliceErrorMessage(
                    'ChannelSplicingFailed(message: "Failed to splice channel.")'
                )
            ).toEqual(en['views.Splice.error.spliceRefused']);
        });

        // as Core Lightning words them; its splice plugin prefixes the
        // failing step
        it.each([
            [
                'splice_init: Peer does not support splicing',
                'views.Splice.error.peerCantSplice'
            ],
            [
                'splice_init: Currently waiting on previous splice command to finish.',
                'views.Splice.error.alreadySplicing'
            ],
            [
                'splice_init: Channel is disconnected',
                'views.Splice.error.peerOffline'
            ],
            [
                "splice_init: Channel hasn't finished connecting or in abnormal owner state CHANNELD",
                'views.Splice.error.peerOffline'
            ],
            [
                'addpsbtinput: Could not afford 50000sat using all 1 available UTXOs: 1250sat short',
                'views.Splice.error.insufficientOnchainFunds'
            ],
            [
                'addpsbtinput: Cannot afford: still syncing with bitcoin network...',
                'views.Splice.error.nodeSyncing'
            ],
            [
                'Amount going to onchain wallet 10000sat is not enough to meet the emergency minimum of 25000sat',
                'views.Splice.error.emergencyReserve'
            ],
            [
                'splice_update: Feerate too high. Do you really want to spend 90000sat on fees?',
                'views.Splice.error.feeTooHigh'
            ]
        ])('explains Core Lightning\'s "%s"', (message, key) => {
            expect(getSpliceErrorMessage(message)).toEqual(en[key]);
        });

        it('passes other messages through unchanged', () => {
            expect(getSpliceErrorMessage('Splice failed')).toEqual(
                'Splice failed'
            );
            expect(getSpliceErrorMessage('Node not initialized')).toEqual(
                'Node not initialized'
            );
        });
    });

    describe('getSpliceChannelError', () => {
        it('accepts an active channel with no splice in progress', () => {
            expect(getSpliceChannelError(true, false)).toBeNull();
        });

        it('refuses a channel whose peer is offline', () => {
            expect(getSpliceChannelError(false, false)).toEqual(
                en['views.Splice.error.channelInactive']
            );
        });

        it('refuses a channel that is already splicing', () => {
            expect(getSpliceChannelError(true, true)).toEqual(
                en['views.Splice.error.alreadySplicing']
            );
        });

        it('asks for the peer first when both apply', () => {
            expect(getSpliceChannelError(false, true)).toEqual(
                en['views.Splice.error.channelInactive']
            );
        });
    });

    describe('findListedChannel', () => {
        it('shows an LDK channel as listed after a splice changed its funding', () => {
            const opened = {
                user_channel_id: 'user-chan',
                channel_point: 'old-funding:0',
                capacity: '1000000'
            };
            const listed = [
                { user_channel_id: 'other', capacity: '5' },
                {
                    user_channel_id: 'user-chan',
                    channel_point: 'splice-txid:1',
                    capacity: '1050000'
                }
            ];

            expect(findListedChannel(opened, listed, true)).toBe(listed[1]);
        });

        it('finds a Core Lightning channel by its channel id', () => {
            const opened = { chan_id: 'cln-chan', capacity: '1000000' };
            const listed = [{ chan_id: 'cln-chan', capacity: '1050000' }];

            expect(findListedChannel(opened, listed, true)).toBe(listed[0]);
        });

        it('keeps the channel as opened on a Core Lightning version without splicing', () => {
            const opened = { chan_id: 'cln-chan', capacity: '1000000' };

            expect(
                findListedChannel(
                    opened,
                    [{ chan_id: 'cln-chan', capacity: '1' }],
                    false
                )
            ).toBe(opened);
        });

        it('keeps an LND channel, which has no user_channel_id, as opened', () => {
            const opened = { chan_id: '123x1x0', capacity: '1000000' };

            expect(
                findListedChannel(
                    opened,
                    [{ chan_id: '123x1x0', capacity: '1' }],
                    false
                )
            ).toBe(opened);
        });

        it('keeps the channel as opened when it is no longer listed', () => {
            const opened = { user_channel_id: 'user-chan' };

            expect(findListedChannel(opened, [], true)).toBe(opened);
        });
    });
});
