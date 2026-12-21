import { computed } from 'mobx';
import BaseModel from './BaseModel';
import RNFS from 'react-native-fs';

import { getAvatarInitials } from '../utils/DisplayUtils';
import { getPhoto } from '../utils/PhotoUtils';

const asString = (value: any): string =>
    typeof value === 'string' ? value : '';

const asStringOrNull = (value: any): string | null =>
    typeof value === 'string' ? value : null;

const asStringArray = (value: any): Array<string> =>
    Array.isArray(value)
        ? value.filter((item: any) => typeof item === 'string')
        : [];

// Stored contacts are not validated on save, so `name` can be missing or not a
// string (e.g. an older Nostr import); compare such names as empty strings.
export const compareContactNames = (a: any, b: any): number =>
    asString(a?.name).localeCompare(asString(b?.name));

// Contacts come from storage, Nostr profiles and zeuscontact: cards, so any
// field can be missing or of the wrong type. Keep only the known fields,
// coerced to the types the screens expect.
export const normalizeContactData = (data: any) => {
    const contact = data && typeof data === 'object' ? data : {};
    const normalized: any = {
        contactId: asString(contact.contactId),
        lnAddress: asStringArray(contact.lnAddress),
        bolt12Address: asStringArray(contact.bolt12Address),
        bolt12Offer: asStringArray(contact.bolt12Offer),
        noffer: asStringArray(contact.noffer),
        onchainAddress: asStringArray(contact.onchainAddress),
        pubkey: asStringArray(contact.pubkey),
        cashuPubkey: asStringArray(contact.cashuPubkey),
        nip05: asStringArray(contact.nip05),
        nostrNpub: asStringArray(contact.nostrNpub),
        name: asString(contact.name),
        description: asString(contact.description),
        photo: asStringOrNull(contact.photo),
        banner: asStringOrNull(contact.banner),
        isFavourite: contact.isFavourite === true
    };
    if (typeof contact.id === 'string') normalized.id = contact.id;
    return normalized;
};

export default class Contact extends BaseModel {
    declare id: string; // deprecated
    public declare contactId: string;
    public declare lnAddress: Array<string>;
    public declare bolt12Address: Array<string>;
    public declare bolt12Offer: Array<string>;
    public declare noffer: Array<string>;
    public declare onchainAddress: Array<string>;
    public declare pubkey: Array<string>;
    public declare cashuPubkey: Array<string>;
    public declare nip05: Array<string>;
    public declare nostrNpub: Array<string>;
    public declare name: string;
    public declare description: string;
    public declare photo: string | null;
    public declare banner: string | null;
    public declare isFavourite: boolean;

    constructor(data?: any) {
        super(normalizeContactData(data));
    }

    @computed public get getContactId(): string {
        return this.contactId || this.id;
    }

    private isAddressArrayEmpty(addresses: Array<string> | undefined): boolean {
        return !addresses || addresses.length === 0 || addresses[0] === '';
    }

    private isAddressArraySingle(
        addresses: Array<string> | undefined
    ): boolean {
        return Boolean(
            addresses &&
                addresses.length === 1 &&
                addresses[0] &&
                addresses[0] !== ''
        );
    }

    private getActiveAddressTypes(): string[] {
        const activeTypes: string[] = [];

        if (!this.isAddressArrayEmpty(this.lnAddress))
            activeTypes.push('lnAddress');
        if (!this.isAddressArrayEmpty(this.bolt12Address))
            activeTypes.push('bolt12Address');
        if (!this.isAddressArrayEmpty(this.bolt12Offer))
            activeTypes.push('bolt12Offer');
        if (!this.isAddressArrayEmpty(this.noffer)) activeTypes.push('noffer');
        if (!this.isAddressArrayEmpty(this.onchainAddress))
            activeTypes.push('onchainAddress');
        if (!this.isAddressArrayEmpty(this.pubkey)) activeTypes.push('pubkey');
        if (!this.isAddressArrayEmpty(this.cashuPubkey))
            activeTypes.push('cashuPubkey');

        return activeTypes;
    }

    private isSingleAddressType(targetType: string): boolean {
        const activeTypes = this.getActiveAddressTypes();
        return activeTypes.length === 1 && activeTypes[0] === targetType;
    }

    @computed public get isSingleLnAddress(): boolean {
        return (
            this.isAddressArraySingle(this.lnAddress) &&
            this.isSingleAddressType('lnAddress')
        );
    }

    @computed public get isSingleBolt12Address(): boolean {
        return (
            this.isAddressArraySingle(this.bolt12Address) &&
            this.isSingleAddressType('bolt12Address')
        );
    }

    @computed public get isSingleBolt12Offer(): boolean {
        return (
            this.isAddressArraySingle(this.bolt12Offer) &&
            this.isSingleAddressType('bolt12Offer')
        );
    }

    @computed public get isSingleNoffer(): boolean {
        return (
            this.isAddressArraySingle(this.noffer) &&
            this.isSingleAddressType('noffer')
        );
    }

    @computed public get isSingleOnchainAddress(): boolean {
        return (
            this.isAddressArraySingle(this.onchainAddress) &&
            this.isSingleAddressType('onchainAddress')
        );
    }

    @computed public get isSinglePubkey(): boolean {
        return (
            this.isAddressArraySingle(this.pubkey) &&
            this.isSingleAddressType('pubkey')
        );
    }

    @computed public get isSingleCashuPubkey(): boolean {
        return (
            this.isAddressArraySingle(this.cashuPubkey) &&
            this.isSingleAddressType('cashuPubkey')
        );
    }

    @computed public get hasLnAddress(): boolean {
        return !this.isAddressArrayEmpty(this.lnAddress);
    }

    @computed public get hasBolt12Address(): boolean {
        return !this.isAddressArrayEmpty(this.bolt12Address);
    }

    @computed public get hasBolt12Offer(): boolean {
        return !this.isAddressArrayEmpty(this.bolt12Offer);
    }

    @computed public get hasNoffer(): boolean {
        return !this.isAddressArrayEmpty(this.noffer);
    }

    @computed public get hasOnchainAddress(): boolean {
        return !this.isAddressArrayEmpty(this.onchainAddress);
    }

    @computed public get hasPubkey(): boolean {
        return !this.isAddressArrayEmpty(this.pubkey);
    }

    @computed public get hasCashuPubkey(): boolean {
        return !this.isAddressArrayEmpty(this.cashuPubkey);
    }

    @computed public get hasOnlyCashuPubkey(): boolean {
        return (
            this.hasCashuPubkey &&
            !this.hasLnAddress &&
            !this.hasBolt12Address &&
            !this.hasBolt12Offer &&
            !this.hasNoffer &&
            !this.hasOnchainAddress &&
            !this.hasPubkey &&
            !this.hasNip05 &&
            !this.hasNpub
        );
    }

    @computed public get hasMultiplePayableAddresses(): boolean {
        let count = 0;
        this.lnAddress.forEach((address) => {
            if (address && address !== '') count++;
        });
        this.bolt12Address?.forEach((address) => {
            if (address && address !== '') count++;
        });
        this.bolt12Offer?.forEach((address) => {
            if (address && address !== '') count++;
        });
        this.noffer?.forEach((address) => {
            if (address && address !== '') count++;
        });
        this.onchainAddress.forEach((address) => {
            if (address && address !== '') count++;
        });
        this.pubkey.forEach((address) => {
            if (address && address !== '') count++;
        });

        return count > 1 ? true : false;
    }

    @computed public get hasNip05(): boolean {
        return this.nip05?.length > 0 && this.nip05[0] !== '';
    }

    @computed public get hasNpub(): boolean {
        return this.nostrNpub?.length > 0 && this.nostrNpub[0] !== '';
    }

    @computed public get getPhoto(): string {
        return getPhoto(this.photo || '');
    }

    @computed public get getBanner(): string {
        if (this.banner?.includes('rnfs://')) {
            const fileName = this.banner.replace('rnfs://', '');
            return `file://${RNFS.DocumentDirectoryPath}/${fileName}`;
        }
        return this.banner || '';
    }

    @computed public get getAvatarInitials(): string {
        return getAvatarInitials(this.name);
    }
}
