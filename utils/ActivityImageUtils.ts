import type Contact from '../models/Contact';
import CashuToken from '../models/CashuToken';
import Payment from '../models/Payment';
import Transaction from '../models/Transaction';
import { getPhoto } from './PhotoUtils';

// bech32 is case-insensitive and LNURL QR codes are often uppercase.
const normalizeLnurl = (value: string) =>
    /^lnurl1/i.test(value) ? value.toLowerCase() : value;

const getMetadataEntries = (metadata: unknown[], type: string): string[] =>
    metadata
        .filter(
            (entry): entry is [string, string] =>
                Array.isArray(entry) &&
                entry.length === 2 &&
                entry[0] === type &&
                typeof entry[1] === 'string' &&
                Boolean(entry[1].trim())
        )
        .map((entry) => entry[1].trim().toLowerCase());

export function getActivityContactPhoto(
    item: any,
    contacts: Contact[],
    // Lightning address payments store no lnurl.
    lnurl?: { lnurl?: string; metadata?: { metadata: string } }
): string | undefined {
    if (!contacts.length) return undefined;

    let matches: Contact[] = [];
    if (item instanceof Payment) {
        if (lnurl) {
            const storedLnurl = lnurl.lnurl && normalizeLnurl(lnurl.lnurl);
            matches = contacts.filter((contact) =>
                contact.lnAddress?.some(
                    (address) =>
                        address && normalizeLnurl(address) === storedLnurl
                )
            );
            if (!matches.length) {
                let metadata: unknown;
                try {
                    metadata = JSON.parse(lnurl.metadata?.metadata || '[]');
                } catch {
                    return undefined;
                }
                if (Array.isArray(metadata)) {
                    const explicitIdentifiers = getMetadataEntries(
                        metadata,
                        'text/identifier'
                    );
                    const identifiers = explicitIdentifiers.length
                        ? explicitIdentifiers
                        : getMetadataEntries(metadata, 'text/plain');
                    if (identifiers.length) {
                        matches = contacts.filter((contact) =>
                            contact.lnAddress?.some(
                                (address) =>
                                    address &&
                                    identifiers.includes(address.toLowerCase())
                            )
                        );
                    }
                }
            }
            // A service node pubkey does not identify its LNURL recipient.
        } else if (contacts.some((contact) => contact.pubkey?.some(Boolean))) {
            const destination = item.destination || item.getDestination;
            if (destination) {
                matches = contacts.filter((contact) =>
                    contact.pubkey?.includes(destination)
                );
            }
        }
    } else if (item instanceof CashuToken && item.sent && !item.received) {
        const destination = item.getLockPubkey;
        if (destination) {
            matches = contacts.filter((contact) =>
                contact.cashuPubkey?.includes(destination)
            );
        }
    } else if (item instanceof Transaction && Number(item.getAmount) < 0) {
        // destAddresses alone can include change, notably on CLN.
        // Require every non-change output to be a known external address
        // belonging to the contact so multi-recipient sends stay on the
        // layer icon.
        const nonOurOutputs = item.output_details?.filter(
            (output) => output.is_our_address !== true
        );
        if (
            nonOurOutputs?.length &&
            nonOurOutputs.every(
                (output) =>
                    output.is_our_address === false && Boolean(output.address)
            )
        ) {
            const destinations = nonOurOutputs.map((output) => output.address);
            matches = contacts.filter((contact) =>
                destinations.every((address) =>
                    contact.onchainAddress?.includes(address)
                )
            );
        }
    }

    // Do not choose arbitrarily between contacts sharing a destination.
    return matches.length === 1
        ? getPhoto(matches[0].photo || undefined) || undefined
        : undefined;
}

// LUD-06 limits inline images to 100 KB (~136 KB base64).
export const MAX_LNURL_IMAGE_BASE64_LENGTH = 136 * 1024;

export function getActivityLnurlImage(metadata?: string): string | undefined {
    if (!metadata) return undefined;
    try {
        const entries: unknown = JSON.parse(metadata);
        if (!Array.isArray(entries)) return undefined;
        for (const entry of entries) {
            if (
                Array.isArray(entry) &&
                entry.length === 2 &&
                (entry[0] === 'image/png;base64' ||
                    entry[0] === 'image/jpeg;base64') &&
                typeof entry[1] === 'string'
            ) {
                const data = entry[1].trim();
                if (data && data.length <= MAX_LNURL_IMAGE_BASE64_LENGTH) {
                    return `data:${entry[0]},${data}`;
                }
            }
        }
    } catch {}
    return undefined;
}
