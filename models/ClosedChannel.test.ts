import Long from 'long';

import { lnrpc } from '../proto/lightning';

import ClosedChannel from './ClosedChannel';

describe('ClosedChannel balances', () => {
    it('converts the CLN millisatoshi balances to sats', () => {
        // backends/CoreLightningRequestHandler.ts listClosedChannels
        const channel = new ClosedChannel({
            capacity: '1000000',
            total_msat: '1000000000',
            to_us_msat: '600000500'
        });
        expect(channel.localBalance).toBe('600000.5');
        expect(channel.remoteBalance).toBe('399999.5');
        expect(channel.channelCapacity).toBe('1000000');
    });

    it('gives the CLN remote side everything when we closed with nothing', () => {
        const channel = new ClosedChannel({
            capacity: '1000000',
            total_msat: '1000000000',
            to_us_msat: '0'
        });
        expect(channel.localBalance).toBe('0');
        expect(channel.remoteBalance).toBe('1000000');
    });

    it('uses the settled balance LND reports', () => {
        const channel = new ClosedChannel({
            capacity: '1000000',
            settled_balance: '600000'
        });
        expect(channel.localBalance).toBe('600000');
        expect(channel.remoteBalance).toBe('400000');
        expect(channel.channelCapacity).toBe('1000000');
    });

    it('returns 0 for a zero settled balance embedded LND leaves out', () => {
        // proto3 does not encode a zero field, so the decoded summary has no
        // own settled_balance, as for a channel the peer opened and closed
        // before we received anything
        const decoded = lnrpc.ChannelCloseSummary.decode(
            lnrpc.ChannelCloseSummary.encode({
                capacity: Long.fromNumber(200000),
                settled_balance: Long.fromNumber(0)
            }).finish()
        );
        expect(Object.keys(decoded)).not.toContain('settled_balance');

        const channel = new ClosedChannel(decoded);
        expect(channel.localBalance).toBe('0');
        expect(channel.remoteBalance).toBe('200000');
        expect(channel.channelCapacity).toBe('200000');
    });
});
