import isEqual from 'lodash/isEqual';

import type { Implementations } from '../stores/SettingsStore';

import { DEFAULT_VSS_SERVER } from './LdkNodeUtils';

// The wallet config fields the WalletConfiguration form writes on Save
export interface WalletFormValues {
    nickname?: string;
    dismissCustodialWarning: boolean;
    implementation?: Implementations;
    host?: string;
    port?: string;
    macaroonHex?: string;
    rune?: string;
    certVerification: boolean;
    enableTor?: boolean;
    photo?: string;
    // LNDHub
    lndhubUrl?: string;
    existingAccount?: boolean;
    username?: string;
    password?: string;
    // LNC
    pairingPhrase?: string;
    mailboxServer?: string;
    customMailboxServer?: string;
    // NWC
    nostrWalletConnectUrl?: string;
    // embedded LND
    seedPhrase?: string[];
    walletPassword?: string;
    adminMacaroon?: string;
    embeddedLndNetwork?: string;
    lndDir?: string;
    isSqlite?: boolean;
    // embedded LDK Node
    ldkMnemonic?: string;
    ldkPassphrase?: string;
    ldkNodeDir?: string;
    ldkNetwork?: string;
    ldkEsploraServer?: string;
    ldkRgsServer?: string;
    ldkScorerUrl?: string;
    ldkVssServer?: string;
}

export type NormalizedWalletForm = Record<keyof WalletFormValues, unknown>;

// A config read back from storage has lost its undefined keys, and the form
// writes cleared fields as '' and switches as booleans
const text = (value?: string) => value || '';
const flag = (value?: boolean) => !!value;

// Lists every key of WalletFormValues, so tsc fails when a field is added to
// the saved config but not compared. A field missing here would hide an
// unsaved edit.
const NORMALIZERS: {
    [K in keyof Required<WalletFormValues>]: (
        value: WalletFormValues[K]
    ) => unknown;
} = {
    nickname: text,
    dismissCustodialWarning: flag,
    implementation: (value) => value || 'lnd',
    host: text,
    port: text,
    macaroonHex: text,
    rune: text,
    certVerification: flag,
    enableTor: flag,
    photo: text,
    lndhubUrl: text,
    existingAccount: flag,
    username: text,
    password: text,
    pairingPhrase: text,
    mailboxServer: text,
    customMailboxServer: text,
    nostrWalletConnectUrl: text,
    seedPhrase: (value) => [...(value || [])],
    walletPassword: text,
    adminMacaroon: text,
    // The network pickers show an unset network as mainnet
    embeddedLndNetwork: (value) => value || 'mainnet',
    lndDir: text,
    isSqlite: flag,
    ldkMnemonic: text,
    ldkPassphrase: text,
    ldkNodeDir: text,
    ldkNetwork: (value) => value || 'mainnet',
    ldkEsploraServer: text,
    ldkRgsServer: text,
    // Not text: unset means the default scorer, '' means none
    ldkScorerUrl: (value) => value ?? null,
    ldkVssServer: (value) => value || DEFAULT_VSS_SERVER
};

export const WALLET_FORM_FIELDS = Object.keys(NORMALIZERS) as Array<
    keyof WalletFormValues
>;

// A copy of the form fields of a wallet config or of the form state, with
// values that mean the same made equal
export const normalizeWalletForm = (
    values: WalletFormValues
): NormalizedWalletForm => {
    const normalized = {} as NormalizedWalletForm;
    WALLET_FORM_FIELDS.forEach((field) => {
        const normalize = NORMALIZERS[field] as (value: unknown) => unknown;
        normalized[field] = normalize(values[field]);
    });
    return normalized;
};

export const isWalletFormUnchanged = (
    stored: NormalizedWalletForm | null,
    form: WalletFormValues
): boolean => !!stored && isEqual(stored, normalizeWalletForm(form));
