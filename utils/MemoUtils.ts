// Some LNURL-pay services store the percent-encoded comment/description
// in the invoice memo (e.g. spaces arrive as %20), which Zeus would
// then display verbatim. Decode such memos for display, leaving memos
// that merely contain a literal % untouched.
const percentEncodedSequence = /%[0-9A-Fa-f]{2}/;

export function decodeMemo(memo: string): string;
export function decodeMemo(memo?: string): string | undefined;
export function decodeMemo(memo?: string): string | undefined {
    if (!memo || !percentEncodedSequence.test(memo)) return memo;
    try {
        return decodeURIComponent(memo);
    } catch {
        // not actually percent-encoded (e.g. a bare % elsewhere in the
        // memo) - show the original text rather than throwing
        return memo;
    }
}

const ZAP_REQUEST_KIND = 9734;

// An invoice made with a description hash (NIP-47 make_invoice with
// description_hash) keeps the description the hash was made from as its
// memo. For LNURL-pay that is the metadata array and for a NIP-57 zap the
// zap request event, neither of them text for a person. Returns their
// readable part: the text/plain entry of the metadata, or the zap request's
// content. A memo that looks like JSON but has no readable part, or does not
// parse (lnd cuts a long memo to 1024 bytes), gives undefined. Other text is
// returned as it is.
export function readableHashedDescription(memo: string): string | undefined {
    if (!memo.startsWith('[') && !memo.startsWith('{')) return memo;

    let parsed: any;
    try {
        parsed = JSON.parse(memo);
    } catch {
        return undefined;
    }

    if (Array.isArray(parsed)) {
        const entry = parsed.find(
            (item) =>
                Array.isArray(item) &&
                item[0] === 'text/plain' &&
                typeof item[1] === 'string'
        );
        return entry?.[1] || undefined;
    }

    if (
        parsed?.kind === ZAP_REQUEST_KIND &&
        typeof parsed.content === 'string'
    ) {
        return parsed.content || undefined;
    }

    return undefined;
}

// Whether a hashed description is a NIP-57 zap request. A zap request is
// often longer than the 1024 bytes kept of a memo (lndInvoiceMemo), and a cut
// one does not parse, so a memo that starts like an object and holds the zap
// request kind counts as one too.
export function isZapRequest(memo: string): boolean {
    if (!memo.startsWith('{')) return false;

    try {
        return JSON.parse(memo).kind === ZAP_REQUEST_KIND;
    } catch {
        return memo.includes(`"kind":${ZAP_REQUEST_KIND}`);
    }
}
