import {
    decodeMemo,
    isZapRequest,
    readableHashedDescription
} from './MemoUtils';

const lnurlMetadata = JSON.stringify([
    ['text/identifier', 'alice@example.com'],
    ['text/plain', 'Payment to alice'],
    ['image/png;base64', 'iVBORw0KGgo=']
]);

const zapRequest = (content: string) =>
    JSON.stringify({
        id: 'a'.repeat(64),
        pubkey: 'b'.repeat(64),
        created_at: 1700000000,
        kind: 9734,
        tags: [
            ['p', 'c'.repeat(64)],
            ['relays', 'wss://relay.example.com']
        ],
        content,
        sig: 'd'.repeat(128)
    });

describe('MemoUtils.readableHashedDescription', () => {
    it('returns the text/plain entry of LNURL metadata', () => {
        expect(readableHashedDescription(lnurlMetadata)).toBe(
            'Payment to alice'
        );
    });

    it('returns the content of a zap request', () => {
        expect(readableHashedDescription(zapRequest('Great post'))).toBe(
            'Great post'
        );
    });

    it('returns nothing for a zap request with no content', () => {
        expect(readableHashedDescription(zapRequest(''))).toBeUndefined();
    });

    // The NWC client chooses the description, so it can be any JSON
    it('skips metadata entries that are not arrays', () => {
        expect(
            readableHashedDescription(
                JSON.stringify([null, ['text/plain', 'x']])
            )
        ).toBe('x');
    });

    it('returns nothing for LNURL metadata without a text/plain entry', () => {
        expect(
            readableHashedDescription(
                JSON.stringify([['text/identifier', 'alice@example.com']])
            )
        ).toBeUndefined();
    });

    it('returns nothing when the readable part is not a string', () => {
        expect(
            readableHashedDescription(JSON.stringify([['text/plain', 5]]))
        ).toBeUndefined();
        expect(
            readableHashedDescription(
                JSON.stringify({ kind: 9734, content: 5 })
            )
        ).toBeUndefined();
    });

    it('returns nothing for JSON that is neither', () => {
        expect(
            readableHashedDescription(JSON.stringify({ content: 'hi' }))
        ).toBeUndefined();
    });

    it('returns nothing for a description cut short, as lnd stores a long one', () => {
        expect(
            readableHashedDescription(lnurlMetadata.slice(0, 40))
        ).toBeUndefined();
    });

    it('returns other text as it is', () => {
        expect(readableHashedDescription('ZEUS Pay: tip')).toBe(
            'ZEUS Pay: tip'
        );
    });
});

describe('MemoUtils.isZapRequest', () => {
    it('recognizes a zap request', () => {
        expect(isZapRequest(zapRequest('Great post'))).toBe(true);
    });

    it('recognizes a zap request cut short, as lnd stores a long one', () => {
        const cut = zapRequest('Great post').slice(0, 200);
        expect(() => JSON.parse(cut)).toThrow();
        expect(isZapRequest(cut)).toBe(true);
    });

    it('does not take an event of another kind for a zap request', () => {
        expect(isZapRequest(JSON.stringify({ kind: 1, content: 'hi' }))).toBe(
            false
        );
    });

    it('does not take an object cut short without the kind', () => {
        expect(isZapRequest('{"content":"hi","tags":[["relays"')).toBe(false);
    });

    it('does not take LNURL metadata or text for a zap request', () => {
        expect(isZapRequest(lnurlMetadata)).toBe(false);
        expect(isZapRequest('Zap me: "kind":9734')).toBe(false);
    });
});

describe('MemoUtils.decodeMemo', () => {
    it('decodes percent-encoded spaces (#1717)', () => {
        expect(decodeMemo('Pay%20to%20Alice')).toBe('Pay to Alice');
    });

    it('decodes other percent-encoded characters', () => {
        expect(decodeMemo('caf%C3%A9%20%26%20bar')).toBe('café & bar');
        expect(decodeMemo('100%25 legit')).toBe('100% legit');
    });

    it('leaves plain memos untouched', () => {
        expect(decodeMemo('Pay to Alice')).toBe('Pay to Alice');
        expect(decodeMemo('zeus pay: tip')).toBe('zeus pay: tip');
    });

    it('leaves memos with a bare % untouched', () => {
        expect(decodeMemo('50% off')).toBe('50% off');
        expect(decodeMemo('100%')).toBe('100%');
    });

    it('returns the original when decoding throws despite a valid-looking sequence', () => {
        // %20 matches, but the bare "% o" makes decodeURIComponent throw
        expect(decodeMemo('50% off%20today')).toBe('50% off%20today');
        // %ff matches the pattern but is an invalid lone UTF-8 byte
        expect(decodeMemo('bad%ffbyte')).toBe('bad%ffbyte');
    });

    it('does not treat + as a space', () => {
        expect(decodeMemo('1+1%202')).toBe('1+1 2');
    });

    it('passes through empty and undefined values', () => {
        expect(decodeMemo('')).toBe('');
        expect(decodeMemo(undefined)).toBeUndefined();
    });
});
