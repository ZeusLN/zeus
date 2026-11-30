import { Writer } from 'protobufjs/minimal';

import { lnrpc, walletrpc } from '../proto/lightning';

// ListChannelsResponse.channels is field 11, length-delimited
const CHANNELS_TAG = (11 << 3) | 2;
// Channel.remote_pubkey is field 2, length-delimited
const REMOTE_PUBKEY_TAG = (2 << 3) | 2;

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

describe('generated lnrpc bindings', () => {
    it('round-trips a response with nested messages', () => {
        const encoded = lnrpc.ListChannelsResponse.encode({
            channels: [
                { remote_pubkey: 'abc', initiator: true },
                { remote_pubkey: 'def', active: true }
            ]
        }).finish();

        const decoded = lnrpc.ListChannelsResponse.decode(encoded);

        expect(decoded.channels).toHaveLength(2);
        expect(decoded.channels[0].remote_pubkey).toBe('abc');
        expect(decoded.channels[0].initiator).toBe(true);
        expect(decoded.channels[1].remote_pubkey).toBe('def');
        expect(decoded.channels[1].active).toBe(true);
    });

    it('rejects a nested message whose length ends mid-field', () => {
        // The nested Channel claims 3 bytes, but its remote_pubkey field
        // needs 7. Older generated code read past the nested boundary and
        // returned remote_pubkey 'abcde'.
        const bytes = Uint8Array.from([
            CHANNELS_TAG,
            3,
            REMOTE_PUBKEY_TAG,
            5,
            ...ascii('abcde')
        ]);

        expect(() => lnrpc.ListChannelsResponse.decode(bytes)).toThrow(
            RangeError
        );
    });

    it('rejects a nested message longer than the buffer', () => {
        const bytes = Uint8Array.from([
            CHANNELS_TAG,
            20,
            REMOTE_PUBKEY_TAG,
            3,
            ...ascii('abc')
        ]);

        expect(() => lnrpc.ListChannelsResponse.decode(bytes)).toThrow(
            RangeError
        );
    });
});

// Jest runs on Node, where protobufjs encodes with BufferWriter. The app
// does not look like Node to protobufjs, so it uses the plain Writer.
describe.each([
    ['the default writer', () => undefined],
    ['the plain Writer the app uses', () => new Writer()]
])('generated walletrpc bindings with %s', (_, writer) => {
    // lndmobile's publishTransaction puts the tx_hex string it gets from
    // EmbeddedLND straight into walletrpc.Transaction, as sendCommand does
    const encodedTxHex = (tx_hex: string) => {
        const encoded = walletrpc.Transaction.encode(
            walletrpc.Transaction.create({ tx_hex } as any),
            writer()
        ).finish();
        return Buffer.from(
            walletrpc.Transaction.decode(encoded).tx_hex
        ).toString('hex');
    };

    it('base64-decodes a string tx_hex into the raw transaction', () => {
        expect(encodedTxHex('AgAAAAABAf8=')).toBe('02000000000101ff');
    });

    // So EmbeddedLND must convert hex to base64 first: a hex string is
    // also valid base64, and lnd would get the wrong bytes with no error
    it('encodes a hex string tx_hex as different bytes without an error', () => {
        expect(encodedTxHex('02000000000101ff')).toBe(
            'd36d34d34d34d34d35d357df'
        );
    });
});
