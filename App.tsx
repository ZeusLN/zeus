import * as React from 'react';
import { Observer, Provider } from 'mobx-react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { NavigationContainer, DarkTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import {
    SafeAreaProvider,
    SafeAreaView,
    initialWindowMetrics
} from 'react-native-safe-area-context';
import {
    AppState,
    BackHandler,
    NativeEventSubscription,
    Platform,
    StatusBar
} from 'react-native';

import {
    activityStore,
    alertStore,
    balanceStore,
    cashuStore,
    channelBackupStore,
    channelsStore,
    connectivityStore,
    contactStore,
    feeStore,
    fiatStore,
    inventoryStore,
    invoicesStore,
    lightningAddressStore,
    lnurlPayStore,
    lspStore,
    messageSignStore,
    modalStore,
    nodeInfoStore,
    notesStore,
    offersStore,
    paymentsStore,
    posStore,
    settingsStore,
    swapStore,
    syncStore,
    transactionsStore,
    unitsStore,
    utxosStore,
    sweepStore,
    nostrWalletConnectStore,
    spliceStore
} from './stores/Stores';
import NavigationService from './NavigationService';
import PushNotificationManager from './PushNotificationManager';
import StealthModeUtils from './utils/StealthModeUtils';
import StealthModeWrapper from './components/StealthModeWrapper';
import { AppContainer } from './components/layout/AppContainer';
import CopiedToastHost from './components/CopiedToast';
import ThemeTransitionHost from './components/ThemeTransition';
import AlertModal from './components/Modals/AlertModal';
import ExternalLinkModal from './components/Modals/ExternalLinkModal';
import AndroidNfcModal from './components/Modals/AndroidNfcModal';
import InfoModal from './components/Modals/InfoModal';
import ShareModal from './components/Modals/ShareModal';
import NewChannelModal from './components/Modals/NewChannelModal';
import GraphSyncPromptModal from './components/Modals/GraphSyncPromptModal';
import RatingModal from './components/Modals/RatingModal';
import RestoreChannelModal from './components/Modals/RestoreChannelModal';

// Views
import Wallet from './views/Wallet/Wallet';

import { isLightTheme, themeColor } from './utils/ThemeUtils';
import LinkingUtils from './utils/LinkingUtils';
import { lockRouteGuard } from './utils/NavigationUtils';
import {
    shouldSkipBackgroundLock,
    skippedBackgroundLockIsOverdue
} from './utils/BackgroundLockUtils';

export type RootStackParamList = {
    Wallet: any;
    IntroSplash: any;
    Onboarding1: any;
    RecommendedSettings: any;
    WalletSetup: any;
    WalletType: any;
    NodeChoice: any;
    MintDiscovery: any;
    WalletSettings: any;
    Lockscreen: any;
    Accounts: any;
    ChoosePaymentMethod: any;
    ShareIntentProcessing: any;
    Send: any;
    Sweep: any;
    EditFee: any;
    Menu: any;
    Settings: any;
    Tools: any;
    WalletConfiguration: any;
    Wallets: any;
    Networking: any;
    Privacy: any;
    StealthMode: any;
    Security: any;
    SetPassword: any;
    SetDuressPassword: any;
    SetPin: any;
    SetDuressPin: any;
    Language: any;
    Currency: any;
    SelectCurrency: any;
    Display: any;
    DateTime: any;
    ThemePicker: any;
    ThemeDetails: any;
    Support: any;
    Help: any;
    Sponsors: any;
    Olympians: any;
    Gods: any;
    Mortals: any;
    CertInstallInstructions: any;
    SignVerifyMessage: any;
    Transaction: any;
    Channel: any;
    Payment: any;
    PaymentPaths: any;
    Invoice: any;
    LnurlPay: any;
    ClinkPay: any;
    Receive: any;
    LnurlChannel: any;
    LnurlAuth: any;
    PaymentRequest: any;
    Bolt12OfferReview: any;
    OpenChannel: any;
    VerifyOnChain: any;
    SendingOnChain: any;
    SendingLightning: any;
    NodeInfo: any;
    Routing: any;
    RoutingEvent: any;
    SetFees: any;
    Rebalance: any;
    RebalancingChannels: any;
    Splice: any;
    SpliceQRScanner: any;
    SpliceReview: any;
    Splicing: any;
    Activity: any;
    ActivityFilter: any;
    CoinControl: any;
    Utxo: any;
    ImportAccount: any;
    ImportingAccount: any;
    HandleAnythingQRScanner: any;
    SwapsQRScanner: any;
    RefundSwapQRScanner: any;
    NodeQRCodeScanner: any;
    Order: any;
    PointOfSaleSettings: any;
    PointOfSaleRecon: any;
    PointOfSaleReconExport: any;
    Categories: any;
    ProductCategoryDetails: any;
    Products: any;
    ProductDetails: any;
    PaymentsSettings: any;
    InvoicesSettings: any;
    NostrWalletConnect: any;
    AddOrEditNWCConnection: any;
    NWCConnectionDetails: any;
    NWCConnectionQR: any;
    NWCConnectionActivity: any;
    NWCConnectionActivityFilter: any;
    NWCSettings: any;
    Seed: any;
    SeedRecovery: any;
    LdkWalletRecoverySettings: any;
    LdkRecoveryVssServer: any;
    SeedQRExport: any;
    Sync: any;
    SyncRecovery: any;
    BumpFee: any;
    QR: any;
    AmountKeypad: any;
    AddNotes: any;
    LspExplanationFees: any;
    LspExplanationRouting: any;
    LspExplanationWrappedInvoices: any;
    LspExplanationOverview: any;
    EmbeddedNodeSettings: any;
    DisasterRecovery: any;
    DisasterRecoveryAdvanced: any;
    Pathfinding: any;
    ExpressGraphSync: any;
    RapidGossipSync: any;
    EsploraServer: any;
    VssServer: any;
    PathfindingScorer: any;
    LNDLogs: any;
    LDKLogs: any;
    Peers: any;
    NeutrinoPeers: any;
    ZeroConfPeers: any;
    EmbeddedNodeSettingsAdvanced: any;
    EmbeddedNodeTroubleshooting: any;
    AdvancedRescan: any;
    LSPSettings: any;
    LightningAddress: any;
    LightningAddressQR: any;
    LightningAddressSettings: any;
    CreateCashuLightningAddress: any;
    CashuLightningAddressInfo: any;
    CashuLightningAddressSettings: any;
    Contacts: any;
    AddContact: any;
    ContactDetails: any;
    ChangeAddress: any;
    EditProfile: any;
    PayCodes: any;
    PayCode: any;
    CreatePayCode: any;
    Bolt12Address: any;
    SocialMedia: any;
    NostrContacts: any;
    MultiQR: any;
    CurrencyConverter: any;
    ChannelsSettings: any;
    RawTxHex: any;
    RestoreChannelBackups: any;
    SetWalletPicture: any;
    CustodialWalletWarning: any;
    PSBT: any;
    TxHex: any;
    LSPServicesList: any;
    LSPS1: any;
    LSPS1Settings: any;
    OrdersPane: any;
    LSPS1Order: any;
    LSPS1PaymentAwait: any;
    LSPS7: any;
    LSPS7Order: any;
    LSPS7PaymentAwait: any;
    PendingHTLCs: any;
    OnChainAddresses: any;
    DeveloperTools: any;
    Watchtowers: any;
    WatchtowerDetails: any;
    AddWatchtower: any;
    Chantools: any;
    Sweepremoteclosed: any;
    ActivityExport: any;
    EcashSettings: any;
    ReceiveEcash: any;
    CashuInvoice: any;
    CashuPayment: any;
    CashuToken: any;
    SendEcash: any;
    CREQPayment: any;
    CashuLockSettings: any;
    UnspentTokens: any;
    CashuSeed: any;
    LegacySeedRecovery: any;
    RecoverMintQuote: any;
    CashuPaymentRequest: any;
    CashuSendingLightning: any;
    MultimintPayment: any;
    Mint: any;
    Mints: any;
    AddMint: any;
    CashuTools: any;
    NostrKeysTools: any;
    NostrMintSync: any;
    ZeusPayPlus: any;
    ZeusPayPlusPerks: any;
    WebPortalPOS: any;
    CreateNWCLightningAddress: any;
    NWCAddressInfo: any;
    NWCAddressSettings: any;
    Swaps: any;
    SwapDetails: any;
    SwapsPane: any;
    RefundSwap: any;
    SwapSettings: any;
    NodeConfigExportImport: any;
    KeychainCleanup: any;
    CreateWithdrawalRequest: any;
    WithdrawalRequestInfo: any;
    RedeemWithdrawalRequest: any;
    DonateToZEUS: any;
    ChangeDonationSettings: any;
    WIFSweeper: any;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

export default class App extends React.PureComponent {
    private backPressListenerSubscription: NativeEventSubscription;
    private appStateSubscription: NativeEventSubscription;
    private navigation: any = null;

    private static SCREENS_WITH_CUSTOM_BACK_HANDLER = [
        'SendingLightning',
        'SendingOnChain',
        'CashuSendingLightning',
        'MultimintPayment',
        'Splicing',
        'IntroSplash',
        'NostrContacts'
    ];

    constructor(props: {}) {
        super(props);

        // The stores can outlive the previous App root (see
        // startNewRootSession). Done in the constructor because Wallet's
        // componentDidMount, which checks the session, runs before App's.
        settingsStore.startNewRootSession();
    }

    private handleBackPress = (navigation: any) => {
        const dialogHasBeenClosed = modalStore.closeVisibleModalDialog();
        if (dialogHasBeenClosed) {
            return true;
        }

        const navigationState = navigation.getState();
        const currentRoute =
            navigationState.routes[navigationState.routes.length - 1];

        // a POS terminal handed a share intent: the Lockscreen's own
        // handler drops the payload and returns to POS
        if (
            currentRoute?.name === 'Lockscreen' &&
            currentRoute.params?.shareIntentData &&
            settingsStore.posStatus === 'active'
        ) {
            return false;
        }

        if (settingsStore.loginRequired()) {
            BackHandler.exitApp();
            return true;
        }

        if (App.SCREENS_WITH_CUSTOM_BACK_HANDLER.includes(currentRoute?.name)) {
            return false;
        }

        if (navigationState.routes.length > 1) {
            navigation.pop();
            return true;
        }

        return false;
    };

    componentDidMount() {
        this.appStateSubscription = AppState.addEventListener(
            'change',
            this.handleAppStateChange
        );

        // Ensure stealth mode is in a valid state (safety check)
        StealthModeUtils.fixStealthModeIfNeeded();
    }

    componentWillUnmount() {
        if (this.appStateSubscription) {
            this.appStateSubscription.remove();
        }
    }

    // The Wallet screen's AppState listener locks the app on background and
    // shows the Lockscreen on return. Wallet can be off the stack (it
    // replaces itself with the startup wallet list), so while it is, the
    // lock is applied here.
    private walletScreenMounted = (): boolean =>
        !!this.navigation
            ?.getRootState?.()
            ?.routes?.some((route: any) => route.name === 'Wallet');

    handleAppStateChange = async (nextAppState: string) => {
        if (!this.walletScreenMounted()) {
            if (
                nextAppState === 'background' &&
                settingsStore.loginMethodConfigured() &&
                settingsStore.settings.loginBackground &&
                !shouldSkipBackgroundLock()
            ) {
                settingsStore.setLoginStatus(false);
            } else if (nextAppState === 'active' && this.navigation) {
                // As in Wallet: a lock skipped for a system dialog is due
                // after all if the user was away longer than its limit
                if (skippedBackgroundLockIsOverdue()) {
                    settingsStore.setLoginStatus(false);
                }
                if (settingsStore.loginRequired()) {
                    this.navigation.navigate('Lockscreen');
                }
            }
        }

        if (nextAppState === 'active' && this.navigation) {
            LinkingUtils.resetShareIntentFlag();

            if (Platform.OS === 'android') {
                setTimeout(() => {
                    LinkingUtils.handleAndroidIntents(this.navigation);
                }, 100);
            }
        }

        // Sync stealth mode when app goes to background
        if (nextAppState === 'background') {
            try {
                const settings = await settingsStore.getSettings();
                if (settings?.privacy?.stealthMode) {
                    const stealthApp =
                        settings.privacy.stealthApp || 'calculator';
                    await StealthModeUtils.enableStealthMode(stealthApp);
                } else {
                    // If stealth was toggled off but native state wasn't
                    // synced (e.g. user pressed Home instead of Back),
                    // disable it now
                    const nativeActive =
                        await StealthModeUtils.isStealthModeActive();
                    if (nativeActive) {
                        await StealthModeUtils.disableStealthMode();
                    }
                }
            } catch (error) {
                console.error(
                    'Error applying stealth mode on background:',
                    error
                );
            }
        }
    };

    render() {
        return (
            <Provider
                ActivityStore={activityStore}
                AlertStore={alertStore}
                BalanceStore={balanceStore}
                CashuStore={cashuStore}
                ChannelBackupStore={channelBackupStore}
                ChannelsStore={channelsStore}
                ConnectivityStore={connectivityStore}
                ContactStore={contactStore}
                FeeStore={feeStore}
                FiatStore={fiatStore}
                InventoryStore={inventoryStore}
                InvoicesStore={invoicesStore}
                LightningAddressStore={lightningAddressStore}
                LnurlPayStore={lnurlPayStore}
                LSPStore={lspStore}
                MessageSignStore={messageSignStore}
                ModalStore={modalStore}
                NodeInfoStore={nodeInfoStore}
                NotesStore={notesStore}
                OffersStore={offersStore}
                PaymentsStore={paymentsStore}
                PosStore={posStore}
                SettingsStore={settingsStore}
                SwapStore={swapStore}
                SyncStore={syncStore}
                TransactionsStore={transactionsStore}
                UnitsStore={unitsStore}
                UTXOsStore={utxosStore}
                SweepStore={sweepStore}
                NostrWalletConnectStore={nostrWalletConnectStore}
                SpliceStore={spliceStore}
            >
                <SafeAreaProvider initialMetrics={initialWindowMetrics}>
                    <AppContainer>
                        <PushNotificationManager>
                            <GestureHandlerRootView style={{ flex: 1 }}>
                                <StealthModeWrapper>
                                    <SafeAreaView
                                        style={{ flex: 1 }}
                                        edges={['left', 'right', 'bottom']}
                                    >
                                        <Observer>
                                            {() => (
                                                <>
                                                    <StatusBar
                                                        barStyle={
                                                            isLightTheme()
                                                                ? 'dark-content'
                                                                : 'light-content'
                                                        }
                                                    />
                                                    <NavigationContainer
                                                        ref={(nav) => {
                                                            if (nav != null) {
                                                                this.navigation =
                                                                    nav;

                                                                NavigationService.setTopLevelNavigator(
                                                                    // @ts-ignore:next-line
                                                                    nav
                                                                );
                                                            }
                                                        }}
                                                        // @ts-ignore:next-line

                                                        theme={{
                                                            ...DarkTheme,
                                                            colors: {
                                                                ...DarkTheme.colors,
                                                                background:
                                                                    themeColor(
                                                                        'background'
                                                                    ),
                                                                card: themeColor(
                                                                    'background'
                                                                ),
                                                                notification:
                                                                    themeColor(
                                                                        'text'
                                                                    ),
                                                                primary:
                                                                    themeColor(
                                                                        'highlight'
                                                                    ),
                                                                text: themeColor(
                                                                    'text'
                                                                )
                                                            }
                                                        }}
                                                    >
                                                        <Stack.Navigator
                                                            screenOptions={({
                                                                route
                                                            }) => ({
                                                                headerShown:
                                                                    false,
                                                                animationDuration:
                                                                    Platform.OS ===
                                                                    'android'
                                                                        ? 300
                                                                        : 350,
                                                                // Only override animation when explicitly provided - undefined breaks shared element transitions
                                                                ...((
                                                                    route.params as any
                                                                )?.animation !=
                                                                    null && {
                                                                    animation: (
                                                                        route.params as any
                                                                    ).animation
                                                                })
                                                            })}
                                                            screenListeners={({
                                                                navigation
                                                            }) => ({
                                                                focus: () => {
                                                                    this.backPressListenerSubscription?.remove();
                                                                    this.backPressListenerSubscription =
                                                                        BackHandler.addEventListener(
                                                                            'hardwareBackPress',
                                                                            () =>
                                                                                this.handleBackPress(
                                                                                    navigation
                                                                                )
                                                                        );
                                                                },
                                                                blur: () =>
                                                                    this.backPressListenerSubscription?.remove()
                                                            })}
                                                            UNSTABLE_router={
                                                                lockRouteGuard
                                                            }
                                                        >
                                                            <Stack.Screen
                                                                name="Wallet"
                                                                component={
                                                                    Wallet as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="IntroSplash"
                                                                getComponent={() =>
                                                                    require('./views/IntroSplash')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Onboarding1"
                                                                getComponent={() =>
                                                                    require('./views/Onboarding/Onboarding1')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RecommendedSettings"
                                                                getComponent={() =>
                                                                    require('./views/Onboarding/RecommendedSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="WalletSetup"
                                                                getComponent={() =>
                                                                    require('./views/Onboarding/WalletSetup')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="WalletType"
                                                                getComponent={() =>
                                                                    require('./views/Onboarding/WalletType')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NodeChoice"
                                                                getComponent={() =>
                                                                    require('./views/Onboarding/NodeChoice')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="MintDiscovery"
                                                                getComponent={() =>
                                                                    require('./views/Onboarding/MintDiscovery')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="WalletSettings"
                                                                getComponent={() =>
                                                                    require('./views/Onboarding/WalletSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Lockscreen"
                                                                getComponent={() =>
                                                                    require('./views/Lockscreen')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="Accounts"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Accounts/Accounts')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ChoosePaymentMethod"
                                                                getComponent={() =>
                                                                    require('./views/ChoosePaymentMethod')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ShareIntentProcessing"
                                                                getComponent={() =>
                                                                    require('./views/ShareIntentProcessing')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Send"
                                                                getComponent={() =>
                                                                    require('./views/Send')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Sweep"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Sweep')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="EditFee"
                                                                getComponent={() =>
                                                                    require('./views/EditFee')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Menu"
                                                                getComponent={() =>
                                                                    require('./views/Menu')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Settings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Settings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Tools"
                                                                getComponent={() =>
                                                                    require('./views/Tools')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="WalletConfiguration"
                                                                getComponent={() =>
                                                                    require('./views/Settings/WalletConfiguration')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Wallets"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Wallets')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Networking"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Networking')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Privacy"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Privacy')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="StealthMode"
                                                                getComponent={() =>
                                                                    require('./views/Settings/StealthMode')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Security"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Security')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SetPassword"
                                                                getComponent={() =>
                                                                    require('./views/Settings/SetPassword')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SetDuressPassword"
                                                                getComponent={() =>
                                                                    require('./views/Settings/SetDuressPassword')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SetPin"
                                                                getComponent={() =>
                                                                    require('./views/Settings/SetPin')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SetDuressPin"
                                                                getComponent={() =>
                                                                    require('./views/Settings/SetDuressPin')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Language"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Language')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Currency"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Currency')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SelectCurrency"
                                                                getComponent={() =>
                                                                    require('./views/Settings/SelectCurrency')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Display"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Display')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="DateTime"
                                                                getComponent={() =>
                                                                    require('./views/Settings/DateTime')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ThemePicker"
                                                                getComponent={() =>
                                                                    require('./views/Settings/ThemePicker')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ThemeDetails"
                                                                getComponent={() =>
                                                                    require('./views/Settings/ThemeDetails')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Support"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Support')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Help"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Help')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Sponsors"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Sponsors')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Olympians"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Olympians')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Gods"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Gods')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Mortals"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Mortals')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CertInstallInstructions"
                                                                getComponent={() =>
                                                                    require('./views/Settings/CertInstallInstructions')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SignVerifyMessage"
                                                                getComponent={() =>
                                                                    require('./views/Tools/SignVerifyMessage')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Transaction"
                                                                getComponent={() =>
                                                                    require('./views/Transaction')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Channel"
                                                                getComponent={() =>
                                                                    require('./views/Channels/Channel')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Payment"
                                                                getComponent={() =>
                                                                    require('./views/Payment')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PaymentPaths"
                                                                getComponent={() =>
                                                                    require('./views/PaymentPaths')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Invoice"
                                                                getComponent={() =>
                                                                    require('./views/Invoice')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LnurlPay"
                                                                getComponent={() =>
                                                                    require('./views/LnurlPay/LnurlPay')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ClinkPay"
                                                                getComponent={() =>
                                                                    require('./views/ClinkPay/ClinkPay')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Receive"
                                                                getComponent={() =>
                                                                    require('./views/Receive')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LnurlChannel"
                                                                getComponent={() =>
                                                                    require('./views/LnurlChannel')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LnurlAuth"
                                                                getComponent={() =>
                                                                    require('./views/LnurlAuth')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PaymentRequest"
                                                                getComponent={() =>
                                                                    require('./views/PaymentRequest')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="Bolt12OfferReview"
                                                                getComponent={() =>
                                                                    require('./views/Bolt12OfferReview')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="OpenChannel"
                                                                getComponent={() =>
                                                                    require('./views/OpenChannel')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="VerifyOnChain"
                                                                getComponent={() =>
                                                                    require('./views/VerifyOnChain')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="SendingOnChain"
                                                                getComponent={() =>
                                                                    require('./views/SendingOnChain')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="SendingLightning"
                                                                getComponent={() =>
                                                                    require('./views/SendingLightning')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="NodeInfo"
                                                                getComponent={() =>
                                                                    require('./views/NodeInfo')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Routing"
                                                                getComponent={() =>
                                                                    require('./views/Routing/Routing')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RoutingEvent"
                                                                getComponent={() =>
                                                                    require('./views/Routing/RoutingEvent')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SetFees"
                                                                getComponent={() =>
                                                                    require('./views/Routing/SetFees')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Rebalance"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Rebalance')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RebalancingChannels"
                                                                getComponent={() =>
                                                                    require('./views/Tools/RebalancingChannels')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Splice"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Splice/Splice')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SpliceQRScanner"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Splice/SpliceQRScanner')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SpliceReview"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Splice/SpliceReview')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="Splicing"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Splice/Splicing')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="Activity"
                                                                getComponent={() =>
                                                                    require('./views/Activity/Activity')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ActivityFilter"
                                                                getComponent={() =>
                                                                    require('./views/Activity/ActivityFilter')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CoinControl"
                                                                getComponent={() =>
                                                                    require('./views/UTXOs/CoinControl')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Utxo"
                                                                getComponent={() =>
                                                                    require('./views/UTXOs/UTXO')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ImportAccount"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Accounts/ImportAccount')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ImportingAccount"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Accounts/ImportingAccount')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="HandleAnythingQRScanner"
                                                                getComponent={() =>
                                                                    require('./views/HandleAnythingQRScanner')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SwapsQRScanner"
                                                                getComponent={() =>
                                                                    require('./views/SwapsQRScanner')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RefundSwapQRScanner"
                                                                getComponent={() =>
                                                                    require('./views/RefundSwapQRScanner')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NodeQRCodeScanner"
                                                                getComponent={() =>
                                                                    require('./views/NodeQRScanner')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Order"
                                                                getComponent={() =>
                                                                    require('./views/Order')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PointOfSaleSettings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/PointOfSale')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PointOfSaleRecon"
                                                                getComponent={() =>
                                                                    require('./views/Settings/PointOfSaleRecon')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PointOfSaleReconExport"
                                                                getComponent={() =>
                                                                    require('./views/Settings/PointOfSaleReconExport')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Categories"
                                                                getComponent={() =>
                                                                    require('./views/POS/Categories')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ProductCategoryDetails"
                                                                getComponent={() =>
                                                                    require('./views/POS/ProductCategoryDetails')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Products"
                                                                getComponent={() =>
                                                                    require('./views/POS/Products')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ProductDetails"
                                                                getComponent={() =>
                                                                    require('./views/POS/ProductDetails')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PaymentsSettings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/PaymentsSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="InvoicesSettings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/InvoicesSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NostrWalletConnect"
                                                                getComponent={() =>
                                                                    require('./views/Settings/NostrWalletConnect/NWCConnectionsList')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="AddOrEditNWCConnection"
                                                                getComponent={() =>
                                                                    require('./views/Settings/NostrWalletConnect/AddOrEditNWCConnection')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NWCConnectionDetails"
                                                                getComponent={() =>
                                                                    require('./views/Settings/NostrWalletConnect/NWCConnectionDetails')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NWCConnectionQR"
                                                                getComponent={() =>
                                                                    require('./views/Settings/NostrWalletConnect/NWCConnectionQR')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NWCConnectionActivity"
                                                                getComponent={() =>
                                                                    require('./views/Settings/NostrWalletConnect/NWCConnectionActivity')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NWCConnectionActivityFilter"
                                                                getComponent={() =>
                                                                    require('./views/Settings/NostrWalletConnect/NWCConnectionActivityFilter')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NWCSettings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/NostrWalletConnect/NWCSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Seed"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Seed')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SeedRecovery"
                                                                getComponent={() =>
                                                                    require('./views/Settings/SeedRecovery')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LdkWalletRecoverySettings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/LdkRecovery/LdkWalletRecoverySettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LdkRecoveryVssServer"
                                                                getComponent={() =>
                                                                    require('./views/Settings/LdkRecovery/LdkRecoveryVssServer')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SeedQRExport"
                                                                getComponent={() =>
                                                                    require('./views/Settings/SeedQRExport')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Sync"
                                                                getComponent={() =>
                                                                    require('./views/Sync')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SyncRecovery"
                                                                getComponent={() =>
                                                                    require('./views/SyncRecovery')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="BumpFee"
                                                                getComponent={() =>
                                                                    require('./views/Tools/BumpFee')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="QR"
                                                                getComponent={() =>
                                                                    require('./views/QR')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="AmountKeypad"
                                                                getComponent={() =>
                                                                    require('./views/AmountKeypad')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="AddNotes"
                                                                getComponent={() =>
                                                                    require('./views/AddNotes')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LspExplanationFees"
                                                                getComponent={() =>
                                                                    require('./views/Explanations/LspExplanationFees')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LspExplanationRouting"
                                                                getComponent={() =>
                                                                    require('./views/Explanations/LspExplanationRouting')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LspExplanationWrappedInvoices"
                                                                getComponent={() =>
                                                                    require('./views/Explanations/LspExplanationWrappedInvoices')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LspExplanationOverview"
                                                                getComponent={() =>
                                                                    require('./views/Explanations/LspExplanationOverview')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="EmbeddedNodeSettings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="DisasterRecovery"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/DisasterRecovery')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="DisasterRecoveryAdvanced"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/DisasterRecoveryAdvanced')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Pathfinding"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/Pathfinding')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ExpressGraphSync"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/ExpressGraphSync')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RapidGossipSync"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/RapidGossipSync')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="EsploraServer"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/EsploraServer')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="VssServer"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/VssServer')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PathfindingScorer"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/PathfindingScorer')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LNDLogs"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/LNDLogs')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LDKLogs"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/LDKLogs')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Peers"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/Peers')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NeutrinoPeers"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/Peers/NeutrinoPeers')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ZeroConfPeers"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/Peers/ZeroConfPeers')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="EmbeddedNodeSettingsAdvanced"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/Advanced')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="EmbeddedNodeTroubleshooting"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/Troubleshooting')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="AdvancedRescan"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/AdvancedRescan')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LSPSettings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/LSP')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LightningAddress"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LightningAddressQR"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/LightningAddressQR')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LightningAddressSettings"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/LightningAddressSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CreateCashuLightningAddress"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/LightningAddress/CreateCashuLightningAddress')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CashuLightningAddressInfo"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/LightningAddress/LightningAddressInfo')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CashuLightningAddressSettings"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/LightningAddress/LightningAddressSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Contacts"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Contacts')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="AddContact"
                                                                getComponent={() =>
                                                                    require('./views/Settings/AddContact')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ContactDetails"
                                                                getComponent={() =>
                                                                    require('./views/ContactDetails')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ChangeAddress"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/ChangeAddress')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="EditProfile"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/EditProfile')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PayCodes"
                                                                getComponent={() =>
                                                                    require('./views/PayCodes')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PayCode"
                                                                getComponent={() =>
                                                                    require('./views/PayCode')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CreatePayCode"
                                                                getComponent={() =>
                                                                    require('./views/PayCodeCreate')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Bolt12Address"
                                                                getComponent={() =>
                                                                    require('./views/Settings/Bolt12Address')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SocialMedia"
                                                                getComponent={() =>
                                                                    require('./views/Settings/SocialMedia')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NostrContacts"
                                                                getComponent={() =>
                                                                    require('./views/NostrContacts')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="MultiQR"
                                                                getComponent={() =>
                                                                    require('./views/MultiQR')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CurrencyConverter"
                                                                getComponent={() =>
                                                                    require('./views/Tools/CurrencyConverter')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ChannelsSettings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/ChannelsSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RawTxHex"
                                                                getComponent={() =>
                                                                    require('./views/RawTxHex')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RestoreChannelBackups"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/RestoreChannelBackups')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SetWalletPicture"
                                                                getComponent={() =>
                                                                    require('./views/Settings/SetWalletPicture')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CustodialWalletWarning"
                                                                getComponent={() =>
                                                                    require('./views/Settings/CustodialWalletWarning')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PSBT"
                                                                getComponent={() =>
                                                                    require('./views/PSBT')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="TxHex"
                                                                getComponent={() =>
                                                                    require('./views/TxHex')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LSPServicesList"
                                                                getComponent={() =>
                                                                    require('./views/Settings/LSPServicesList')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LSPS1"
                                                                getComponent={() =>
                                                                    require('./views/LSPS1/index')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LSPS1Settings"
                                                                getComponent={() =>
                                                                    require('./views/LSPS1/Settings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="OrdersPane"
                                                                getComponent={() =>
                                                                    require('./views/LSPS1/OrdersPane')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LSPS1Order"
                                                                getComponent={() =>
                                                                    require('./views/LSPS1/Order')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LSPS1PaymentAwait"
                                                                getComponent={() =>
                                                                    require('./views/LSPS/LSPPaymentAwait')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LSPS7"
                                                                getComponent={() =>
                                                                    require('./views/LSPS7/index')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LSPS7Order"
                                                                getComponent={() =>
                                                                    require('./views/LSPS7/Order')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LSPS7PaymentAwait"
                                                                getComponent={() =>
                                                                    require('./views/LSPS/LSPPaymentAwait')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="PendingHTLCs"
                                                                getComponent={() =>
                                                                    require('./views/PendingHTLCs')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="OnChainAddresses"
                                                                getComponent={() =>
                                                                    require('./views/OnChainAddresses')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="DeveloperTools"
                                                                getComponent={() =>
                                                                    require('./views/Tools/DeveloperTools')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Watchtowers"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Watchtowers/WatchtowerList')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="WatchtowerDetails"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Watchtowers/WatchtowerDetails')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="AddWatchtower"
                                                                getComponent={() =>
                                                                    require('./views/Tools/Watchtowers/AddWatchtower')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Chantools"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/Chantools')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Sweepremoteclosed"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EmbeddedNode/Chantools/Sweepremoteclosed')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ActivityExport"
                                                                getComponent={() =>
                                                                    require('./views/Tools/ActivityExport')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="EcashSettings"
                                                                getComponent={() =>
                                                                    require('./views/Settings/EcashSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ReceiveEcash"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/ReceiveEcash')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CashuInvoice"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/CashuInvoice')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CashuPayment"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/CashuPayment')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CashuToken"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/CashuToken')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SendEcash"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/SendEcash')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CREQPayment"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/CREQPayment')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CashuLockSettings"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/CashuLockSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="UnspentTokens"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/UnspentTokens')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CashuSeed"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/CashuSeed')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="LegacySeedRecovery"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/LegacySeedRecovery')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RecoverMintQuote"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/RecoverMintQuote')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CashuPaymentRequest"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/CashuPaymentRequest')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="CashuSendingLightning"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/CashuSendingLightning')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="MultimintPayment"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/MultimintPayment')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                                options={{
                                                                    gestureEnabled:
                                                                        false // disables swipe back
                                                                }}
                                                            />
                                                            <Stack.Screen
                                                                name="Mint"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/Mint')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Mints"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/Mints')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="AddMint"
                                                                getComponent={() =>
                                                                    require('./views/Cashu/AddMint')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CashuTools"
                                                                getComponent={() =>
                                                                    require('./views/Tools/CashuTools')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NostrKeysTools"
                                                                getComponent={() =>
                                                                    require('./views/Tools/NostrKeys')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NostrMintSync"
                                                                getComponent={() =>
                                                                    require('./views/Tools/NostrKeys/NostrMintSync')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ZeusPayPlus"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/ZeusPayPlus')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ZeusPayPlusPerks"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/ZeusPayPlusPerks')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="WebPortalPOS"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/WebPortalPOS')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CreateNWCLightningAddress"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/CreateNWCLightningAddress')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NWCAddressInfo"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/NWCAddressInfo')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NWCAddressSettings"
                                                                getComponent={() =>
                                                                    require('./views/LightningAddress/NWCAddressSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="Swaps"
                                                                getComponent={() =>
                                                                    require('./views/Swaps/index')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SwapDetails"
                                                                getComponent={() =>
                                                                    require('./views/Swaps/SwapDetails')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SwapsPane"
                                                                getComponent={() =>
                                                                    require('./views/Swaps/SwapsPane')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RefundSwap"
                                                                getComponent={() =>
                                                                    require('./views/Swaps/Refund')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="SwapSettings"
                                                                getComponent={() =>
                                                                    require('./views/Swaps/Settings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="NodeConfigExportImport"
                                                                getComponent={() =>
                                                                    require('./views/Tools/NodeConfigExportImport')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="KeychainCleanup"
                                                                getComponent={() =>
                                                                    require('./views/Tools/KeychainCleanup')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="CreateWithdrawalRequest"
                                                                getComponent={() =>
                                                                    require('./views/Tools/CreateWithdrawalRequest')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="WithdrawalRequestInfo"
                                                                getComponent={() =>
                                                                    require('./views/WithdrawalRequestInfo')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="RedeemWithdrawalRequest"
                                                                getComponent={() =>
                                                                    require('./views/RedeemWithdrawalRequest')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="DonateToZEUS"
                                                                getComponent={() =>
                                                                    require('./views/DonateToZEUS')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="ChangeDonationSettings"
                                                                getComponent={() =>
                                                                    require('./views/ChangeDonationSettings')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                            <Stack.Screen
                                                                name="WIFSweeper"
                                                                getComponent={() =>
                                                                    require('./views/Tools/WIFSweeper')
                                                                        .default as React.ComponentType<any>
                                                                }
                                                            />
                                                        </Stack.Navigator>
                                                    </NavigationContainer>
                                                </>
                                            )}
                                        </Observer>
                                    </SafeAreaView>
                                </StealthModeWrapper>
                                {/* @ts-ignore:next-line */}
                                <AlertModal />
                                {/* @ts-ignore:next-line */}
                                <ExternalLinkModal />
                                {/* @ts-ignore:next-line */}
                                <AndroidNfcModal />
                                {/* @ts-ignore:next-line */}
                                <ShareModal />
                                {/* @ts-ignore:next-line */}
                                <NewChannelModal />
                                {/* @ts-ignore:next-line */}
                                <GraphSyncPromptModal />
                                {/* @ts-ignore:next-line */}
                                <InfoModal />
                                {/* @ts-ignore:next-line */}
                                <RatingModal />
                                {/* @ts-ignore:next-line */}
                                <RestoreChannelModal />
                                <CopiedToastHost />
                                <ThemeTransitionHost />
                            </GestureHandlerRootView>
                        </PushNotificationManager>
                    </AppContainer>
                </SafeAreaProvider>
            </Provider>
        );
    }
}
