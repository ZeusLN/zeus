import { action, observable, runInAction } from 'mobx';
import { AppState, Platform } from 'react-native';
import { BiometryType } from 'react-native-biometrics';
import ReactNativeBlobUtil from 'react-native-blob-util';
import EncryptedStorage from 'react-native-encrypted-storage';
import isEqual from 'lodash/isEqual';
import omit from 'lodash/omit';

import BackendUtils from '../utils/BackendUtils';
import { getSupportedBiometryType } from '../utils/BiometricUtils';
import { keychainSurvivedReinstall } from '../utils/KeychainReinstallUtils';
import { localeString } from '../utils/LocaleUtils';
import { VerifierRecord, hasLockCredential } from '../utils/LockVerifierUtils';
import MigrationsUtils from '../utils/MigrationUtils';
import { SETTINGS_VERSION } from '../utils/SettingsVersion';
import { doTorRequest, RequestMethod } from '../utils/TorUtils';
import ValidationUtils from '../utils/ValidationUtils';
import {
    DEFAULT_SCORER_URL,
    DEFAULT_VSS_SERVER,
    getDefaultEsploraServer,
    getDefaultRgsServer,
    SupportedNetwork
} from '../utils/LdkNodeUtils';

import Storage, { getRawItem, KEY_PREFIX } from '../storage';

// lndhub
import LoginRequest from '../models/LoginRequest';

const LEGACY_STORAGE_KEY = 'zeus-settings';
export const STORAGE_KEY = 'zeus-settings-v2';

// Version stamp for the CONTENT of the settings blob (the storage key's
// -v2 suffix versions the key namespace, not the content). Defined in a
// dependency-free module so version-gating tests exercise the real
// value; re-exported here for consumers of the settings schema.
export { SETTINGS_VERSION };

export const LEGACY_CURRENCY_CODES_KEY = 'currency-codes';
export const CURRENCY_CODES_KEY = 'zeus-currency-codes';
export const FAVORITE_CURRENCIES_KEY = 'zeus-favorite-currencies';

export interface Node {
    host?: string;
    port?: string;
    url?: string;
    macaroonHex?: string;
    rune?: string;
    accessKey?: string;
    implementation?: string;
    certVerification: boolean;
    enableTor?: boolean;
    nickname?: string;
    dismissCustodialWarning: boolean;
    photo?: string;
    // LNC
    pairingPhrase?: string;
    mailboxServer?: string;
    customMailboxServer?: string;
    // NWC
    nostrWalletConnectUrl?: string;
    // Embedded LND
    seedPhrase?: string[];
    walletPassword?: string;
    adminMacaroon?: string;
    embeddedLndNetwork?: string;
    lndDir?: string;
    isSqlite?: boolean;
    // Embedded LDK Node
    ldkNetwork?: string;
    ldkNodeDir?: string;
    ldkMnemonic?: string;
    ldkPassphrase?: string;
    ldkEsploraServer?: string;
    ldkRgsServer?: string;
    ldkScorerUrl?: string;
    ldkVssServer?: string;
}

interface PrivacySettings {
    defaultBlockExplorer?: string;
    customBlockExplorer?: string;
    clipboard?: boolean;
    lurkerMode?: boolean;
    enableMempoolRates?: boolean;
    mempoolInstance?: string;
    customMempoolInstance?: string;
    // Stealth Mode (Android only)
    stealthMode?: boolean;
    stealthApp?: 'zeus' | 'calculator' | 'vpn' | 'qrscanner' | 'notepad';
    // Stealth unlock configuration
    stealthPinLength?: number; // Number of taps required (default 5)
    stealthVpnCountry?: string; // VPN unlock country
    stealthVpnServer?: string; // VPN unlock server
}

interface DisplaySettings {
    theme?: string;
    defaultView?: string;
    displayNickname?: boolean;
    bigKeypadButtons?: boolean;
    showAllDecimalPlaces?: boolean;
    removeDecimalSpaces?: boolean;
    showMillisatoshiAmounts?: boolean;
    dateFormat?: string;
    timeFormat?: string;
    showSeconds?: boolean;
}

export enum PosEnabled {
    Disabled = 'disabled',
    Square = 'square',
    Standalone = 'standalone'
}

export enum DefaultInvoiceType {
    Unified = 'unified',
    Lightning = 'lightning'
}

interface PosSettings {
    posEnabled?: PosEnabled;
    squareEnabled?: boolean;
    squareAccessToken?: string;
    squareLocationId?: string;
    merchantName?: string;
    confirmationPreference?: string;
    disableTips?: boolean;
    squareDevMode?: boolean;
    showKeypad?: boolean;
    taxPercentage?: string;
    enablePrinter?: boolean;
    defaultView?: string;
}

interface PaymentsSettings {
    defaultFeeMethod?: string; // deprecated
    defaultFeePercentage?: string;
    defaultFeeFixed?: string;
    timeoutSeconds?: string;
    preferredMempoolRate?: string;
    slideToPayThreshold: number;
    enableDonations?: boolean;
    defaultDonationPercentage?: number;
}

interface InvoicesSettings {
    addressType?: string;
    memo?: string;
    receiverName?: string;
    expiry?: string;
    timePeriod?: string;
    expirySeconds?: string;
    routeHints?: boolean;
    ampInvoice?: boolean;
    blindedPaths: boolean;
    showCustomPreimageField?: boolean;
    displayAmountOnInvoice?: boolean; // deprecated
    defaultInvoiceType?: DefaultInvoiceType;
}

interface ChannelsSettings {
    min_confs?: number;
    privateChannel: boolean;
    scidAlias: boolean;
    simpleTaprootChannel: boolean;
}

interface LightningAddressSettings {
    enabled: boolean;
    automaticallyAccept: boolean;
    automaticallyAcceptAttestationLevel: number; // deprecated (Zaplocker)
    automaticallyRequestOlympusChannels: boolean; // deprecated
    routeHints: boolean; // deprecated (Zaplocker)
    allowComments: boolean;
    zapReceiptsEnabled: boolean;
    nostrPrivateKey: string; // deprecated (Zaplocker)
    nostrRelays: Array<string>; // deprecated (Zaplocker)
    notifications: number;
    mintUrl: string; // Cashu
    posEnabled?: boolean; // ZEUS Pay+
}

interface Bolt12AddressSettings {
    localPart: string;
    offer?: string;
}

interface EcashSettings {
    enableCashu: boolean;
    enableMultiMint: boolean;
    automaticallySweep: boolean;
    sweepThresholdSats?: number;
    initialMintUrls?: string[];
}

interface SwapsSettings {
    hostMainnet: string;
    hostTestnet: string;
    customHost: string;
    proEnabled: boolean;
}

export interface Settings {
    // see SETTINGS_VERSION; absent on blobs predating the stamp
    settingsVersion?: number;
    nodes?: Array<Node>;
    selectedNode?: number;
    justDeletedWallet?: boolean;
    // Legacy plaintext lock credentials. Retained only so the
    // lock-verifier-hash migration can read and clear them; new code must use
    // the salted verifier records below and never write these.
    passphrase?: string;
    duressPassphrase?: string;
    pin?: string;
    duressPin?: string;
    // Salted PBKDF2 verifiers for the app lock (see utils/LockVerifierUtils).
    // Presence of pinVerifier vs passphraseVerifier also selects the lock UI.
    passphraseVerifier?: VerifierRecord;
    duressPassphraseVerifier?: VerifierRecord;
    pinVerifier?: VerifierRecord;
    duressPinVerifier?: VerifierRecord;
    scramblePin?: boolean;
    loginBackground?: boolean;
    authenticationAttempts?: number;
    fiatEnabled?: boolean;
    fiat?: string;
    fiatRatesSource: 'Zeus' | 'Yadio';
    locale?: string;
    privacy: PrivacySettings;
    display: DisplaySettings;
    pos: PosSettings;
    payments: PaymentsSettings;
    invoices: InvoicesSettings;
    channels: ChannelsSettings;
    isBiometryEnabled: boolean;
    supportedBiometryType?: BiometryType;
    lndHubLnAuthMode?: string;
    // Embedded node
    automaticDisasterRecoveryBackup: boolean;
    expressGraphSync: boolean;
    resetExpressGraphSyncOnStartup: boolean;
    bimodalPathfinding: boolean;
    graphSyncPromptNeverAsk: boolean;
    graphSyncPromptIgnoreOnce: boolean;
    dontAllowOtherPeers: boolean;
    neutrinoPeersMainnet: Array<string>;
    neutrinoPeersTestnet: Array<string>;
    zeroConfPeers: Array<string>;
    rescan: boolean;
    compactDb: boolean;
    recovery: boolean;
    // Data directories (lndDir / ldkNodeDir) of the restored wallets whose
    // recovery is still pending. Unset by versions that kept only the
    // install-wide flag (see utils/WalletRecoveryUtils.ts)
    recoveryWalletDirs?: string[];
    initialLoad: boolean;
    embeddedTor: boolean;
    feeEstimator: string;
    customFeeEstimator: string;
    speedloader: string;
    customSpeedloader: string;
    // LSP
    enableLSP: boolean;
    lspMainnet: string;
    lspTestnet: string;
    lspMutinynet: string;
    lspAccessKey: string;
    requestSimpleTaproot: boolean;
    //LSPS1
    lsps1RestMainnet: string;
    lsps1RestTestnet: string;
    lsps1RestMutinynet: string;
    lsps1PubkeyMainnet: string;
    lsps1PubkeyTestnet: string;
    lsps1PubkeyMutinynet: string;
    lsps1HostMainnet: string;
    lsps1HostTestnet: string;
    lsps1HostMutinynet: string;
    lsps1Token: string;
    lsps1ShowPurchaseButton?: boolean; // deprecated
    // LSPS2 (JIT channels on LDK Node)
    lsps2PubkeyMainnet?: string;
    lsps2PubkeyTestnet?: string;
    lsps2PubkeyMutinynet?: string;
    lsps2HostMainnet?: string;
    lsps2HostTestnet?: string;
    lsps2HostMutinynet?: string;
    lsps2Token?: string;
    // Who opens JIT channels on LDK Node; unset follows the default
    jitChannelProvider?: JitChannelProvider;
    // Swaps
    swaps: SwapsSettings;
    // Lightning Address
    lightningAddress: LightningAddressSettings;
    bolt12Address: Bolt12AddressSettings;
    selectNodeOnStartup: boolean;
    ecash: EcashSettings;
    networking?: NetworkingSettings;
}

interface NetworkingSettings {
    disableOfflineCheck?: boolean;
}

// Top-level settings keys that hold a nested group object (invoices,
// privacy, ...), as opposed to scalars and arrays such as nodes.
export type SettingsGroup = {
    [K in keyof Settings]-?: NonNullable<Settings[K]> extends any[]
        ? never
        : NonNullable<Settings[K]> extends object
        ? K
        : never;
}[keyof Settings];

export type SettingsGroupPatch<K extends SettingsGroup> = Partial<
    NonNullable<Settings[K]>
>;

// Delay before a debounced group write is persisted. Text inputs call
// updateSettingsGroupDebounced on every keystroke; each persisted write
// costs a keychain read and write (several hundred ms on a mid-range
// Android device), so only the value the user settles on is written.
export const SETTINGS_WRITE_DEBOUNCE_MS = 500;

export const FIAT_RATES_SOURCE_KEYS = [
    { key: 'ZEUS', value: 'Zeus' },
    { key: 'Yadio', value: 'Yadio' }
];

export const BLOCK_EXPLORER_KEYS = [
    { key: 'mempool.space', value: 'mempool.space' },
    { key: 'blockstream.info', value: 'blockstream.info' },
    {
        key: 'Custom',
        translateKey: 'views.Settings.Privacy.BlockExplorer.custom',
        value: 'Custom'
    }
];

export const DEFAULT_MEMPOOL_INSTANCE = 'electrs.zeusln.com';

export const MEMPOOL_INSTANCE_KEYS = [
    { key: 'electrs.zeusln.com', value: 'electrs.zeusln.com' },
    { key: 'mempool.space', value: 'mempool.space' },
    {
        key: 'Custom',
        translateKey: 'general.custom',
        value: 'Custom'
    }
];

export const MEMPOOL_RATES_KEYS = [
    {
        key: 'Fastest fee',
        value: 'fastestFee',
        translateKey: 'views.EditFee.fastestFee'
    },
    {
        key: 'Half hour fee',
        value: 'halfHourFee',
        translateKey: 'views.EditFee.halfHourFee'
    },
    {
        key: 'Hour fee',
        value: 'hourFee',
        translateKey: 'views.EditFee.hourFee'
    },
    {
        key: 'Minimum fee',
        value: 'minimumFee',
        translateKey: 'views.EditFee.minimumFee'
    }
];

export const DEFAULT_FEE_ESTIMATOR =
    'https://nodes.lightning.computer/fees/v1/btc-fee-estimates.json';

export const FEE_ESTIMATOR_KEYS = [
    {
        key: 'lightning.computer',
        value: 'https://nodes.lightning.computer/fees/v1/btc-fee-estimates.json'
    },
    {
        key: 'strike.me',
        value: 'https://bitcoinchainfees.strike.me/v1/fee-estimates'
    },
    {
        key: 'Custom',
        translateKey: 'views.Settings.Privacy.BlockExplorer.custom',
        value: 'Custom'
    }
];

export const SWAP_HOST_KEYS_MAINNET = [
    {
        key: 'SATS Routing',
        value: 'https://satsrouting.exchange/v2',
        pro: false,
        supportsRescue: true
    },
    {
        key: 'Coinos',
        value: 'https://swap.coinos.io/v2',
        pro: false,
        supportsRescue: true
    },
    {
        key: 'Custom',
        translateKey: 'views.Settings.Privacy.BlockExplorer.custom',
        value: 'Custom',
        pro: true,
        supportsRescue: true
    }
];

export const SWAP_HOST_KEYS_TESTNET = [
    {
        key: 'Boltz',
        value: 'https://api.testnet.boltz.exchange/v2',
        pro: false,
        supportsRescue: true
    },
    {
        key: 'Custom',
        translateKey: 'views.Settings.Privacy.BlockExplorer.custom',
        value: 'Custom',
        pro: true,
        supportsRescue: true
    }
];

export const DEFAULT_SPEEDLOADER = 'https://egs.lnze.us/';

export const SPEEDLOADER_KEYS = [
    {
        key: 'ZEUS',
        value: 'https://egs.lnze.us/'
    },
    {
        key: 'Blixt',
        value: 'https://primer.blixtwallet.com/'
    },
    {
        key: 'Custom',
        translateKey: 'views.Settings.Privacy.BlockExplorer.custom',
        value: 'Custom'
    }
];

export const INTERFACE_KEYS: {
    key: string;
    value: string;
    isHeader?: boolean;
}[] = [
    { key: 'On-device', value: '', isHeader: true },
    { key: 'LDK Node', value: 'ldk-node' },
    { key: 'Embedded LND', value: 'embedded-lnd' },
    { key: 'Remote', value: '', isHeader: true },
    { key: 'LND (REST)', value: 'lnd' },
    { key: 'LND (Lightning Node Connect)', value: 'lightning-node-connect' },
    { key: 'Core Lightning (CLNRest)', value: 'cln-rest' },
    { key: 'Nostr Wallet Connect', value: 'nostr-wallet-connect' },
    { key: 'LNDHub', value: 'lndhub' }
];

export type Implementations =
    | 'embedded-lnd'
    | 'ldk-node'
    | 'lnd'
    | 'lightning-node-connect'
    | 'cln-rest'
    | 'lndhub'
    | 'nostr-wallet-connect';

export const EMBEDDED_NODE_NETWORK_KEYS = [
    { key: 'Mainnet', translateKey: 'network.mainnet', value: 'mainnet' },
    { key: 'Testnet', translateKey: 'network.testnet', value: 'testnet' },
    {
        key: 'Mutinynet',
        translateKey: 'network.mutinynet',
        value: 'mutinynet'
    }
];

export const LDK_VSS_SERVER_KEYS = [
    { key: 'ZEUS', value: DEFAULT_VSS_SERVER },
    { key: 'Custom', translateKey: 'general.custom', value: 'custom' }
];

export const LNC_MAILBOX_KEYS = [
    {
        key: 'mailbox.terminal.lightning.today:443',
        value: 'mailbox.terminal.lightning.today:443'
    },
    {
        key: 'lnc.zeusln.app:443',
        value: 'lnc.zeusln.app:443'
    },
    { key: 'Custom defined mailbox', value: 'custom-defined' }
];

// How long to wait for an LNC mailbox session before reporting an error. The
// native client keeps redialing after that; this only bounds how long the
// wallet shows as connecting.
const LNC_CONNECT_POLL_INTERVAL_MS = 500;
const LNC_CONNECT_MAX_POLLS = 120; // 60s

export const LOCALE_KEYS = [
    { key: 'en', value: 'English' },
    { key: 'es', value: 'Español' },
    { key: 'pt', value: 'Português' },
    { key: 'fr', value: 'Français' },
    { key: 'cs', value: 'Čeština' },
    { key: 'sk', value: 'Slovenčina' },
    { key: 'de', value: 'Deutsch' },
    { key: 'pl', value: 'Polski' },
    { key: 'tr', value: 'Türkçe' },
    { key: 'hu', value: 'magyar nyelv' },
    { key: 'zh', value: '简体中文' },
    { key: 'nl', value: 'Nederlands' },
    { key: 'nb', value: 'Bokmål' },
    { key: 'sv', value: 'Svenska' },
    { key: 'th', value: 'ภาษาไทย' },
    { key: 'uk', value: 'украї́нська мо́ва' },
    { key: 'ro', value: 'Limba română' },
    { key: 'el', value: 'Ελληνικά' },
    { key: 'fa', value: 'زبان فارسي' },
    { key: 'sl', value: 'Slovenski jezik' },
    { key: 'ru', value: 'русский язык' },
    { key: 'fi', value: 'Suomen kieli' },
    { key: 'it', value: 'Italiano' },
    { key: 'vi', value: 'Tiếng Việt' },
    { key: 'jp', value: '日本語' },
    { key: 'he', value: 'עִבְרִית' },
    { key: 'hr', value: 'Hrvatski' },
    { key: 'ko', value: '한국어' },
    { key: 'sw', value: 'Kiswahili' },
    { key: 'hi_IN', value: 'हिन्दी' },
    { key: 'zh_TW', value: '台灣華語' },
    { key: 'bg', value: 'Български' },
    { key: 'id', value: 'Bahasa Indonesia' }
];

// this mapping is only for migration and does not need to be updated when new languages are added
export const localeMigrationMapping: { [oldLocale: string]: string } = {
    English: 'en',
    Español: 'es',
    Português: 'pt',
    Français: 'fr',
    Čeština: 'cs',
    Slovenčina: 'sk',
    Deutsch: 'de',
    Polski: 'pl',
    Türkçe: 'tr',
    'magyar nyelv': 'hu',
    简体中文: 'zh',
    Nederlands: 'nl',
    Bokmål: 'nb',
    Svenska: 'sv',
    ภาษาไทย: 'th',
    'украї́нська мо́ва': 'uk',
    'Limba română': 'ro',
    Ελληνικά: 'el',
    'زبان فارسي': 'fa',
    'Slovenski jezik': 'sl',
    'русский язык': 'ru',
    'Suomen kieli': 'fi',
    Italiano: 'it',
    'Tiếng Việt': 'vi',
    日本語: 'jp',
    עִבְרִית: 'he',
    Hrvatski: 'hr'
};

export const CURRENCY_KEYS = [
    {
        key: 'US Dollar',
        value: 'USD',
        flag: '🇺🇸',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Japanese Yen',
        value: 'JPY',
        flag: '🇯🇵',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Chinese Yuan',
        value: 'CNY',
        flag: '🇨🇳',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Singapore Dollar',
        value: 'SGD',
        flag: '🇸🇬',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Hong Kong Dollar',
        value: 'HKD',
        flag: '🇭🇰',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Canadian Dollar',
        value: 'CAD',
        flag: '🇨🇦',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'New Zealand Dollar',
        value: 'NZD',
        flag: '🇳🇿',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Australian Dollar',
        value: 'AUD',
        flag: '🇦🇺',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Chilean Peso',
        value: 'CLP',
        flag: '🇨🇱',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Great British Pound',
        value: 'GBP',
        flag: '🇬🇧',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Danish Krone',
        value: 'DKK',
        flag: '🇩🇰',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Swedish Krona',
        value: 'SEK',
        flag: '🇸🇪',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Icelandic Krona',
        value: 'ISK',
        flag: '🇮🇸',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Swiss Franc',
        value: 'CHF',
        flag: '🇨🇭',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Brazilian Real',
        value: 'BRL',
        flag: '🇧🇷',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Eurozone Euro',
        value: 'EUR',
        flag: '🇪🇺',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Russian Ruble',
        value: 'RUB',
        flag: '🇷🇺',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Polish Złoty',
        value: 'PLN',
        flag: '🇵🇱',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Thai Baht',
        value: 'THB',
        flag: '🇹🇭',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'South Korean Won',
        value: 'KRW',
        flag: '🇰🇷',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'New Taiwan Dollar',
        value: 'TWD',
        flag: '🇹🇼',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Czech Koruna',
        value: 'CZK',
        flag: '🇨🇿',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Hungarian Forint',
        value: 'HUF',
        flag: '🇭🇺',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Indian Rupee',
        value: 'INR',
        flag: '🇮🇳',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Turkish Lira',
        value: 'TRY',
        flag: '🇹🇷',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Nigerian Naira',
        value: 'NGN',
        flag: '🇳🇬',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Argentine Peso',
        value: 'ARS',
        flag: '🇦🇷',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Israeli New Shekel',
        value: 'ILS',
        flag: '🇮🇱',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Lebanese Pound',
        value: 'LBP',
        flag: '🇱🇧',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Malaysian Ringgit',
        value: 'MYR',
        flag: '🇲🇾',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Ukrainian Hryvnia',
        value: 'UAH',
        flag: '🇺🇦',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Jamaican Dollar',
        value: 'JMD',
        flag: '🇯🇲',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Colombian Peso',
        value: 'COP',
        flag: '🇨🇴',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Mexican Peso',
        value: 'MXN',
        flag: '🇲🇽',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Venezuelan Bolivar',
        value: 'VES',
        flag: '🇻🇪',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Tanzanian Shilling',
        value: 'TZS',
        flag: '🇹🇿',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Qatari Riyal',
        value: 'QAR',
        flag: '🇶🇦',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Tunisian Dinar',
        value: 'TND',
        flag: '🇹🇳',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Norwegian Krone',
        value: 'NOK',
        flag: '🇳🇴',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'United Arab Emirates Dirham',
        value: 'AED',
        flag: '🇦🇪',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Trinidad & Tobago Dollar',
        value: 'TTD',
        flag: '🇹🇹',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Philippine Peso',
        value: 'PHP',
        flag: '🇵🇭',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Indonesian Rupiah',
        value: 'IDR',
        flag: '🇮🇩',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Romanian Leu',
        value: 'RON',
        flag: '🇷🇴',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Congolese Franc',
        value: 'CDF',
        flag: '🇨🇩',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Central African CFA franc',
        value: 'XAF',
        flag: '🇨🇲🇨🇫🇹🇩🇨🇬🇬🇶🇬🇦',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'West African CFA franc',
        value: 'XOF',
        flag: '🇧🇯🇧🇫🇨🇮🇬🇼🇲🇱🇳🇪🇸🇳🇹🇬',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Kenyan Shilling',
        value: 'KES',
        flag: '🇰🇪',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Ugandan Shilling',
        value: 'UGX',
        flag: '🇺🇬',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'South African Rand',
        value: 'ZAR',
        flag: '🇿🇦',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Cuban Peso',
        value: 'CUP',
        flag: '🇨🇺',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Dominican Peso',
        value: 'DOP',
        flag: '🇩🇴',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Belize Dollar',
        value: 'BZD',
        flag: '🇧🇿',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Bolivian Boliviano',
        value: 'BOB',
        flag: '🇧🇴',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Costa Rican Colón',
        value: 'CRC',
        flag: '🇨🇷',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Guatemalan Quetzal',
        value: 'GTQ',
        flag: '🇬🇹',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Nicaraguan Córdoba',
        value: 'NIO',
        flag: '🇳🇮',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Paraguayan Guaraní',
        value: 'PYG',
        flag: '🇵🇾',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Uruguayan Peso',
        value: 'UYU',
        flag: '🇺🇾',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Mauritanian Ouguiya',
        value: 'MRU',
        flag: '🇲🇷',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Albanian Lek',
        value: 'ALL',
        flag: '🇦🇱',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Netherlands Antillean Guilder',
        value: 'ANG',
        flag: '🇳🇱',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Angolan Kwanza',
        value: 'AOA',
        flag: '🇦🇴',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Bangladeshi Takka',
        value: 'BDT',
        flag: '🇧🇩',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Bulgarian Lev',
        value: 'BGN',
        flag: '🇧🇬',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Bahraini Dinar',
        value: 'BHD',
        flag: '🇧🇭',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Burundian Franc',
        value: 'BIF',
        flag: '🇧🇮',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Bermudan Dollar',
        value: 'BMD',
        flag: '🇧🇲',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Botswanan Pula',
        value: 'BWP',
        flag: '🇧🇼',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Djiboutian Franc',
        value: 'DJF',
        flag: '🇩🇯',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Algerian Dinar',
        value: 'DZD',
        flag: '🇩🇿',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Egyptian Pound',
        value: 'EGP',
        flag: '🇪🇬',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Ethiopian Birr',
        value: 'ETB',
        flag: '🇪🇹',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Georgian Lari',
        value: 'GEL',
        flag: '🇬🇪',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Ghanaian Cedi',
        value: 'GHS',
        flag: '🇬🇭',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Guinean Franc',
        value: 'GNF',
        flag: '🇬🇳',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Honduran Lempira',
        value: 'HNL',
        flag: '🇭🇳',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Iranian Rial',
        value: 'IRR',
        flag: '🇮🇷',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Jordanian Dinar',
        value: 'JOD',
        flag: '🇯🇴',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Kyrgystani Som',
        value: 'KGS',
        flag: '🇰🇬',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Kazakhstani Tenge',
        value: 'KZT',
        flag: '🇰🇿',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Sri Lankan Rupee',
        value: 'LKR',
        flag: '🇱🇰',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Moroccan Dirham',
        value: 'MAD',
        flag: '🇲🇦',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Malagasy Ariar',
        value: 'MGA',
        flag: '🇲🇬',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Namibian Dollar',
        value: 'NAD',
        flag: '🇳🇦',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Nepalese Rupee',
        value: 'NPR',
        flag: '🇳🇵',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Panamanian Balboa',
        value: 'PAB',
        flag: '🇵🇦',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Peruvian Sol',
        value: 'PEN',
        flag: '🇵🇪',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Pakistani Rupee',
        value: 'PKR',
        flag: '🇵🇰',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Serbian Dinar',
        value: 'RSD',
        flag: '🇷🇸',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Rwandan Franc',
        value: 'RWF',
        flag: '🇷🇼',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Uzbekistani Sum',
        value: 'UZS',
        flag: '🇺🇿',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Vietnamese Dong',
        value: 'VND',
        flag: '🇻🇳',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Zambian Kwacha',
        value: 'ZMW',
        flag: '🇿🇲',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Malawian Kwacha',
        value: 'MWK',
        flag: '🇲🇼',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Lesotho Loti',
        value: 'LSL',
        flag: '🇱🇸',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Swazi Lilangeni',
        value: 'SZL',
        flag: '🇸🇿',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Saudi Riyal',
        value: 'SAR',
        flag: '🇸🇦',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Omani Rial',
        value: 'OMR',
        flag: '🇴🇲',
        supportedSources: ['Zeus', 'Yadio']
    },
    // {
    //     key: 'Kuwaiti Dinar',
    //     value: 'KWD',
    //     flag: '🇰🇼',
    //     supportedSources: ['Zeus', 'Yadio']
    // },
    {
        key: 'Gold',
        value: 'XAU',
        supportedSources: ['Zeus', 'Yadio']
    },
    {
        key: 'Silver',
        value: 'XAG',
        supportedSources: ['Zeus', 'Yadio']
    }
];

export const THEME_KEYS = [
    { key: 'Kyriaki', value: 'kyriaki' },
    { key: 'Dark', translateKey: 'views.Settings.Theme.dark', value: 'dark' },
    {
        key: 'Light',
        translateKey: 'views.Settings.Theme.light',
        value: 'light'
    },
    {
        key: 'Blacked Out',
        translateKey: 'views.Settings.Theme.blacked-out',
        value: 'blacked-out'
    },
    {
        key: 'Scarlet',
        translateKey: 'views.Settings.Theme.scarlet',
        value: 'scarlet'
    },
    {
        key: 'Memberberry',
        translateKey: 'views.Settings.Theme.purple',
        value: 'purple'
    },
    {
        key: 'Blueberry',
        translateKey: 'views.Settings.Theme.blueberry',
        value: 'blueberry'
    },
    {
        key: 'Deep Purple',
        translateKey: 'views.Settings.Theme.deep-purple',
        value: 'deep-purple'
    },
    {
        key: 'Deadpool',
        translateKey: 'views.Settings.Theme.deadpool',
        value: 'deadpool'
    },
    {
        key: 'Mighty',
        translateKey: 'views.Settings.Theme.mighty',
        value: 'mighty'
    },
    {
        key: 'Green',
        translateKey: 'views.Settings.Theme.green',
        value: 'green'
    },
    { key: 'Pub', translateKey: 'views.Settings.Theme.pub', value: 'pub' },
    {
        key: 'Popsicle',
        translateKey: 'views.Settings.Theme.popsicle',
        value: 'popsicle'
    },
    {
        key: 'Nostrich',
        translateKey: 'views.Settings.Theme.nostrich',
        value: 'nostrich'
    },
    {
        key: 'Orange Cream Soda',
        translateKey: 'views.Settings.Theme.orange-cream-soda',
        value: 'orange-cream-soda'
    },
    {
        key: 'Red Metallic',
        translateKey: 'views.Settings.Theme.red-metallic',
        value: 'red-metallic'
    },
    {
        key: 'Radioactive',
        translateKey: 'views.Settings.Theme.radioactive',
        value: 'radioactive'
    },
    {
        key: 'Spooky',
        translateKey: 'views.Settings.Theme.spooky',
        value: 'orange'
    },
    {
        key: 'Gilded',
        translateKey: 'views.Settings.Theme.gilded',
        value: 'gilded'
    },
    {
        key: 'Ember',
        translateKey: 'views.Settings.Theme.ember',
        value: 'ember'
    }
];

// Themes whose palettes were removed from utils/ThemeUtils.ts. A settings
// blob still holding one of these would render with the Dark fallback
// palette and match no picker entry, so MigrationUtils.applyRetiredThemes
// moves it to DEFAULT_THEME. Frozen with settings version 3: a later
// removal takes its own list and a new version.
export const RETIRED_THEMES = ['junkie', 'bpm', 'desert', 'mint', 'watermelon'];

export const DEFAULT_VIEW_KEYS = [
    {
        key: 'Balance',
        translateKey: 'views.Settings.Display.DefaultView.balance',
        value: 'Balance'
    },
    {
        key: 'Keypad',
        translateKey: 'views.Settings.Display.DefaultView.keypad',
        value: 'Keypad'
    }
];

export const DATE_FORMAT_KEYS = [
    {
        key: 'Default',
        translateKey: 'views.Settings.DateTime.DateFormat.default',
        value: 'default'
    },
    { key: 'YYYY-MM-DD', value: 'iso' },
    { key: 'DD/MM/YYYY', value: 'dmy' },
    { key: 'MM/DD/YYYY', value: 'mdy' }
];

export const TIME_FORMAT_KEYS = [
    {
        key: '24-hour',
        translateKey: 'views.Settings.DateTime.TimeFormat.24h',
        value: '24h'
    },
    {
        key: '12-hour',
        translateKey: 'views.Settings.DateTime.TimeFormat.12h',
        value: '12h'
    }
];

export const DEFAULT_VIEW_KEYS_POS = [
    {
        key: 'Products',
        translateKey: 'views.Settings.POS.Products',
        value: 'Products'
    },
    {
        key: 'POS Keypad',
        translateKey: 'views.Settings.POS.Keypad',
        value: 'POS Keypad'
    }
];

export const DEFAULT_INVOICE_TYPE_KEYS = [
    {
        key: 'Unified',
        translateKey: 'general.unified',
        value: DefaultInvoiceType.Unified
    },
    {
        key: 'Lightning',
        translateKey: 'general.lightning',
        value: DefaultInvoiceType.Lightning
    }
];

export const DEFAULT_THEME = 'kyriaki';
export const DEFAULT_FIAT = 'USD';
export const DEFAULT_FIAT_RATES_SOURCE = 'Zeus';
export const DEFAULT_LOCALE = 'English';

export const POS_CONF_PREF_KEYS = [
    { key: '0 conf', translateKey: 'views.Settings.POS.0conf', value: '0conf' },
    { key: '1 conf', translateKey: 'views.Settings.POS.1conf', value: '1conf' },
    {
        key: 'LN only',
        translateKey: 'views.Settings.POS.lnOnly',
        value: 'lnOnly'
    }
];

export const POS_ENABLED_KEYS = [
    {
        key: 'Disabled',
        translateKey: 'general.disabled',
        value: PosEnabled.Disabled
    },
    {
        key: 'Standalone',
        translateKey: 'views.Settings.POS.standalone',
        value: PosEnabled.Standalone
    },
    { key: 'Square', value: PosEnabled.Square }
];

export const LNDHUB_AUTH_MODES = [
    { key: 'BlueWallet', value: 'BlueWallet' },
    { key: 'Alby', value: 'Alby' }
];

export const DEFAULT_LSP_MAINNET = 'https://flow.zeuslsp.com';
export const DEFAULT_LSP_TESTNET = 'https://flow.testnet.zeuslsp.com';

// LSPS1 REST
export const DEFAULT_LSPS1_REST_MAINNET = 'https://lsps1.zeuslsp.com';
export const DEFAULT_LSPS1_REST_TESTNET = 'https://lsps1.testnet.zeuslsp.com';

export const DEFAULT_LSPS1_PUBKEY_MAINNET =
    '031b301307574bbe9b9ac7b79cbe1700e31e544513eae0b5d7497483083f99e581';
export const DEFAULT_LSPS1_PUBKEY_TESTNET =
    '03e84a109cd70e57864274932fc87c5e6434c59ebb8e6e7d28532219ba38f7f6df';
export const DEFAULT_LSPS1_HOST_MAINNET = '45.79.192.236:9735';
export const DEFAULT_LSPS1_HOST_TESTNET = '139.144.22.237:9735';

export const DEFAULT_LSP_MUTINYNET = 'https://flow.mutinynet.zeuslsp.com';
export const DEFAULT_LSPS1_REST_MUTINYNET =
    'https://lsps1.mutinynet.zeuslsp.com';
export const DEFAULT_LSPS1_PUBKEY_MUTINYNET =
    '032ae843e4d7d177f151d021ac8044b0636ec72b1ce3ffcde5c04748db2517ab03';
export const DEFAULT_LSPS1_HOST_MUTINYNET = '45.79.201.241:9735';

export type LspNetwork =
    | string
    | {
          isMutinynet: boolean;
          isTestNet: boolean;
          isRegTest?: boolean;
          isSigNet?: boolean;
      };

// LSPS2 LSPs for LDK Node JIT channels. Empty until ZEUS runs an LDK-based
// LSP: LDK wallets keep using Flow unless the user sets one. Kept out of
// DEFAULT_SETTINGS so a later default reaches existing users.
// Don't fill these before the JIT fee has a cap: LdkNode.createInvoice lets
// the LSP's opening fee reach the whole amount less 1 msat, and the fee is
// only shown once the invoice exists.
export const DEFAULT_LSPS2_PUBKEY_MAINNET = '';
export const DEFAULT_LSPS2_HOST_MAINNET = '';
export const DEFAULT_LSPS2_PUBKEY_TESTNET = '';
export const DEFAULT_LSPS2_HOST_TESTNET = '';
export const DEFAULT_LSPS2_PUBKEY_MUTINYNET = '';
export const DEFAULT_LSPS2_HOST_MUTINYNET = '';

export type JitChannelProvider = 'flow' | 'lsps2';

// Kept out of DEFAULT_SETTINGS like DEFAULT_LSPS2_*, so changing it reaches
// every user who never picked a provider
export const DEFAULT_JIT_CHANNEL_PROVIDER: JitChannelProvider = 'lsps2';

export const getJitChannelProvider = (settings: Settings): JitChannelProvider =>
    settings.jitChannelProvider ?? DEFAULT_JIT_CHANNEL_PROVIDER;

/**
 * Select LSP config values for a given network.
 * Accepts either a network string
 * ('mainnet'|'testnet'|'signet'|'regtest'|'mutinynet') or NodeInfo-style
 * flags ({ isMutinynet, isTestNet, isRegTest, isSigNet }).
 *
 * ZEUS runs no LSP on regtest or on a signet other than Mutinynet, so those
 * networks have no defaults: every value is empty unless the user changed
 * the mainnet setting, which these networks share, from its default (for
 * example to a local test LSP). Callers treat an empty value as "no LSP",
 * so a regtest or signet node is not sent to the mainnet LSP (#5681).
 */
export function getLspConfigForNetwork(
    settings: Settings,
    network: LspNetwork
): {
    flowHost: string;
    lsps1Rest: string;
    lsps1Pubkey: string;
    lsps1Host: string;
    defaultPubkey: string;
    defaultFlowHost: string;
    defaultLsps1Rest: string;
    defaultLsps1Host: string;
    lsps2Pubkey: string;
    lsps2Host: string;
    defaultLsps2Pubkey: string;
    defaultLsps2Host: string;
} {
    const isMutinynet =
        typeof network === 'string'
            ? network === 'mutinynet'
            : network.isMutinynet;
    const isTestnet =
        typeof network === 'string' ? network === 'testnet' : network.isTestNet;
    // LDK Node sets isSigNet on Mutinynet too, which is handled first below
    const hasNoLsp =
        typeof network === 'string'
            ? network === 'regtest' || network === 'signet'
            : !!network.isRegTest || !!network.isSigNet;

    if (isMutinynet) {
        return {
            flowHost: settings.lspMutinynet || DEFAULT_LSP_MUTINYNET,
            lsps1Rest:
                settings.lsps1RestMutinynet || DEFAULT_LSPS1_REST_MUTINYNET,
            lsps1Pubkey:
                settings.lsps1PubkeyMutinynet || DEFAULT_LSPS1_PUBKEY_MUTINYNET,
            lsps1Host:
                settings.lsps1HostMutinynet || DEFAULT_LSPS1_HOST_MUTINYNET,
            defaultPubkey: DEFAULT_LSPS1_PUBKEY_MUTINYNET,
            defaultFlowHost: DEFAULT_LSP_MUTINYNET,
            defaultLsps1Rest: DEFAULT_LSPS1_REST_MUTINYNET,
            defaultLsps1Host: DEFAULT_LSPS1_HOST_MUTINYNET,
            defaultLsps2Pubkey: DEFAULT_LSPS2_PUBKEY_MUTINYNET,
            defaultLsps2Host: DEFAULT_LSPS2_HOST_MUTINYNET,
            lsps2Pubkey:
                settings.lsps2PubkeyMutinynet || DEFAULT_LSPS2_PUBKEY_MUTINYNET,
            lsps2Host:
                settings.lsps2HostMutinynet || DEFAULT_LSPS2_HOST_MUTINYNET
        };
    }
    if (isTestnet) {
        return {
            flowHost: settings.lspTestnet || DEFAULT_LSP_TESTNET,
            lsps1Rest: settings.lsps1RestTestnet || DEFAULT_LSPS1_REST_TESTNET,
            lsps1Pubkey:
                settings.lsps1PubkeyTestnet || DEFAULT_LSPS1_PUBKEY_TESTNET,
            lsps1Host: settings.lsps1HostTestnet || DEFAULT_LSPS1_HOST_TESTNET,
            defaultPubkey: DEFAULT_LSPS1_PUBKEY_TESTNET,
            defaultFlowHost: DEFAULT_LSP_TESTNET,
            defaultLsps1Rest: DEFAULT_LSPS1_REST_TESTNET,
            defaultLsps1Host: DEFAULT_LSPS1_HOST_TESTNET,
            defaultLsps2Pubkey: DEFAULT_LSPS2_PUBKEY_TESTNET,
            defaultLsps2Host: DEFAULT_LSPS2_HOST_TESTNET,
            lsps2Pubkey:
                settings.lsps2PubkeyTestnet || DEFAULT_LSPS2_PUBKEY_TESTNET,
            lsps2Host: settings.lsps2HostTestnet || DEFAULT_LSPS2_HOST_TESTNET
        };
    }
    if (hasNoLsp) {
        const custom = (value: string, mainnetDefault: string) =>
            value && value !== mainnetDefault ? value : '';
        return {
            flowHost: custom(settings.lspMainnet, DEFAULT_LSP_MAINNET),
            lsps1Rest: custom(
                settings.lsps1RestMainnet,
                DEFAULT_LSPS1_REST_MAINNET
            ),
            lsps1Pubkey: custom(
                settings.lsps1PubkeyMainnet,
                DEFAULT_LSPS1_PUBKEY_MAINNET
            ),
            lsps1Host: custom(
                settings.lsps1HostMainnet,
                DEFAULT_LSPS1_HOST_MAINNET
            ),
            defaultPubkey: '',
            defaultFlowHost: '',
            defaultLsps1Rest: '',
            defaultLsps1Host: '',
            lsps2Pubkey: custom(
                settings.lsps2PubkeyMainnet || '',
                DEFAULT_LSPS2_PUBKEY_MAINNET
            ),
            lsps2Host: custom(
                settings.lsps2HostMainnet || '',
                DEFAULT_LSPS2_HOST_MAINNET
            ),
            defaultLsps2Pubkey: '',
            defaultLsps2Host: ''
        };
    }
    return {
        flowHost: settings.lspMainnet || DEFAULT_LSP_MAINNET,
        lsps1Rest: settings.lsps1RestMainnet || DEFAULT_LSPS1_REST_MAINNET,
        lsps1Pubkey:
            settings.lsps1PubkeyMainnet || DEFAULT_LSPS1_PUBKEY_MAINNET,
        lsps1Host: settings.lsps1HostMainnet || DEFAULT_LSPS1_HOST_MAINNET,
        defaultPubkey: DEFAULT_LSPS1_PUBKEY_MAINNET,
        defaultFlowHost: DEFAULT_LSP_MAINNET,
        defaultLsps1Rest: DEFAULT_LSPS1_REST_MAINNET,
        defaultLsps1Host: DEFAULT_LSPS1_HOST_MAINNET,
        defaultLsps2Pubkey: DEFAULT_LSPS2_PUBKEY_MAINNET,
        defaultLsps2Host: DEFAULT_LSPS2_HOST_MAINNET,
        lsps2Pubkey:
            settings.lsps2PubkeyMainnet || DEFAULT_LSPS2_PUBKEY_MAINNET,
        lsps2Host: settings.lsps2HostMainnet || DEFAULT_LSPS2_HOST_MAINNET
    };
}

/**
 * The peers an LDK Node wallet accepts 0-conf channels from: the network's
 * Flow LSP, and the configured LSPS1 peer when it is another node. Empty on
 * a network with no LSP and no configured peer.
 */
export function getTrustedZeroConfPeers(config: {
    defaultPubkey: string;
    lsps1Pubkey: string;
    lsps1Host: string;
}): string[] {
    const peers = config.defaultPubkey ? [config.defaultPubkey] : [];
    if (
        config.lsps1Pubkey &&
        config.lsps1Host &&
        config.lsps1Pubkey !== config.defaultPubkey
    ) {
        peers.push(config.lsps1Pubkey);
    }
    return peers;
}

/**
 * Whether the configured LSPS1 peer is still ZEUS's own Olympus node, for
 * screens that reach the LSP over the peer transport rather than REST.
 * The pubkey is the whole test: the handshake proves the remote holds that
 * key, so a custom host either reaches Olympus or fails to connect. Matches
 * LSPStore.isOlympus and the fixed aliases in ChannelsStore.
 */
export function isOlympusPeer(
    settings: Settings,
    network: LspNetwork
): boolean {
    const config = getLspConfigForNetwork(settings, network);
    // A network without an LSP has no default to match
    return (
        !!config.defaultPubkey && config.lsps1Pubkey === config.defaultPubkey
    );
}

interface LdkNodeLsp {
    nodeId: string;
    address: string;
    token: string | null;
}

export interface LdkNodeLspConfig {
    lsps1Config?: LdkNodeLsp;
    lsps2Config?: LdkNodeLsp;
    trustedPeers0conf: string[];
}

export function getLdkNodeLspConfig(
    settings: Settings,
    network: string | { isMutinynet: boolean; isTestNet: boolean }
): LdkNodeLspConfig {
    const lspConfig = getLspConfigForNetwork(settings, network);

    // ldk-node aborts the app on iOS if it can't parse a peer, and the
    // settings screens save as the user types, so only valid values pass
    const lsps1Pubkey = lspConfig.lsps1Pubkey.trim().toLowerCase();
    const lsps1Host = lspConfig.lsps1Host.trim();
    const lsps1Config =
        ValidationUtils.isValidPeerPubkey(lsps1Pubkey) &&
        ValidationUtils.isValidPeerAddress(lsps1Host)
            ? {
                  nodeId: lsps1Pubkey,
                  address: lsps1Host,
                  token: settings.lsps1Token || null
              }
            : undefined;

    // only the LSPS1 node ldk-node is given is trusted
    const trustedPeers0conf = getTrustedZeroConfPeers({
        defaultPubkey: lspConfig.defaultPubkey,
        lsps1Pubkey: lsps1Config?.nodeId ?? '',
        lsps1Host: lsps1Config?.address ?? ''
    });

    // With Flow chosen the LSPS2 LSP is left out, so the LSPS1 node stays the
    // LSPS2 source: ldk-node lets only that source's channels carry a full
    // HTLC in flight, and Flow sends most of a new channel in one HTLC.
    const lsps2Pubkey = lspConfig.lsps2Pubkey.trim().toLowerCase();
    const lsps2Host = lspConfig.lsps2Host.trim();
    const lsps2Config =
        getJitChannelProvider(settings) === 'lsps2' &&
        ValidationUtils.isValidPeerPubkey(lsps2Pubkey) &&
        ValidationUtils.isValidPeerAddress(lsps2Host)
            ? {
                  nodeId: lsps2Pubkey,
                  address: lsps2Host,
                  token: settings.lsps2Token || null
              }
            : undefined;

    if (lsps2Config && !trustedPeers0conf.includes(lsps2Config.nodeId)) {
        trustedPeers0conf.push(lsps2Config.nodeId);
    }

    return { lsps1Config, lsps2Config, trustedPeers0conf };
}

// Swaps
export const DEFAULT_SWAP_HOST_MAINNET = 'https://satsrouting.exchange/v2';
export const DEFAULT_SWAP_HOST_TESTNET =
    'https://api.testnet.boltz.exchange/v2';
// Retired ZEUS swap server hosts, migrated to the default host
export const LEGACY_ZEUS_SWAP_HOST_MAINNET = 'https://swaps.zeuslsp.com/api/v2';
export const LEGACY_ZEUS_SWAP_HOST_TESTNET =
    'https://testnet-swaps.zeuslsp.com/api/v2';
// Swap providers that are no longer usable; users pinned to one are moved back
// to the default host by MigrationUtils.applyRetiredSwapHosts. One list per
// settings version: a list is frozen once a build stamping its version ships,
// so a later retirement takes a new list under a new version gate. Extending
// an earlier list would re-apply it to blobs already stamped past that
// version, over values their users may have since restored.
//
// v1 — Eldamar Swaps: shut down, 404 on every path.
export const RETIRED_SWAP_HOSTS_MAINNET = ['https://boltz-api.eldamar.icu/v2'];
// v2 — Boltz: suspended its swap service indefinitely on 2026-08-03 and took
// its infrastructure offline; api.boltz.exchange no longer accepts
// connections. SwapMarket: the API is gated behind a shared secret only
// SwapMarket's own frontend holds, so it answers 401 on every endpoint from
// ZEUS.
export const RETIRED_SWAP_HOSTS_MAINNET_V2 = [
    'https://api.boltz.exchange/v2',
    'https://api.middle-way.space/v2'
];

export const DEFAULT_NOSTR_RELAYS_2023 = [
    'wss://nostr.mutinywallet.com',
    'wss://relay.damus.io',
    'wss://nostr.lnproxy.org'
];

export const DEFAULT_NOSTR_RELAYS = [
    'wss://nos.lol',
    'wss://relay.snort.social',
    'wss://relay.getalby.com/v1',
    'wss://relay.damus.io',
    'wss://nostr.land',
    'wss://nostr.wine',
    'wss://relay.8333.space',
    'wss://relay.primal.net'
];

export const NOTIFICATIONS_PREF_KEYS = [
    { key: 'Disabled', translateKey: 'general.disabled', value: 0 },
    {
        key: 'Push',
        translateKey:
            'views.Settings.LightningAddressSettings.notifications.push',
        value: 1
    },
    {
        key: 'Nostr',
        value: 2
    }
];

export const TIME_PERIOD_KEYS = [
    { key: 'Seconds', translateKey: 'time.seconds', value: 'Seconds' },
    { key: 'Minutes', translateKey: 'time.minutes', value: 'Minutes' },
    { key: 'Hours', translateKey: 'time.hours', value: 'Hours' },
    { key: 'Days', translateKey: 'time.days', value: 'Days' },
    { key: 'Weeks', translateKey: 'time.weeks', value: 'Weeks' }
];

export const DEFAULT_NEUTRINO_PEERS_MAINNET = [
    'btcd1.lnolymp.us',
    'btcd2.lnolymp.us',
    'btcd-mainnet.lightning.computer',
    'node.eldamar.icu',
    'noad.sathoarder.com'
];

export const SECONDARY_NEUTRINO_PEERS_MAINNET = [
    // friends
    [
        'uswest.blixtwallet.com',
        'europe.blixtwallet.com',
        'bb1.breez.technology',
        'bb2.breez.technology'
    ],
    // Asia
    [
        'sg.lnolymp.us',
        'asia.blixtwallet.com',
        // per Expatriotic
        '168.159.213.bc.googleusercontent.com',
        '115.85.88.107',
        '182.229.145.161',
        '18.142.108.45'
    ]
];

export const DEFAULT_NEUTRINO_PEERS_TESTNET = [
    'testnet.lnolymp.us',
    'btcd-testnet.lightning.computer',
    'testnet.blixtwallet.com'
];

export const DEFAULT_SLIDE_TO_PAY_THRESHOLD = 10000;

// The full set of top-level settings and their default values. A fresh
// install's initial `settings` and MigrationUtils.applyMissingSettingsGroups
// (which backfills a top-level group entirely missing from an existing
// blob, e.g. one saved before that group existed) both read from this
// single constant so the two cannot drift apart.
export const DEFAULT_SETTINGS: Settings = {
    settingsVersion: SETTINGS_VERSION,
    privacy: {
        defaultBlockExplorer: 'mempool.space',
        customBlockExplorer: '',
        clipboard: true,
        lurkerMode: false,
        enableMempoolRates: true,
        mempoolInstance: DEFAULT_MEMPOOL_INSTANCE,
        customMempoolInstance: '',
        stealthMode: false,
        stealthApp: 'calculator',
        stealthPinLength: 5,
        stealthVpnCountry: 'Switzerland',
        stealthVpnServer: 'Geneva'
    },
    display: {
        theme: DEFAULT_THEME,
        defaultView: 'Keypad',
        displayNickname: false,
        bigKeypadButtons: false,
        showAllDecimalPlaces: false,
        removeDecimalSpaces: false,
        showMillisatoshiAmounts: false,
        dateFormat: 'default',
        timeFormat: '24h',
        showSeconds: false
    },
    pos: {
        posEnabled: PosEnabled.Disabled,
        squareEnabled: false, // deprecated
        squareAccessToken: '',
        squareLocationId: '',
        merchantName: '',
        confirmationPreference: 'lnOnly',
        disableTips: false,
        squareDevMode: false,
        showKeypad: true,
        taxPercentage: '',
        enablePrinter: false,
        defaultView: 'Products'
    },
    payments: {
        defaultFeeMethod: 'fixed', // deprecated
        defaultFeePercentage: '5.0',
        defaultFeeFixed: '1000',
        timeoutSeconds: '60',
        preferredMempoolRate: 'fastestFee',
        slideToPayThreshold: DEFAULT_SLIDE_TO_PAY_THRESHOLD,
        enableDonations: false,
        defaultDonationPercentage: 5
    },
    invoices: {
        addressType: '0',
        memo: '',
        receiverName: '',
        expiry: '1',
        timePeriod: 'Hours',
        expirySeconds: '3600',
        routeHints: false,
        ampInvoice: false,
        blindedPaths: false,
        showCustomPreimageField: false,
        displayAmountOnInvoice: false, // deprecated
        defaultInvoiceType: DefaultInvoiceType.Lightning
    },
    channels: {
        min_confs: 1,
        privateChannel: true,
        scidAlias: true,
        simpleTaprootChannel: false
    },
    supportedBiometryType: undefined,
    isBiometryEnabled: false,
    scramblePin: true,
    // On for new installs only. A stored blob replaces these defaults
    // wholesale and flat keys are not backfilled, so an existing install
    // that never wrote loginBackground keeps reading it as off. Has no
    // effect until a PIN, passphrase or biometrics is set
    // (loginMethodConfigured).
    loginBackground: true,
    fiatEnabled: true,
    fiat: DEFAULT_FIAT,
    fiatRatesSource: DEFAULT_FIAT_RATES_SOURCE,
    // embedded node
    automaticDisasterRecoveryBackup: true,
    expressGraphSync: false,
    resetExpressGraphSyncOnStartup: false,
    bimodalPathfinding: true,
    graphSyncPromptNeverAsk: false,
    graphSyncPromptIgnoreOnce: false,
    dontAllowOtherPeers: false,
    neutrinoPeersMainnet: DEFAULT_NEUTRINO_PEERS_MAINNET,
    neutrinoPeersTestnet: DEFAULT_NEUTRINO_PEERS_TESTNET,
    zeroConfPeers: [],
    rescan: false,
    compactDb: false,
    recovery: false,
    initialLoad: true,
    embeddedTor: false,
    feeEstimator: DEFAULT_FEE_ESTIMATOR,
    customFeeEstimator: '',
    speedloader: DEFAULT_SPEEDLOADER,
    customSpeedloader: '',
    // LSP
    enableLSP: true,
    lspMainnet: DEFAULT_LSP_MAINNET,
    lspTestnet: DEFAULT_LSP_TESTNET,
    lspMutinynet: DEFAULT_LSP_MUTINYNET,
    lspAccessKey: '',
    requestSimpleTaproot: false,
    //lsps1
    lsps1RestMainnet: DEFAULT_LSPS1_REST_MAINNET,
    lsps1RestTestnet: DEFAULT_LSPS1_REST_TESTNET,
    lsps1RestMutinynet: DEFAULT_LSPS1_REST_MUTINYNET,
    lsps1PubkeyMainnet: DEFAULT_LSPS1_PUBKEY_MAINNET,
    lsps1PubkeyTestnet: DEFAULT_LSPS1_PUBKEY_TESTNET,
    lsps1PubkeyMutinynet: DEFAULT_LSPS1_PUBKEY_MUTINYNET,
    lsps1HostMainnet: DEFAULT_LSPS1_HOST_MAINNET,
    lsps1HostTestnet: DEFAULT_LSPS1_HOST_TESTNET,
    lsps1HostMutinynet: DEFAULT_LSPS1_HOST_MUTINYNET,
    lsps1Token: '',
    //swaps
    swaps: {
        hostMainnet: DEFAULT_SWAP_HOST_MAINNET,
        hostTestnet: DEFAULT_SWAP_HOST_TESTNET,
        customHost: '',
        proEnabled: false
    },
    // Lightning Address
    lightningAddress: {
        enabled: false,
        automaticallyAccept: true,
        automaticallyAcceptAttestationLevel: 2,
        automaticallyRequestOlympusChannels: false, // deprecated
        routeHints: false,
        allowComments: true,
        zapReceiptsEnabled: true,
        nostrPrivateKey: '',
        nostrRelays: DEFAULT_NOSTR_RELAYS,
        notifications: 0,
        mintUrl: '',
        posEnabled: false // ZEUS Pay+
    },
    bolt12Address: {
        localPart: ''
    },
    ecash: {
        enableCashu: false,
        enableMultiMint: false,
        automaticallySweep: false,
        sweepThresholdSats: 10000
    },
    networking: {
        disableOfflineCheck: false
    },
    selectNodeOnStartup: false
};

// Settings whose changes never need a Wallet refetch: bookkeeping values
// and the one-shot flags the refresh resets itself, which only take effect
// on the next node start. Exclusion rather than an allowlist on purpose: a
// setting missing here costs an extra refetch, one missing from an
// allowlist would silently skip a needed one.
const REFRESH_EXEMPT_SETTINGS: Array<keyof Settings> = [
    'authenticationAttempts',
    'supportedBiometryType',
    'initialLoad',
    'resetExpressGraphSyncOnStartup',
    'rescan',
    'recovery',
    'recoveryWalletDirs'
];

export interface SettingsWriteOptions {
    // Permits persisting a settings blob with no wallets over one that
    // has them. Deleting the last wallet is the only caller that
    // legitimately needs this; every other empty `nodes` is a settings
    // load that failed or a merge onto the store's defaults.
    allowEmptyNodes?: boolean;
}

const hasNodes = (settings: any): boolean =>
    Array.isArray(settings?.nodes) && settings.nodes.length > 0;

export default class SettingsStore {
    // Deep clone: DEFAULT_SETTINGS is a module-level object. Referencing
    // its nested groups directly would let an in-place mutation of one
    // (e.g. toggleLurker's `this.settings.privacy.lurkerMode = ...`)
    // corrupt the shared default for the next settings load in this
    // process.
    @observable settings: Settings = JSON.parse(
        JSON.stringify(DEFAULT_SETTINGS)
    );
    @observable public posStatus: string = 'unselected';
    @observable public loading = false;
    @observable public isMigrating = false;
    // Set when the persisted settings blob could not be read or parsed,
    // as opposed to genuinely not existing, before any load this session
    // succeeded. `this.settings` then still holds the defaults, which
    // carry no `nodes`, so writes are refused until a later load
    // succeeds. See setSettings. A failed read after a successful load
    // does not set it: `this.settings` is then the last loaded copy,
    // and writes merge onto that.
    @observable public settingsLoadFailed = false;
    // The serialized blob last read from or written to the device-local
    // settings item, or null when unknown. See applySettingsUpdate.
    private persistedBlob: string | null = null;
    @observable public settingsUpdateInProgress: boolean = false;
    @observable btcPayError: string | null;
    @observable sponsorsError: string | null;
    @observable olympians: Array<any> = [];
    @observable gods: Array<any> = [];
    @observable mortals: Array<any> = [];
    @observable host: string;
    @observable port: string;
    @observable url: string;
    @observable macaroonHex: string;
    @observable rune: string;
    @observable accessKey: string;
    @observable implementation: Implementations;
    @observable certVerification: boolean = false;
    @observable public loggedIn = false;
    @observable public triggerSettingsRefresh: boolean = false;
    @observable public connecting = true;
    // false until getSettings completes a load (a fresh install with nothing
    // stored counts). Until then settings holds the in-memory defaults, so
    // readers of privacy settings such as clipboard must not trust it.
    @observable public settingsLoaded = false;
    @observable public fetchLock = false;
    // Monotonic token identifying the fetchData invocation that currently
    // owns fetchLock; releaseFetchLock is a no-op for stale owners
    private fetchLockSeq = 0;
    private connectionSeq = 0;
    @observable public lurkerExposed = false;
    private lurkerTimeout: ReturnType<typeof setTimeout> | null = null;
    // LNDHub
    @observable username: string;
    @observable password: string;
    @observable lndhubUrl: string;
    @observable dismissCustodialWarning: boolean = false;
    @observable public createAccountError: string;
    @observable public createAccountSuccess: string;
    @observable public accessToken: string;
    @observable public refreshToken: string;
    // Tor
    @observable public enableTor: boolean;
    // LNC
    @observable public pairingPhrase: string;
    @observable public mailboxServer: string;
    @observable public customMailboxServer: string;
    @observable public error = false;
    @observable public errorMsg: string;
    // Embedded lnd
    @observable public seedPhrase: Array<string>;
    @observable public walletPassword: string;
    @observable public adminMacaroon: string;
    @observable public embeddedLndNetwork: string;
    @observable public lndDir?: string;
    @observable public isSqlite?: boolean;
    @observable public initialStart: boolean = true;
    @observable public embeddedLndStarted: boolean = false;
    // Data directory (lndDir / ldkNodeDir) of the wallet whose node is still
    // up from its creation or restore, so Wallet.tsx can skip re-init for it
    @observable public justCreatedNodeDir?: string;
    @observable public lndFolderMissing: boolean = false;
    // Embedded LDK Node
    @observable public ldkNodeDir?: string;
    @observable public ldkMnemonic?: string;
    @observable public ldkPassphrase?: string;
    @observable public ldkNetwork?: string;
    @observable public ldkEsploraServer?: string;
    @observable public ldkRgsServer?: string;
    @observable public ldkScorerUrl?: string;
    @observable public ldkVssServer?: string;
    @observable public ldkNodeStarted: boolean = false;
    @observable public ldkNodeSyncing: boolean = false;
    @observable public isChannelMigrating: boolean = false;
    // NWC
    @observable public nostrWalletConnectUrl: string;
    // Favorite currencies
    @observable public favoriteCurrencies: string[] = [];

    @action
    public loadFavoriteCurrencies = async () => {
        try {
            const stored = await Storage.getItem(FAVORITE_CURRENCIES_KEY);
            if (stored) {
                runInAction(() => {
                    this.favoriteCurrencies = JSON.parse(stored);
                });
            }
        } catch (e) {
            console.error('Error loading favorite currencies:', e);
        }
    };

    @action
    public toggleFavoriteCurrency = async (currencyCode: string) => {
        const favorites = new Set(this.favoriteCurrencies);
        if (favorites.has(currencyCode)) {
            favorites.delete(currencyCode);
        } else {
            favorites.add(currencyCode);
        }
        this.favoriteCurrencies = Array.from(favorites);
        await Storage.setItem(
            FAVORITE_CURRENCIES_KEY,
            JSON.stringify(this.favoriteCurrencies)
        );
    };

    public setInitialStart = (status: boolean) => {
        this.initialStart = status;
    };

    public setLndFolderMissing = (status: boolean) => {
        this.lndFolderMissing = status;
    };

    @action
    public setChannelMigrating = (status: boolean) => {
        this.isChannelMigrating = status;
    };

    public fetchBTCPayConfig = (
        configRoute: string,
        isOnion: boolean = false,
        isPrivateHost: boolean = false
    ) => {
        this.btcPayError = null;

        // Route over Tor for onion services, and for clearnet whenever Tor is
        // enabled, so the config fetch does not leak the user's IP. Private/LAN
        // hosts are excluded: the Tor SOCKS proxy cannot reach RFC 1918 or
        // link-local addresses, so a local BTCPay must be contacted directly.
        // `configRoute` is the pre-validated, credential-free URL from
        // classifyBtcPayConfigUrl (handleAnything), so it is fetched verbatim.
        if (isOnion || (this.enableTor && !isPrivateHost)) {
            return doTorRequest(configRoute, RequestMethod.GET)
                .then((response: any) => this.parseBTCPayConfig(response))
                .catch((err: any) => {
                    this.btcPayError = `${localeString(
                        'stores.SettingsStore.btcPayFetchConfigError'
                    )}: ${err.toString()}`;
                });
        } else {
            // followRedirect: false so a clean-looking host cannot 302 the
            // fetch to an unapproved endpoint (LAN address, attacker beacon)
            // after the user has consented to the displayed host.
            return ReactNativeBlobUtil.config({ followRedirect: false })
                .fetch('get', configRoute)
                .then((response: any) => {
                    const status = response.info().status;
                    if (status == 200) {
                        const data = response.json();
                        return this.parseBTCPayConfig(data);
                    } else {
                        this.btcPayError = localeString(
                            'stores.SettingsStore.btcPayFetchConfigError'
                        );
                    }
                })
                .catch((err: any) => {
                    this.btcPayError = `${localeString(
                        'stores.SettingsStore.btcPayFetchConfigError'
                    )}: ${err.toString()}`;
                });
        }
    };

    @action
    public fetchSponsors = () => {
        const olympiansRoute = 'https://zeusln.com/api/sponsors/v2/getSponsors';
        this.sponsorsError = null;
        this.olympians = [];
        this.gods = [];
        this.mortals = [];
        this.loading = true;

        if (this.enableTor) {
            return doTorRequest(olympiansRoute, RequestMethod.GET)
                .then((response: any) => {
                    runInAction(() => {
                        this.olympians = response.olympians;
                        this.gods = response.gods;
                        this.mortals = response.mortals;
                        this.loading = false;
                    });
                })
                .catch((err: any) => {
                    runInAction(() => {
                        this.olympians = [];
                        this.gods = [];
                        this.mortals = [];
                        this.loading = false;
                        this.sponsorsError = `${localeString(
                            'stores.SettingsStore.olympianFetchError'
                        )}: ${err.toString()}`;
                    });
                });
        } else {
            return ReactNativeBlobUtil.fetch('get', olympiansRoute)
                .then((response: any) => {
                    const status = response.info().status;
                    runInAction(() => {
                        if (status == 200) {
                            const data = response.json();
                            this.olympians = data.olympians;
                            this.gods = data.gods;
                            this.mortals = data.mortals;
                            this.loading = false;
                        } else {
                            this.olympians = [];
                            this.gods = [];
                            this.mortals = [];
                            this.loading = false;
                            this.sponsorsError = localeString(
                                'stores.SettingsStore.olympianFetchError'
                            );
                        }
                    });
                })
                .catch((err: any) => {
                    runInAction(() => {
                        this.olympians = [];
                        this.gods = [];
                        this.mortals = [];
                        this.loading = false;
                        this.sponsorsError = `${localeString(
                            'stores.SettingsStore.olympianFetchError'
                        )}: ${err.toString()}`;
                    });
                });
        }
    };

    private parseBTCPayConfig(data: any) {
        const configuration = data.configurations[0];
        const { adminMacaroon, macaroon, type, uri } = configuration;

        if (type !== 'lnd-rest') {
            this.btcPayError = localeString(
                'stores.SettingsStore.btcPayImplementationSupport'
            );
        } else if (
            typeof uri !== 'string' ||
            !/^https?:\/\/.+/i.test(uri.trim())
        ) {
            // The uri becomes the node host verbatim; reject anything that is
            // not a well-formed http(s) URL so a crafted config cannot inject
            // an unexpected scheme.
            this.btcPayError = localeString(
                'stores.SettingsStore.btcPayInvalidConfigUrl'
            );
        } else {
            const config = {
                host: uri,
                macaroonHex: adminMacaroon || macaroon,
                implementation: 'lnd'
            };

            return config;
        }
    }

    public hasCredentials() {
        return this.macaroonHex || this.accessKey ? true : false;
    }

    @action
    private updateNodeProperties = (settings: Settings) => {
        const node: any =
            settings?.nodes?.length &&
            settings?.nodes[settings.selectedNode || 0];

        // The LndHub session token belongs to the server and account it was
        // issued by. The backend sends it as a Bearer header (and LND sends
        // macaroonHex || accessToken), so a token left over from another
        // wallet would go to the next server. This runs after every settings
        // write, so only clear it when the connection target changes.
        //
        // A connect still in flight for the old target is stale from here
        // on: deleting the active wallet slides the next one into the same
        // index with no reconnect in between, so without a new generation a
        // login answered after the deletion would pass getConnectionGuard
        // and store the deleted account's token for the next wallet's server.
        if (
            !node ||
            (node.implementation || 'lnd') !== this.implementation ||
            node.host !== this.host ||
            node.port !== this.port ||
            node.lndhubUrl !== this.lndhubUrl ||
            node.username !== this.username ||
            node.password !== this.password
        ) {
            this.connectionSeq++;
            this.accessToken = '';
            this.refreshToken = '';
        }

        if (node) {
            this.host = node.host;
            this.port = node.port;
            this.url = node.url;
            this.username = node.username;
            this.password = node.password;
            this.lndhubUrl = node.lndhubUrl;
            this.macaroonHex = node.macaroonHex;
            this.rune = node.rune;
            this.accessKey = node.accessKey;
            this.dismissCustodialWarning = node.dismissCustodialWarning;
            this.implementation = node.implementation || 'lnd';
            this.certVerification = node.certVerification || false;
            this.enableTor = node.enableTor;
            // LNC
            this.pairingPhrase = node.pairingPhrase;
            this.mailboxServer = node.mailboxServer;
            this.customMailboxServer = node.customMailboxServer;
            // Embedded lnd
            this.seedPhrase = node.seedPhrase;
            this.walletPassword = node.walletPassword;
            this.adminMacaroon = node.adminMacaroon;
            this.embeddedLndNetwork = node.embeddedLndNetwork;
            this.lndDir = node.lndDir || 'lnd';
            this.isSqlite = node.isSqlite;
            // Embedded LDK Node
            this.ldkNodeDir = node.ldkNodeDir;
            this.ldkMnemonic = node.ldkMnemonic;
            this.ldkPassphrase = node.ldkPassphrase;
            this.ldkNetwork = node.ldkNetwork;
            this.ldkEsploraServer =
                node.ldkEsploraServer ||
                getDefaultEsploraServer(
                    (node.ldkNetwork?.toLowerCase() as SupportedNetwork) ||
                        'mainnet'
                );
            this.ldkRgsServer =
                node.ldkRgsServer ||
                getDefaultRgsServer(
                    (node.ldkNetwork?.toLowerCase() as SupportedNetwork) ||
                        'mainnet'
                );
            this.ldkScorerUrl = node.ldkScorerUrl ?? DEFAULT_SCORER_URL;
            this.ldkVssServer = node.ldkVssServer || DEFAULT_VSS_SERVER;
            // NWC
            this.nostrWalletConnectUrl = node.nostrWalletConnectUrl;
        } else {
            // No node selected — clear all node properties to prevent
            // stale references to deleted wallets
            this.implementation = 'lnd';
            this.certVerification = false;
            this.ldkNodeDir = undefined;
            this.ldkMnemonic = undefined;
            this.ldkPassphrase = undefined;
            this.ldkNetwork = undefined;
            this.ldkEsploraServer = undefined;
            this.ldkRgsServer = undefined;
            this.ldkScorerUrl = undefined;
            this.ldkVssServer = undefined;
        }
    };

    // fromQueue is true only for the call inside applySettingsUpdate's
    // critical section; runSettingsMigrations branches on it to decide
    // whether a consolidation may piggyback on that update's write or
    // must enqueue one.
    public getSettings = async (
        silentUpdate: boolean = false,
        fromQueue: boolean = false
    ) => {
        if (!silentUpdate) this.loading = true;
        try {
            // Sweep before migrations so a migration failure cannot leave
            // plaintext staging remnants behind. The migration helper latches
            // this once per process because getSettings also runs when the app
            // backgrounds during Android's save dialog.
            await MigrationsUtils.purgeNodeConfigStagingFiles();

            // ORDER IS LOAD-BEARING. keychainDesyncMigration must run BEFORE
            // keychainCloudSyncMigration: migrateKey() short-circuits on a
            // truthy Storage.getItem(), which (with the patched
            // react-native-keychain) reads the device-local partition. For a
            // pre-2026 install that partition starts empty, so running the
            // legacy migration first would repopulate it with STALE unprefixed
            // data and permanently shadow the fresher iCloud-partition copy of
            // zeus:* data. Desync first guarantees the local partition is
            // populated before any legacy fallback can win.
            //
            // None of these may abort the load. They depend on
            // EncryptedStorage (migration flags) and the filesystem, and
            // EncryptedStorage rejects persistently on Android when its
            // keystore-backed store cannot initialize. A throw escaping
            // here would skip the keychain read entirely and leave the
            // store on its defaults with no latch set, the exact state
            // that then gets persisted over the user's wallet list. Each
            // runs in its own try so one failing cannot skip the next
            // (purgeRescueKeyFiles and purgeChannelExportFiles are security
            // cleanup).
            const preLoadMigrations = [
                MigrationsUtils.keychainDesyncMigration,
                MigrationsUtils.keychainCloudSyncMigration,
                MigrationsUtils.purgeRescueKeyFiles,
                MigrationsUtils.purgeChannelExportFiles
            ];
            for (const migration of preLoadMigrations) {
                try {
                    await migration.call(MigrationsUtils);
                } catch (error) {
                    console.error(
                        'Could not complete pre-load migration',
                        error
                    );
                }
            }

            let modernSettings: any;
            try {
                modernSettings = await Storage.getItem(STORAGE_KEY);
            } catch (error) {
                // A read that FAILED is not a user with no wallets. The
                // keychain rejects for anything other than "not found"
                // (locked item, missing entitlement, Android decryption
                // failure). Before the first successful load
                // `this.settings` is still the default object, which has
                // no `nodes`, so latch writes off: the caller that
                // follows must not merge onto those defaults and persist
                // a wallet-less blob over the real one. After a
                // successful load it is the last loaded copy, which is a
                // safe base, and refusing would leave callers such as
                // the wallet deletion and the PIN attempt counter
                // unable to tell that their write did not land.
                this.settingsLoadFailed = !this.settingsLoaded;
                this.persistedBlob = null;
                console.error('Could not read settings', error);
                return this.settings;
            }
            // The exact string in the device-local item, for the no-op
            // write check in applySettingsUpdate. Only set when the blob
            // came from there: a blob read from the synchronizable
            // fallback below or the legacy store is not yet device-local,
            // so its first write must not be skipped.
            this.persistedBlob = modernSettings || null;

            if (
                !modernSettings &&
                Platform.OS === 'ios' &&
                // a reinstall starts empty; see keychainDesyncMigration
                !(await keychainSurvivedReinstall())
            ) {
                // An empty local partition is indistinguishable from a failed
                // desync migration: the blob may still live only in the
                // synchronizable partition. Read it there for this boot;
                // nothing is ever written back to the synchronizable
                // partition. The settings migrations below may persist the
                // blob device-local via setSettings, which is fine: that
                // content derives from this same read, so the desync retry
                // skipping it under copy-if-missing loses nothing. All other
                // keys still retry on the next launch.
                try {
                    modernSettings = await getRawItem(
                        `${KEY_PREFIX}${STORAGE_KEY}`,
                        true
                    );
                } catch (error) {
                    // Unlike a failed legacy read, this one may be
                    // hiding the user's only copy of the settings. If it
                    // fell through to the legacy branch, the latch would
                    // clear and the next write would put the defaults in
                    // the local partition, which every later read
                    // prefers, shadowing the synchronizable copy for good.
                    // Latched only before the first successful load, as
                    // for a failed device-local read.
                    this.settingsLoadFailed = !this.settingsLoaded;
                    console.error(
                        'Could not read synchronizable settings fallback',
                        error
                    );
                    return this.settings;
                }
            }

            if (modernSettings) {
                console.log('attempting to load modern settings');
                let parsedSettings: any;
                try {
                    parsedSettings = JSON.parse(modernSettings);
                } catch (error) {
                    // Same reasoning as a failed read: a truncated or
                    // corrupt blob is not an empty wallet list, and
                    // overwriting it destroys the only copy of the
                    // user's wallet configurations. After a successful
                    // load, the last loaded copy is the better data and
                    // writing it repairs the blob. `persistedBlob` now
                    // holds the unparseable string, which no serialized
                    // object can equal, so that write is never skipped.
                    this.settingsLoadFailed = !this.settingsLoaded;
                    console.error('Could not parse settings', error);
                    return this.settings;
                }
                this.settingsLoadFailed = false;
                // only swap the settings reference on a real change:
                // getSettings runs several times per boot/focus against an
                // unchanged blob, and every swap re-runs all observers of
                // SettingsStore.settings
                if (!isEqual(this.settings, parsedSettings)) {
                    this.settings = parsedSettings;
                }
                // when consolidation routes through the updateSettings
                // queue the authoritative object is the queue's, not this
                // call's snapshot, so adopt the return value
                let migratedSettings =
                    await MigrationsUtils.runSettingsMigrations(
                        parsedSettings,
                        fromQueue
                    );
                // hash any plaintext PIN/passphrase into salted verifiers.
                // Runs after the consolidation so it sees (and, routed
                // through the queue, persists) the authoritative object.
                migratedSettings =
                    await MigrationsUtils.migrateLockCredentialsToVerifiers(
                        migratedSettings,
                        fromQueue
                    );
                // iOS one-shot: rewrite pre-existing keychain items so
                // write-once keys pick up the non-migratable accessibility
                // class. Modern path only: the legacy path's
                // storageMigrationV2 freshly writes every item, which
                // stamps them correctly already.
                migratedSettings =
                    await MigrationsUtils.restampKeychainAccessibility(
                        migratedSettings,
                        fromQueue
                    );
                // second pass picks up whatever the migrations produced,
                // in-place edits to the snapshot included, which the
                // reference taken above does not see
                if (!isEqual(this.settings, migratedSettings)) {
                    this.settings = migratedSettings;
                }
                // Not a settings migration: it clears Storage markers under
                // its own one-shot flag, so it stays outside
                // runSettingsMigrations' version stamp.
                await MigrationsUtils.migrateScbBackupFormat();
            } else {
                console.log('attempting to load legacy settings');

                // Retrieve the settings
                let settings: string | null = null;
                try {
                    settings = await EncryptedStorage.getItem(
                        LEGACY_STORAGE_KEY
                    );
                } catch (error) {
                    // Reaching this branch means the modern read
                    // succeeded and found nothing, so no populated blob
                    // exists for a later write to clobber. Latching here
                    // would refuse every settings write for as long as
                    // the legacy read keeps failing, which on a device
                    // whose EncryptedStorage cannot initialize is
                    // forever - it would block onboarding on a fresh
                    // install. Treat it as "no legacy data".
                    console.error('Could not read legacy settings', error);
                }
                this.settingsLoadFailed = false;
                if (settings) {
                    let newSettings: any;
                    try {
                        newSettings =
                            await MigrationsUtils.legacySettingsMigrations(
                                settings
                            );
                    } catch (error) {
                        // legacySettingsMigrations parses the blob, so a
                        // throw here is a corrupt legacy blob: the same
                        // case as a corrupt modern one. Unlike a failed
                        // legacy read, there is data to protect. Without
                        // the latch the next write would put the
                        // defaults in the modern item, every later load
                        // would stop reading the legacy one, and on iOS
                        // the keychain auto-purge would then delete it.
                        this.settingsLoadFailed = !this.settingsLoaded;
                        console.error(
                            'Could not migrate legacy settings',
                            error
                        );
                        return this.settings;
                    }

                    if (!isEqual(this.settings, newSettings)) {
                        this.settings = newSettings;
                    }

                    await MigrationsUtils.storageMigrationV2(newSettings);
                } else {
                    console.log('No legacy settings stored');
                }
            }

            await MigrationsUtils.retireWalletSeedRescueKey(this.settings);

            this.updateNodeProperties(this.settings);
            this.settingsLoaded = true;
        } catch (error) {
            console.error('Could not load settings', error);
        } finally {
            this.isMigrating = false;
            if (!silentUpdate) this.loading = false;
        }

        return this.settings;
    };

    // Returns whether the settings were persisted. Storage.setItem returns
    // false while the data-wipe write latch is engaged (and the keychain
    // call itself is typed `false | Result`); in-memory settings only
    // update when the write landed, so a blocked write cannot leave the
    // store advertising state that will not survive the imminent restart.
    //
    // Does not touch `loading`: the only caller is a queued update, and
    // views that render a spinner on `loading` (Receive, ReceiveEcash)
    // would flash it for every settings write.
    //
    // Two further refusals protect the persisted wallet list from being
    // replaced by state the app never actually read:
    //
    // 1. `settingsLoadFailed` - no load has succeeded yet and the last
    //    one threw, so the in-memory settings are the defaults rather
    //    than the user's. Writing them
    //    would persist a wallet-less blob over the real one. The latch
    //    clears on the next successful load, and every updateSettings
    //    re-reads first, so this self-heals as soon as the keychain
    //    recovers.
    // 2. Empty wallet list - a blob with no `nodes` must never overwrite
    //    one that has them. Deleting the last wallet is the only
    //    legitimate way to get there and opts in with `allowEmptyNodes`.
    //    `this.settings` is the comparison base rather than a fresh read:
    //    it tracks the last successful load or write, and refetching here
    //    would add a keychain round trip to every write.
    public async setSettings(
        settings: any,
        options?: SettingsWriteOptions
    ): Promise<boolean> {
        if (this.settingsLoadFailed) {
            console.warn(
                '[SettingsStore] refusing to persist settings: the last load failed'
            );
            return false;
        }

        if (
            !options?.allowEmptyNodes &&
            !hasNodes(settings) &&
            hasNodes(this.settings)
        ) {
            console.warn(
                '[SettingsStore] refusing to persist an empty wallet list over an existing one'
            );
            return false;
        }

        const persisted =
            (await Storage.setItem(STORAGE_KEY, settings)) !== false;
        if (persisted) {
            this.settings = settings;
            this.persistedBlob = JSON.stringify(settings);
        }
        return persisted;
    }

    // Serializes updateSettings calls. Each update is a read-merge-write
    // against the persisted blob; without ordering, a caller that read
    // before another's write can commit a stale snapshot over it, e.g. a
    // background update straddling a wallet deletion writes the old nodes
    // array back, resurrecting the deleted node's seed and password.
    private updateSettingsQueue: Promise<unknown> = Promise.resolve();

    public updateSettings = (
        newSetting: any | ((currentSettings: Settings) => any),
        options?: SettingsWriteOptions
    ): Promise<Settings> => {
        // Pending debounced patches were made before this call, so they
        // must land before it. Otherwise a debounced field this update
        // also sets (expirySeconds from both the expiry input and the
        // time period dropdown) would overwrite the newer value.
        this.flushPendingSettings();
        return this.enqueueSettingsUpdate(newSetting, options);
    };

    // Counts updates ever enqueued; see flushPendingSettings
    private settingsUpdatesEnqueued = 0;

    private enqueueSettingsUpdate = (
        newSetting: any | ((currentSettings: Settings) => any),
        options?: SettingsWriteOptions
    ): Promise<Settings> => {
        this.settingsUpdatesEnqueued++;
        const task = this.updateSettingsQueue.then(() =>
            this.applySettingsUpdate(newSetting, options)
        );
        // Keep the queue alive after a rejected update; the caller still
        // sees the rejection through `task`.
        this.updateSettingsQueue = task.catch(() => undefined);
        return task;
    };

    // Merges `patch` into one settings group. The merge runs inside the
    // queue against the settings current at that point, so it keeps
    // every field an earlier queued write changed. Building the group
    // from render-time settings (`{ ...settings.invoices, memo }`) would
    // copy the old values of those fields and revert them (#4903).
    //
    // A function patch receives the group as it is inside the queue, for
    // values derived from the current one.
    public updateSettingsGroup = <K extends SettingsGroup>(
        group: K,
        patch:
            | SettingsGroupPatch<K>
            | ((current: Settings[K] | undefined) => SettingsGroupPatch<K>)
    ): Promise<Settings> =>
        this.updateSettings((current: Settings) => ({
            [group]: {
                ...current?.[group],
                ...(typeof patch === 'function'
                    ? patch(current?.[group])
                    : patch)
            }
        }));

    // Merges `patch` into the selected node's config inside the queue,
    // for the same reason as updateSettingsGroup: a nodes array copied
    // from render-time settings would revert an earlier queued write to
    // any node. Resolves whether a selected node existed to update.
    public updateSelectedNode = async (
        patch: Partial<Node>
    ): Promise<boolean> => {
        let updated = false;
        await this.updateSettings((current: Settings) => {
            const index = current?.selectedNode || 0;
            const nodes = [...(current?.nodes || [])];
            if (!nodes[index]) return {};
            nodes[index] = { ...nodes[index], ...patch };
            updated = true;
            return { nodes };
        });
        return updated;
    };

    private pendingGroupPatches: { [group: string]: any } = {};
    private pendingFlushTimer?: ReturnType<typeof setTimeout>;
    private pendingFlushAppStateListener?: ReturnType<
        typeof AppState.addEventListener
    >;

    // For text inputs that write on every keystroke: collects the patch
    // and persists it SETTINGS_WRITE_DEBOUNCE_MS after the last call.
    // Screens that use this must call flushPendingSettings when they
    // unmount, because onBlur does not reliably fire on back navigation.
    // Pending patches are also flushed when the app leaves the
    // foreground and before any other settings update.
    public updateSettingsGroupDebounced = <K extends SettingsGroup>(
        group: K,
        patch: SettingsGroupPatch<K>
    ): void => {
        this.pendingGroupPatches[group] = {
            ...this.pendingGroupPatches[group],
            ...patch
        };
        if (this.pendingFlushTimer) clearTimeout(this.pendingFlushTimer);
        this.pendingFlushTimer = setTimeout(
            () => this.flushPendingSettings(),
            SETTINGS_WRITE_DEBOUNCE_MS
        );
        if (!this.pendingFlushAppStateListener) {
            this.pendingFlushAppStateListener = AppState.addEventListener(
                'change',
                (state) => {
                    if (state !== 'active') this.flushPendingSettings();
                }
            );
        }
    };

    // Enqueues the pending debounced patches as one update. Resolves
    // once it is written, or immediately when nothing is pending.
    public flushPendingSettings = (): Promise<Settings | undefined> => {
        if (this.pendingFlushTimer) {
            clearTimeout(this.pendingFlushTimer);
            this.pendingFlushTimer = undefined;
        }
        const patches = this.pendingGroupPatches;
        if (Object.keys(patches).length === 0) {
            return Promise.resolve(undefined);
        }
        this.pendingGroupPatches = {};
        const task = this.enqueueSettingsUpdate((current: Settings) => {
            const update: { [group: string]: any } = {};
            for (const group of Object.keys(patches)) {
                update[group] = {
                    ...(current as any)?.[group],
                    ...patches[group]
                };
            }
            return update;
        });
        const enqueued = this.settingsUpdatesEnqueued;
        // Callers that only flush (unmount, backgrounding) do not await,
        // so a failed write is logged here rather than left unhandled.
        // The patches go back under any newer pending ones and ride the
        // next flush (debounced edit, unmount, backgrounding, or any
        // other update); there is no timer retry, so a write that keeps
        // failing cannot loop. They are dropped if another update was
        // queued behind this flush: it may set the same fields, and
        // restoring would overwrite its newer values.
        task.catch((error) => {
            console.error('Could not persist pending settings', error);
            if (this.settingsUpdatesEnqueued !== enqueued) return;
            for (const group of Object.keys(patches)) {
                this.pendingGroupPatches[group] = {
                    ...patches[group],
                    ...this.pendingGroupPatches[group]
                };
            }
        });
        return task;
    };

    private applySettingsUpdate = async (
        newSetting: any | ((currentSettings: Settings) => any),
        options?: SettingsWriteOptions
    ) => {
        this.settingsUpdateInProgress = true;
        try {
            // fromQueue: this is the queue's critical section, so a
            // pending consolidation folds into this update's write.
            // silentUpdate: a write is not a load; see setSettings.
            const existingSettings = await this.getSettings(true, true);
            // Functional updates read the settings inside the critical
            // section, so callers whose new value depends on the current
            // one (delete node X from the array) cannot act on a snapshot
            // taken before earlier queued writes landed.
            const resolvedSetting =
                typeof newSetting === 'function'
                    ? newSetting(existingSettings)
                    : newSetting;
            const newSettings = {
                ...existingSettings,
                ...resolvedSetting
            };

            // Nothing changed: skip the write. Persisting the blob is a
            // delete-then-add of a single keychain item, so a no-op write
            // is not free: it destroys and recreates the user's wallet
            // list for nothing. The launch-time biometry refresh in
            // views/Wallet/Wallet.tsx is the common case.
            //
            // The comparison base is the string last read from or
            // written to the device-local item, not the loaded object.
            // getSettings(fromQueue) folds pending migrations and
            // backfilled groups into the loaded object in memory and
            // relies on this write to persist them (runSettingsMigrations
            // enqueues `updateSettings({})` for exactly that), and an
            // updater may mutate the loaded object in place. Either way
            // the loaded object already equals the result, while the
            // stored blob does not. A key-order difference only costs a
            // redundant write.
            if (
                this.persistedBlob !== null &&
                JSON.stringify(newSettings) === this.persistedBlob
            ) {
                return existingSettings;
            }

            const persisted = await this.setSettings(newSettings, options);
            if (!persisted) {
                // Write refused (data wipe in progress, a failed settings
                // load, or an empty wallet list over a populated one):
                // nothing was persisted or kept in memory, so skip the
                // derived-state updates that would advertise the unsaved
                // settings.
                return this.settings;
            }

            // Only ask the Wallet screen for a full node refetch when the write
            // actually changed a setting that needs one. Writes that
            // re-persist an identical value or only touch exempt settings
            // would otherwise arm the flag and cost the user a noticeable
            // loading time on the next focus event. Compare what gets
            // persisted: JSON drops undefined-valued keys, so writing
            // undefined for an absent key is no change.
            if (
                !isEqual(
                    omit(
                        JSON.parse(JSON.stringify(existingSettings)),
                        REFRESH_EXEMPT_SETTINGS
                    ),
                    omit(
                        JSON.parse(JSON.stringify(newSettings)),
                        REFRESH_EXEMPT_SETTINGS
                    )
                )
            ) {
                this.triggerSettingsRefresh = true;
            }

            // Update store's node properties from latest settings
            this.updateNodeProperties(newSettings);
            return newSettings;
        } finally {
            this.settingsUpdateInProgress = false;
        }
    };

    // LNDHub
    @action
    public createAccount = (
        host: string,
        certVerification: boolean,
        enableTor: boolean
    ) => {
        const url = `${host}/create`;
        const headers = {
            'Access-Control-Allow-Origin': '*',
            'Content-Type': 'application/json'
        };

        this.createAccountSuccess = '';
        this.createAccountError = '';
        this.loading = true;
        if (enableTor) {
            return doTorRequest(url, RequestMethod.POST)
                .then((response: any) => {
                    runInAction(() => {
                        this.loading = false;
                        if (response.error) {
                            this.createAccountError =
                                response.message ||
                                localeString(
                                    'stores.SettingsStore.lndhubError'
                                );
                        } else {
                            this.createAccountSuccess = localeString(
                                'stores.SettingsStore.lndhubSuccess'
                            );
                        }
                    });
                    return response;
                })
                .catch((err: any) => {
                    const errorString = err.error || err.toString();
                    runInAction(() => {
                        this.loading = false;
                        this.createAccountError = `${localeString(
                            'stores.SettingsStore.lndhubError'
                        )}: ${errorString}`;
                    });
                });
        } else {
            return ReactNativeBlobUtil.config({
                trusty: !certVerification
            })
                .fetch('post', url, headers, '')
                .then((response: any) => {
                    const status = response.info().status;
                    if (status == 200) {
                        const data = response.json();
                        runInAction(() => {
                            this.loading = false;
                            if (data.error) {
                                this.createAccountError =
                                    data.message ||
                                    localeString(
                                        'stores.SettingsStore.lndhubError'
                                    );
                            } else {
                                this.createAccountSuccess = localeString(
                                    'stores.SettingsStore.lndhubSuccess'
                                );
                            }
                        });

                        return data;
                    } else {
                        runInAction(() => {
                            this.loading = false;
                            this.createAccountError = localeString(
                                'stores.SettingsStore.lndhubError'
                            );
                        });
                    }
                })
                .catch((err: any) => {
                    const errorString = err.error || err.toString();
                    runInAction(() => {
                        this.loading = false;
                        this.createAccountError = `${localeString(
                            'stores.SettingsStore.lndhubError'
                        )}: ${errorString}`;
                    });
                });
        }
    };

    // LNDHub
    @action
    public login = (request: LoginRequest) => {
        const isCurrent = this.getConnectionGuard();
        this.error = false;
        this.errorMsg = '';
        this.createAccountSuccess = '';
        this.createAccountError = '';
        this.loading = true;
        return new Promise<void>(async (resolve) => {
            await BackendUtils.login({
                login: request.login,
                password: request.password
            })
                .then((data: any) => {
                    runInAction(() => {
                        this.loading = false;
                        // The old account's tokens must not replace the
                        // newly selected wallet's
                        if (!isCurrent()) return;
                        this.accessToken = data.access_token;
                        this.refreshToken = data.refresh_token;
                    });
                    resolve(data);
                })
                .catch((error: any) => {
                    runInAction(() => {
                        this.loading = false;
                        if (!isCurrent()) return;
                        this.error = true;
                        if (
                            typeof error.message === 'string' &&
                            error.message.includes('"bad auth"')
                        ) {
                            this.errorMsg = localeString(
                                'stores.SettingsStore.lndhubLoginError'
                            );
                        } else {
                            this.errorMsg = localeString(
                                'stores.SettingsStore.lndhubConnectError'
                            );
                        }
                    });
                    resolve();
                });
        });
    };

    // Snapshot both selection and reconnect generation. A connect or refresh
    // that outlives a wallet switch (or a reconnect of the same wallet) must
    // not write the newer connection's loading/error/connecting state.
    //
    // Deleting a wallet listed above the selected one moves the selected
    // index without a switch or reconnect. A guard held until something
    // resubscribes (the NWC pay handlers) passes `ignoreSelectedNode` and
    // compares the selected wallet itself.
    public getConnectionGuard = ({ ignoreSelectedNode = false } = {}) => {
        const {
            implementation,
            pairingPhrase,
            mailboxServer,
            customMailboxServer,
            connectionSeq
        } = this;
        const selectedNode = this.settings.selectedNode;
        return () =>
            this.connectionSeq === connectionSeq &&
            (ignoreSelectedNode ||
                this.settings.selectedNode === selectedNode) &&
            this.implementation === implementation &&
            this.pairingPhrase === pairingPhrase &&
            this.mailboxServer === mailboxServer &&
            this.customMailboxServer === customMailboxServer;
    };

    // LNC
    //
    // ConnectServer dials in a detached goroutine that retries until it
    // connects (grpc.WithBlock on a background context) and cannot be
    // cancelled. So a timeout here is reported but not retried: dialing or
    // re-initializing again would put a second client on the same mailbox
    // session, and the two evict each other. initLNC and connect() reuse a
    // dial that is still in progress, so calling connect() again after an
    // error goes back to waiting on it. The old 10s budget was routinely
    // shorter than a mailbox handshake on a cold radio (ZEUS-4278).
    private waitForLncConnection = (isCurrent: () => boolean) =>
        new Promise<boolean>((resolve) => {
            let counter = 0;
            const interval = setInterval(async () => {
                if (!isCurrent()) {
                    clearInterval(interval);
                    resolve(false);
                    return;
                }
                counter++;
                const connected = await BackendUtils.isConnected();
                if (!isCurrent()) {
                    clearInterval(interval);
                    resolve(false);
                } else if (connected) {
                    clearInterval(interval);
                    resolve(true);
                } else if (counter >= LNC_CONNECT_MAX_POLLS) {
                    clearInterval(interval);
                    resolve(false);
                }
            }, LNC_CONNECT_POLL_INTERVAL_MS);
        });

    public connect = async () => {
        const isCurrent = this.getConnectionGuard();
        this.loading = true;

        let error;
        try {
            await BackendUtils.initLNC();
            if (!isCurrent()) return;
            error = await BackendUtils.connect();
        } catch (e: any) {
            // a throw means the native client could not be set up at all
            // (storage read failure, InitLNC rejection) rather than a slow
            // handshake
            console.log('LNC: failed to initialize connection', e);
            error = e?.message ?? String(e);
        }

        if (!isCurrent()) return;
        if (error) {
            // rejected before the handshake even started (bad mailbox
            // address, malformed keys)
            runInAction(() => {
                this.error = true;
                this.errorMsg = error;
                this.loading = false;
            });
            return error;
        }

        const connected = await this.waitForLncConnection(isCurrent);
        if (!isCurrent()) return;
        if (connected) {
            runInAction(() => {
                this.error = false;
                this.errorMsg = '';
                this.loading = false;
            });
            return;
        }

        console.log('LNC: timed out waiting for the mailbox session');
        runInAction(() => {
            this.error = true;
            this.errorMsg = localeString(
                'stores.SettingsStore.lncConnectError'
            );
            this.loading = false;
        });
        return this.errorMsg;
    };

    // An LNC dial keeps running after connect() gives up, so the session
    // can come up later on its own. The Wallet calls this once RPCs succeed
    // on such a session, since connect() is not called again to clear its
    // timeout error.
    @action
    public clearConnectError = () => {
        this.error = false;
        this.errorMsg = '';
    };

    // NWC
    @action
    public connectNWC = async () => {
        const isCurrent = this.getConnectionGuard();
        this.loading = true;

        await BackendUtils.initNWC();

        const error = await BackendUtils.connect();
        if (!isCurrent()) return;
        if (error) {
            this.error = true;
            this.errorMsg = error;
            return error;
        }

        this.loading = false;
    };

    public loginRequired = () => this.loginMethodConfigured() && !this.loggedIn;

    // For input handed to the app from outside (share intents, deep links)
    // that can navigate to Send or WalletConfiguration. An active POS
    // session does not count as logged in here: the Lockscreen's POS waiver
    // sets loggedIn without a PIN, so after one resume in POS mode
    // loginRequired() alone would wave such input through.
    public externalInputAuthRequired = () =>
        !!this.loginMethodConfigured() &&
        (!this.loggedIn || this.posStatus === 'active');

    // False from a cold start until Wallet has acted on the stored settings
    // (logged in, or switched to POS mode), and again while locked. Before
    // that, settings may still hold the in-memory defaults (no PIN, POS
    // disabled), so a navigation cannot tell whether it needs the Lockscreen.
    public sessionStarted = () => this.loggedIn || this.posStatus === 'active';

    public isPosEnabled = () =>
        (this.settings?.pos?.posEnabled || PosEnabled.Disabled) !==
        PosEnabled.Disabled;

    // Whether Wallet shows the POS tabs. 'unselected' counts: with POS
    // enabled, Wallet always moves it to 'active', and the tab navigator
    // picks its first tab when it mounts. A new App root over a connected
    // node (see startNewRootSession) mounts the tabs before Wallet makes
    // that move, so treating 'unselected' as not POS would open the wallet
    // tabs and then swap them out from under the navigator.
    public posViewActive = () =>
        this.isPosEnabled() && this.posStatus !== 'inactive';

    public loginMethodConfigured = () =>
        this.settings &&
        // a plaintext credential counts too: if the verifier migration
        // threw on this boot, the blob in memory still holds it, and
        // checking verifiers alone would boot with no lock
        (hasLockCredential(this.settings, 'passphrase') ||
            hasLockCredential(this.settings, 'pin') ||
            this.isBiometryConfigured());

    public checkBiometricsStatus = async () => {
        const biometryType = await getSupportedBiometryType();
        if (this.settings.supportedBiometryType !== biometryType) {
            await this.updateSettings({
                supportedBiometryType: biometryType
            });
        }
        return {
            supportedBiometryType: biometryType,
            isBiometryEnabled: this.settings.isBiometryEnabled
        };
    };

    public isBiometryConfigured = () =>
        this.settings != null &&
        this.settings.isBiometryEnabled &&
        this.settings.supportedBiometryType !== undefined;

    public setLoginStatus = (status = false) => (this.loggedIn = status);

    // On Android a persistent LND, LDK Node or NWC service keeps the process
    // and this store alive after MainActivity is destroyed, and the next
    // MainActivity mounts a new App on it. Put the session back where a cold
    // start leaves it: logged out, and POS not yet chosen, so Wallet opens
    // POS (if enabled) or the Lockscreen as it does at launch.
    public startNewRootSession = () => {
        this.loggedIn = false;
        this.posStatus = 'unselected';
    };

    // Single-flight guard for Wallet.fetchData. Returns an ownership token,
    // or null if another invocation already holds the lock.
    @action
    public acquireFetchLock = (): number | null => {
        if (this.fetchLock) return null;
        this.fetchLock = true;
        return ++this.fetchLockSeq;
    };

    // Release is a no-op unless the caller still owns the lock:
    // setConnectingStatus(true) (wallet switch, restart) clears the lock
    // mid-flight and a newer invocation may have re-acquired it; a stale
    // invocation must never free the current owner's lock.
    @action
    public releaseFetchLock = (seq: number) => {
        if (this.fetchLockSeq === seq) {
            this.fetchLock = false;
        }
    };

    @action
    public setConnectingStatus = (status = false) => {
        // reset error on reconnect
        if (status) {
            this.connectionSeq++;
            this.error = false;
            this.errorMsg = '';
            this.lndFolderMissing = false;
            BackendUtils.clearCachedCalls();
            // remove fetchLock on reconnect
            this.fetchLock = false;
        }
        this.connecting = status;
        return this.connecting;
    };

    // Fails the connection guard of every connect, login and refresh
    // started so far, without starting a new connection
    @action
    public invalidateConnection = () => {
        this.connectionSeq++;
    };

    @action
    public toggleLurker = () => {
        if (this.lurkerTimeout) {
            clearTimeout(this.lurkerTimeout);
        }

        this.lurkerExposed = true;
        this.settings.privacy.lurkerMode = false;

        this.lurkerTimeout = setTimeout(() => {
            this.lurkerExposed = false;
            this.settings.privacy.lurkerMode = true;
            this.lurkerTimeout = null;
        }, 3000);
    };

    public setPosStatus = (setting: string) => {
        this.posStatus = setting;
        return this.posStatus;
    };
}
