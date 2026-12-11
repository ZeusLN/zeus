import Long from 'long';

import { lnrpc } from '../proto/lightning';

import Channel from './Channel';

// 792991x9230995x16385 and 16000x0x1 (see utils/ScidUtils.test.ts)
const CHAN_ID = '871903430184222721';
const ALIAS_SCID = '17592186044416001';

describe('Channel short channel ids', () => {
    describe('shortChannelId', () => {
        it('formats an LND chan_id', () => {
            const channel = new Channel({ chan_id: CHAN_ID });
            expect(channel.shortChannelId).toBe('792991x9230995x16385');
        });

        it('formats a chan_id decoded as a protobuf Long (embedded LND)', () => {
            const channel = new Channel({
                chan_id: Long.fromString(CHAN_ID, true)
            });
            expect(channel.shortChannelId).toBe('792991x9230995x16385');
        });

        it('prefers the CLN short_channel_id', () => {
            const channel = new Channel({
                short_channel_id: '100x2x3',
                chan_id: CHAN_ID
            });
            expect(channel.shortChannelId).toBe('100x2x3');
        });

        it('returns undefined for a pending channel', () => {
            expect(new Channel({}).shortChannelId).toBeUndefined();
        });

        it('returns undefined for a malformed chan_id', () => {
            const channel = new Channel({ chan_id: 'not-a-number' });
            expect(channel.shortChannelId).toBeUndefined();
        });
    });

    describe('aliasScids', () => {
        it('formats alias scids and drops zero', () => {
            const channel = new Channel({
                alias_scids: [ALIAS_SCID, '0']
            });
            expect(channel.aliasScids).toEqual(['16000x0x1']);
        });

        // BaseModel converts top-level Longs to strings but not Longs inside
        // arrays, so embedded LND passes these through as Long objects
        it('formats alias scids decoded as protobuf Longs (embedded LND)', () => {
            const channel = new Channel({
                alias_scids: [
                    Long.fromString(ALIAS_SCID, true),
                    Long.fromString(CHAN_ID, true)
                ]
            });
            expect(channel.aliasScids).toEqual([
                '16000x0x1',
                '792991x9230995x16385'
            ]);
        });

        it('skips malformed entries', () => {
            const channel = new Channel({
                alias_scids: ['abc', ALIAS_SCID]
            });
            expect(channel.aliasScids).toEqual(['16000x0x1']);
        });

        it('returns an empty list when there are no alias scids', () => {
            expect(new Channel({}).aliasScids).toEqual([]);
        });
    });

    describe('peerScidAlias', () => {
        it('formats the peer scid alias', () => {
            const channel = new Channel({ peer_scid_alias: ALIAS_SCID });
            expect(channel.peerScidAlias).toBe('16000x0x1');
        });

        it('returns undefined for zero', () => {
            const channel = new Channel({ peer_scid_alias: '0' });
            expect(channel.peerScidAlias).toBeUndefined();
        });

        it('returns undefined instead of throwing for a malformed value', () => {
            const channel = new Channel({ peer_scid_alias: 'abc' });
            expect(channel.peerScidAlias).toBeUndefined();
        });
    });

    describe('zeroConfConfirmedScid', () => {
        it('formats the confirmed scid', () => {
            const channel = new Channel({
                zero_conf_confirmed_scid: CHAN_ID
            });
            expect(channel.zeroConfConfirmedScid).toBe('792991x9230995x16385');
        });

        it('returns undefined for zero', () => {
            const channel = new Channel({ zero_conf_confirmed_scid: '0' });
            expect(channel.zeroConfConfirmedScid).toBeUndefined();
        });

        it('returns undefined when unset', () => {
            expect(new Channel({}).zeroConfConfirmedScid).toBeUndefined();
        });
    });
});

describe('Channel getConfirmations', () => {
    // LDK Node gives the counts directly (backends/LdkNode.ts formatChannel)
    const ldkPendingOpen = (
        confirmations: number,
        confirmations_required = 6
    ) =>
        new Channel({
            pendingOpen: true,
            confirmations,
            confirmations_required
        });

    it('returns the LDK count below the required depth', () => {
        expect(ldkPendingOpen(3).getConfirmations()).toEqual({
            current: 3,
            total: 6
        });
    });

    it('returns the LDK count at the required depth', () => {
        expect(ldkPendingOpen(6).getConfirmations()).toEqual({
            current: 6,
            total: 6
        });
    });

    it('caps the LDK count at the required depth while the channel is not ready', () => {
        expect(ldkPendingOpen(7).getConfirmations()).toEqual({
            current: 6,
            total: 6
        });
    });

    it('returns null for an LDK zero-conf channel', () => {
        expect(ldkPendingOpen(0, 0).getConfirmations()).toBeNull();
    });

    it('returns null when the channel is not pending open', () => {
        const channel = new Channel({
            confirmations: 7,
            confirmations_required: 6
        });
        expect(channel.getConfirmations()).toBeNull();
    });

    // LND and LNC give the confirmation height and the blocks left instead
    // (stores/ChannelsStore.ts)
    it('counts LND confirmations from the confirmation height', () => {
        const channel = new Channel({
            pendingOpen: true,
            confirmation_height: 100,
            confirmations_until_active: 3
        });
        expect(channel.getConfirmations(102)).toEqual({
            current: 3,
            total: 6
        });
    });

    it('returns 0 LND confirmations without the current block height', () => {
        const channel = new Channel({
            pendingOpen: true,
            confirmation_height: 100,
            confirmations_until_active: 3
        });
        expect(channel.getConfirmations()).toEqual({
            current: 0,
            total: 3
        });
    });

    it('returns null when LND gives no confirmations_until_active', () => {
        const channel = new Channel({
            pendingOpen: true,
            confirmation_height: 100
        });
        expect(channel.getConfirmations(102)).toBeNull();
    });

    it('returns null for an LDK channel without a confirmation count', () => {
        const channel = new Channel({
            pendingOpen: true,
            confirmations_required: 6
        });
        expect(channel.getConfirmations(102)).toBeNull();
    });
});

describe('Channel isWaitingForPeer', () => {
    const ldkPendingOpen = (
        confirmations: number,
        confirmations_required = 6
    ) =>
        new Channel({
            pendingOpen: true,
            confirmations,
            confirmations_required
        });

    it('is true for a pending LDK channel at the required depth', () => {
        expect(ldkPendingOpen(6).isWaitingForPeer).toBe(true);
    });

    it('is true for a pending LDK channel past the required depth', () => {
        expect(ldkPendingOpen(9).isWaitingForPeer).toBe(true);
    });

    it('is false below the required depth', () => {
        expect(ldkPendingOpen(5).isWaitingForPeer).toBe(false);
    });

    it('is false for an LDK zero-conf channel', () => {
        expect(ldkPendingOpen(0, 0).isWaitingForPeer).toBe(false);
    });

    it('is false when the channel is not pending open', () => {
        const channel = new Channel({
            confirmations: 9,
            confirmations_required: 6
        });
        expect(channel.isWaitingForPeer).toBe(false);
    });

    it('is false for an LDK channel without a confirmation count', () => {
        const channel = new Channel({
            pendingOpen: true,
            confirmations_required: 6
        });
        expect(channel.isWaitingForPeer).toBe(false);
    });

    it('is false for a pending LND channel', () => {
        const channel = new Channel({
            pendingOpen: true,
            confirmation_height: 100,
            confirmations_until_active: 0
        });
        expect(channel.isWaitingForPeer).toBe(false);
    });
});

describe('Channel balances', () => {
    it('reads the sat balances LND reports', () => {
        const channel = new Channel({
            local_balance: '600000',
            remote_balance: '400000'
        });
        expect(channel.localBalance).toBe('600000');
        expect(channel.remoteBalance).toBe('400000');
        expect(channel.channelCapacity).toBe('1000000');
    });

    it('returns 0 for a balance embedded LND leaves out', () => {
        // proto3 does not encode a zero field, so the decoded channel has
        // no own remote_balance, and local_balance is a Long
        const decoded = lnrpc.Channel.decode(
            lnrpc.Channel.encode({
                capacity: Long.fromNumber(200000),
                local_balance: Long.fromNumber(150000),
                remote_balance: Long.fromNumber(0)
            }).finish()
        );
        expect(Object.keys(decoded)).not.toContain('remote_balance');

        const channel = new Channel(decoded);
        expect(channel.localBalance).toBe('150000');
        expect(channel.remoteBalance).toBe('0');
        expect(channel.channelCapacity).toBe('150000');
    });

    it('returns 0 for both balances when neither is set', () => {
        const channel = new Channel({});
        expect(channel.localBalance).toBe('0');
        expect(channel.remoteBalance).toBe('0');
        expect(channel.channelCapacity).toBe('0');
    });

    it('keeps the millisatoshis in a CLN or LDK Node balance', () => {
        // Both backends divide millisatoshis by 1000 without rounding
        const channel = new Channel({
            local_balance: '600000.5',
            remote_balance: '399999.5'
        });
        expect(channel.localBalance).toBe('600000.5');
        expect(channel.remoteBalance).toBe('399999.5');
        expect(channel.channelCapacity).toBe('1000000');
    });

    // Fields from the c-lightning-REST, Spark and Eclair backends removed in
    // e4ed4bc7a. CLN closed channels still carry to_us_msat and total_msat,
    // but ClosedChannel reads those itself.
    it.each([
        ['to_us and total', { to_us: '1000', total: '2000' }],
        [
            'to_us_msat and total_msat',
            { to_us_msat: '1000', total_msat: '2000' }
        ],
        [
            'msatoshi_to_us and msatoshi_total',
            { msatoshi_to_us: '1000', msatoshi_total: '2000' }
        ],
        ['total_msat alone', { total_msat: '1000000000' }]
    ])('ignores raw CLN %s', (_, rawFields) => {
        const channel = new Channel({
            local_balance: '600000',
            remote_balance: '400000',
            ...rawFields
        });
        expect(channel.localBalance).toBe('600000');
        expect(channel.remoteBalance).toBe('400000');
    });
});

describe('Channel reserves and capacities', () => {
    const channel = (fields: { [key: string]: string }) =>
        new Channel({
            local_balance: '600000',
            remote_balance: '400000',
            local_chan_reserve_sat: '10000',
            remote_chan_reserve_sat: '12000',
            ...fields
        });

    it('subtracts the reserve on each side from its balance', () => {
        const c = channel({});
        expect(c.localReserveBalance).toBe('10000');
        expect(c.remoteReserveBalance).toBe('12000');
        expect(c.totalReserveBalance).toBe('22000');
        expect(c.sendingCapacity).toBe('590000');
        expect(c.receivingCapacity).toBe('388000');
        expect(c.isBelowReserve).toBe(false);
    });

    it('keeps the millisatoshis when subtracting the reserve', () => {
        const c = channel({
            local_balance: '600000.5',
            remote_balance: '399999.5'
        });
        expect(c.sendingCapacity).toBe('590000.5');
        expect(c.receivingCapacity).toBe('387999.5');
    });

    it('treats missing reserves as 0', () => {
        const c = new Channel({
            local_balance: '600000',
            remote_balance: '400000'
        });
        expect(c.localReserveBalance).toBe('0');
        expect(c.remoteReserveBalance).toBe('0');
        expect(c.totalReserveBalance).toBe('0');
        expect(c.sendingCapacity).toBe('600000');
        expect(c.receivingCapacity).toBe('400000');
    });

    it('reports no sending capacity and below reserve under the reserve', () => {
        const c = channel({ local_balance: '4000' });
        expect(c.sendingCapacity).toBe('0');
        expect(c.isBelowReserve).toBe(true);
    });

    it('is not below reserve at exactly the reserve', () => {
        const c = channel({ local_balance: '10000' });
        expect(c.sendingCapacity).toBe('0');
        expect(c.isBelowReserve).toBe(false);
    });

    it('is not below reserve with an empty local balance', () => {
        const c = channel({ local_balance: '0' });
        expect(c.sendingCapacity).toBe('0');
        expect(c.isBelowReserve).toBe(false);
    });

    it('reports no receiving capacity when the peer is under its reserve', () => {
        const c = channel({ remote_balance: '5000' });
        expect(c.receivingCapacity).toBe('0');
    });
});
