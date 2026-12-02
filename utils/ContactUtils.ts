import url from 'url';
import { v4 as uuidv4 } from 'uuid';
import RNFS from 'react-native-fs';
import ReactNativeBlobUtil from 'react-native-blob-util';

import { isRemoteImageAllowed } from './LnurlPayUtils';

import Contact from '../models/Contact';

// Keeps only the string fields of a Nostr profile (kind 0 content)
const sanitizeNostrProfile = (profile: any): any => {
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        return {};
    }
    return Object.fromEntries(
        Object.entries(profile).filter(([, value]) => typeof value === 'string')
    );
};

// Largest profile picture or banner saved for a contact. A URL that keeps
// sending data is cut off here instead of filling the app's storage.
const MAX_PROFILE_IMAGE_BYTES = 5 * 1024 * 1024;
// How often the file is measured while it downloads
const PROFILE_IMAGE_SIZE_POLL_MS = 250;
// Longest a profile image download, redirects included, may run before it
// is cancelled
const PROFILE_IMAGE_DEADLINE_MS = 30000;
// Most redirects followed for one profile image. Images uploaded through
// Primal are linked on m.primal.net, which redirects once to its CDN.
const MAX_PROFILE_IMAGE_REDIRECTS = 3;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

// The Location header of a response, matched without regard to case
const locationHeader = (headers: any): string | undefined => {
    const name = Object.keys(headers || {}).find(
        (key) => key.toLowerCase() === 'location'
    );
    return name ? headers[name] : undefined;
};

// Saves a profile image whose URL passed isRemoteImageAllowed. That check
// saw only this URL, so blob-util does not follow redirects, which could
// lead to a loopback or LAN host or to plain http. A redirect is followed
// here only to a Location that passes the same check. Returns whether a
// file was saved; anything written for a refused or failed download is
// deleted.
const downloadProfileImage = async (
    fromUrl: string,
    toFile: string
): Promise<boolean> => {
    // The request in progress
    let task: any;
    let expired = false;
    // Without a Content-Length, blob-util reports 0 bytes received until
    // the response ends, so the file itself is measured
    const sizePoll = setInterval(() => {
        RNFS.stat(toFile).then(
            ({ size }) => {
                if (Number(size) > MAX_PROFILE_IMAGE_BYTES) task?.cancel();
            },
            () => {
                // the file is created when the response arrives
            }
        );
    }, PROFILE_IMAGE_SIZE_POLL_MS);
    // On Android blob-util sets no read timeout for downloads to a file,
    // and a server sending a few bytes at a time passes any idle timeout.
    // `expired` covers a cancel that arrives after the response ended.
    const deadline = setTimeout(() => {
        expired = true;
        task?.cancel();
    }, PROFILE_IMAGE_DEADLINE_MS);
    try {
        let currentUrl = fromUrl;
        for (
            let redirects = 0;
            redirects <= MAX_PROFILE_IMAGE_REDIRECTS && !expired;
            redirects++
        ) {
            // Each response overwrites the file
            const current = ReactNativeBlobUtil.config({
                path: toFile,
                followRedirect: false,
                // Idle timeout on iOS, connect timeout on Android
                timeout: 15000
            }).fetch('GET', currentUrl);
            task = current;
            current.progress((_received: number, total: number) => {
                if (Number(total) > MAX_PROFILE_IMAGE_BYTES) current.cancel();
            });
            const info = (await current).info();
            const status = Number(info.status);
            if (status >= 200 && status < 300) {
                // The file is measured every 250 ms, so a fast response
                // can end before it is checked
                const { size } = await RNFS.stat(toFile);
                if (Number(size) <= MAX_PROFILE_IMAGE_BYTES) return true;
            }
            const location = REDIRECT_STATUSES.includes(status)
                ? locationHeader(info.headers)
                : undefined;
            if (!location) break;
            const nextUrl = url.resolve(currentUrl, location);
            if (!isRemoteImageAllowed(nextUrl).ok) break;
            currentUrl = nextUrl;
        }
    } catch (error) {
        console.error('Error downloading profile image:', error);
    } finally {
        clearInterval(sizePoll);
        clearTimeout(deadline);
    }
    try {
        await RNFS.unlink(toFile);
    } catch {
        // nothing was written
    }
    return false;
};

const transformContactData = async (profile: any, npub?: string | null) => {
    try {
        const contact = sanitizeNostrProfile(profile);
        const name = contact?.display_name || contact?.name || '';
        const transformedContact = {
            photo: '',
            name,
            description: contact?.about || '',
            lnAddress: contact?.lud16
                ? [contact?.lud16]
                : contact?.lud06
                ? [contact?.lud06]
                : contact?.lud16 && contact?.lud06
                ? [contact?.lud06, contact?.lud16]
                : [],
            onchainAddress: [''],
            pubkey: [''],
            nip05: contact?.nip05 ? [contact?.nip05] : [],
            nostrNpub: npub ? [npub] : [],
            contactId: uuidv4(),
            isFavourite: false,
            banner: '',
            isSelected: false
        };

        if (isRemoteImageAllowed(contact?.banner).ok) {
            console.log('Downloading banner...');
            const bannerFileName =
                'nostrContactBanner_' + transformedContact.contactId + '.png';
            const bannerFilePath =
                RNFS.DocumentDirectoryPath + '/' + bannerFileName;

            if (await downloadProfileImage(contact.banner, bannerFilePath)) {
                console.log('Banner download successful!');
                transformedContact.banner = 'rnfs://' + bannerFileName;
            }
        }

        if (isRemoteImageAllowed(contact?.picture).ok) {
            console.log('Downloading image...');
            const fileName =
                'nostrContactPhoto_' + transformedContact.contactId + '.png';
            const filePath = RNFS.DocumentDirectoryPath + '/' + fileName;

            if (await downloadProfileImage(contact.picture, filePath)) {
                console.log('Download successful!');
                transformedContact.photo = 'rnfs://' + fileName;
            }
        }

        return transformedContact;
    } catch (error) {
        console.error('Error transforming contact:', error);
        return null;
    }
};

const findContactByLightningAddress = (
    lightningAddress: string | undefined,
    contacts: Contact[] | undefined
): Contact | null => {
    if (!lightningAddress || !contacts?.length) return null;
    const normalized = lightningAddress.toLowerCase();
    const found = contacts.find((c: any) =>
        c.lnAddress?.some(
            (addr: string) => addr && addr.toLowerCase() === normalized
        )
    );
    return found ? new Contact(found) : null;
};

// The members a zeuscontact: card carries (views/MultiQR.tsx). Cards
// made before v0.11.0 also held the sender's remote photo and banner URLs
// and fields like isFavourite, so a received card is rebuilt from this list.
const toCardContact = (contact: any) => ({
    contactId: contact.contactId ?? '',
    name: contact.name ?? '',
    description: contact.description ?? '',
    lnAddress: contact.lnAddress ?? [],
    bolt12Address: contact.bolt12Address ?? [],
    bolt12Offer: contact.bolt12Offer ?? [],
    noffer: contact.noffer ?? [],
    onchainAddress: contact.onchainAddress ?? [],
    nip05: contact.nip05 ?? [],
    nostrNpub: contact.nostrNpub ?? [],
    pubkey: contact.pubkey ?? [],
    cashuPubkey: contact.cashuPubkey ?? []
});

export default {
    MAX_PROFILE_IMAGE_BYTES,
    PROFILE_IMAGE_SIZE_POLL_MS,
    PROFILE_IMAGE_DEADLINE_MS,
    MAX_PROFILE_IMAGE_REDIRECTS,
    sanitizeNostrProfile,
    transformContactData,
    findContactByLightningAddress,
    toCardContact
};
