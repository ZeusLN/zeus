jest.mock('react-native-reanimated', () => {
    const { View } = require('react-native');
    return {
        __esModule: true,
        default: { View },
        Easing: { bezier: () => () => 0 },
        Extrapolation: { CLAMP: 'clamp' },
        interpolate: (value: number) => value,
        useSharedValue: (value: any) =>
            require('react').useRef({ value }).current,
        useDerivedValue: (updater: () => any) => ({ value: updater() }),
        useAnimatedReaction: () => {},
        useAnimatedStyle: () => ({}),
        withTiming: (toValue: number) => toValue
    };
});
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../stores/Stores', () => ({
    cashuStore: {},
    modalStore: { toggleInfoModal: jest.fn() },
    nodeInfoStore: { supportsOffers: false, supportsListingOffers: false },
    utxosStore: { hideAccount: jest.fn(), unhideAccount: jest.fn() }
}));
jest.mock('../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        supportsOnchainReceiving: jest.fn(),
        supportsCashuWallet: jest.fn(),
        supportsLightningSends: jest.fn(),
        supportsRouting: jest.fn(),
        supportsChannelManagement: jest.fn(),
        supportsCoinControl: jest.fn()
    }
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`,
    isLightTheme: () => false,
    blendHexColors: (a: string, b: string, t: number) => `blend(${a},${b},${t})`
}));
// Each row wrapper is a host carrying the props it was given
jest.mock('./LightningSwipeableRow', () => 'LightningSwipeableRow');
jest.mock('./OnchainSwipeableRow', () => 'OnchainSwipeableRow');
jest.mock('./EcashSwipeableRow', () => 'EcashSwipeableRow');
jest.mock('../LinearGradient', () => 'LinearGradient');
jest.mock('../Amount', () => 'Amount');
jest.mock('../Pill', () => 'Pill');
jest.mock('../MintAvatar', () => 'MintAvatar');
jest.mock('../Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress }: any) => (
        <Pressable role="button" onPress={onPress}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../assets/images/SVG/Add.svg', () => 'Add');
jest.mock('../../assets/images/SVG/Caret Down.svg', () => 'CaretDown');
jest.mock('../../assets/images/SVG/Coins.svg', () => 'Coins');
jest.mock('../../assets/images/SVG/eye_closed.svg', () => 'EyeClosed');
jest.mock('../../assets/images/SVG/eye_opened.svg', () => 'EyeOpened');
jest.mock('../../assets/images/SVG/Mint.svg', () => 'Mint');
jest.mock('../../assets/images/SVG/MintToken.svg', () => 'MintToken');
jest.mock('../../assets/images/SVG/Receive.svg', () => 'Receive');
jest.mock('../../assets/images/SVG/Routing.svg', () => 'Routing');
jest.mock('../../assets/images/SVG/Send.svg', () => 'Send');
jest.mock('../../components/SVG/EcashSvg', () => 'EcashSvg');
jest.mock('../../components/SVG/OnChainSvg', () => 'OnChainSvg');
jest.mock('../../components/SVG/LightningSvg', () => 'LightningSvg');
jest.mock('../../components/SVG/MatiSvg', () => 'MatiSvg');

import * as React from 'react';
import {
    fireEvent,
    render,
    screen,
    within
} from '@testing-library/react-native';

import LayerBalances from './index';
import BackendUtils from '../../utils/BackendUtils';
import * as Stores from '../../stores/Stores';

const { cashuStore, modalStore, nodeInfoStore, utxosStore } = Stores as any;

const WRAPPERS = [
    'LightningSwipeableRow',
    'OnchainSwipeableRow',
    'EcashSwipeableRow'
];
const MORE = 'components.LayerBalances.moreAccounts';

beforeEach(() => {
    (BackendUtils.supportsOnchainReceiving as jest.Mock).mockReturnValue(true);
    (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(false);
    (BackendUtils.supportsLightningSends as jest.Mock).mockReturnValue(true);
    (BackendUtils.supportsRouting as jest.Mock).mockReturnValue(false);
    (BackendUtils.supportsChannelManagement as jest.Mock).mockReturnValue(true);
    (BackendUtils.supportsCoinControl as jest.Mock).mockReturnValue(true);
    utxosStore.hideAccount.mockClear();
    utxosStore.unhideAccount.mockClear();
    modalStore.toggleInfoModal.mockClear();
    nodeInfoStore.supportsOffers = false;
    nodeInfoStore.supportsListingOffers = false;
    Object.assign(cashuStore, {
        totalBalanceSats: 0,
        mintUrls: ['https://mint.example'],
        mintInfos: {},
        mintBalances: {}
    });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

const renderBalances = ({
    balances = {},
    cashu = {},
    channels = [],
    pendingChannels = [],
    totalOutbound = 0,
    totalInbound = 0,
    totalOffline = 0,
    accounts = [],
    enableCashu = false,
    isSyncing = false,
    ...props
}: {
    balances?: Record<string, number>;
    cashu?: Record<string, any>;
    channels?: any[];
    pendingChannels?: any[];
    totalOutbound?: number;
    totalInbound?: number;
    totalOffline?: number;
    accounts?: any[];
    enableCashu?: boolean;
    isSyncing?: boolean;
    [prop: string]: any;
} = {}) => {
    Object.assign(cashuStore, cashu);
    const navigation = { navigate: jest.fn() };
    const onRefresh = jest.fn();
    return render(
        <LayerBalances
            {...({
                navigation,
                onRefresh,
                BalanceStore: {
                    lightningBalance: 50_000,
                    totalBlockchainBalance: 80_000,
                    settledBlockchainBalance: 75_000,
                    confirmedBlockchainBalance: 75_000,
                    unconfirmedBlockchainBalance: 0,
                    pendingOpenBalance: 0,
                    pendingCloseBalance: 0,
                    ...balances
                },
                CashuStore: cashuStore,
                ChannelsStore: {
                    channels,
                    pendingChannels,
                    totalOutbound,
                    totalInbound,
                    totalOffline
                },
                NodeInfoStore: nodeInfoStore,
                SyncStore: { isSyncing },
                UTXOsStore: { accounts },
                SettingsStore: {
                    settings: { ecash: { enableCashu } }
                },
                ...props
            } as any)}
        />
    ).then(() => ({ navigation, onRefresh }));
};

// Each balance card header: its optional swipe wrapper (in locked/selection mode),
// the props it was given, the label shown, the gradient, and the header balance
const rows = () =>
    screen.container
        .queryAll((n) => n.type === 'LinearGradient')
        .map((gradient) => {
            let wrapper: any = gradient.parent;
            while (wrapper && !WRAPPERS.includes(wrapper.type)) {
                wrapper = wrapper.parent;
            }
            const texts = within(gradient)
                .queryAllByText(/.*/)
                .map((n) => n.props.children);
            return {
                wrapper: wrapper?.type,
                props: wrapper?.props,
                label: texts[0],
                texts,
                gradient: gradient.props.colors,
                balance: gradient.queryAll((n) => n.type === 'Amount')[0]?.props
                    .sats
            };
        });

const row = (label: string) => rows().find((r) => r.label === label)!;

describe('LayerBalances layers', () => {
    it('shows Lightning and on-chain balances', async () => {
        await renderBalances();

        expect(rows().map((r) => [r.label, r.balance])).toEqual([
            ['general.lightning', '50000.000'],
            ['general.onchain', '75000.000']
        ]);
    });

    it('leaves on-chain out when the backend has none', async () => {
        (BackendUtils.supportsOnchainReceiving as jest.Mock).mockReturnValue(
            false
        );
        await renderBalances();

        expect(rows().map((r) => r.label)).toEqual(['general.lightning']);
    });

    it('passes the payment details to each row in locked selection mode', async () => {
        await renderBalances({
            value: 'bc1qdest',
            satAmount: '1000',
            lightning: 'lnbc1invoice',
            offer: 'lno1offer',
            locked: true
        });

        expect(row('general.lightning').wrapper).toBe('LightningSwipeableRow');
        expect(row('general.lightning').props).toMatchObject({
            lightning: 'lnbc1invoice',
            offer: 'lno1offer',
            locked: true
        });
        expect(row('general.onchain').wrapper).toBe('OnchainSwipeableRow');
        expect(row('general.onchain').props).toMatchObject({
            value: 'bc1qdest',
            satAmount: 1000,
            locked: true
        });
    });

    it('offers to move funds to Lightning when only on-chain has funds', async () => {
        const { navigation } = await renderBalances({
            balances: { lightningBalance: 0 }
        });

        await fireEvent.press(
            screen.getByRole('button', {
                name: 'components.LayerBalances.moveFundsToLn'
            })
        );

        expect(navigation.navigate).toHaveBeenCalledWith('OpenChannel');
    });

    it.each([
        ['Lightning has funds', { lightningBalance: 1 }],
        [
            'there are no funds',
            { lightningBalance: 0, totalBlockchainBalance: 0 }
        ]
    ])('does not offer to move funds when %s', async (_label, balances) => {
        await renderBalances({ balances });

        expect(
            screen.queryByText('components.LayerBalances.moveFundsToLn')
        ).not.toBeOnTheScreen();
    });

    it('refreshes on pull', async () => {
        const { onRefresh } = await renderBalances();

        screen.container
            .queryAll((n) => n.props.onRefresh)[0]
            .props.onRefresh();

        expect(onRefresh).toHaveBeenCalled();
    });

    it('blocks expanding Lightning and On-chain while syncing', async () => {
        await renderBalances({ isSyncing: true });

        await fireEvent.press(screen.getByText('general.lightning'));

        expect(modalStore.toggleInfoModal).toHaveBeenCalledWith({
            text: 'views.Wallet.waitForSync'
        });
        expect(screen.queryByText('general.receive')).not.toBeOnTheScreen();
    });
});

describe('LayerBalances expandable cards', () => {
    it('expands Lightning to show quick actions, channels, liquidity, and open channel footer', async () => {
        const channel = {
            chan_id: '12345',
            displayName: 'Olympus LSP',
            localBalance: '50000',
            remoteBalance: '150000',
            sendingCapacity: '48000',
            receivingCapacity: '148000',
            isActive: true
        };
        const { navigation } = await renderBalances({
            channels: [channel],
            totalOutbound: 48_000,
            totalInbound: 148_000
        });

        expect(screen.queryByText('Olympus LSP')).not.toBeOnTheScreen();

        await fireEvent.press(screen.getByText('general.lightning'));

        expect(screen.getByText('Olympus LSP')).toBeOnTheScreen();
        expect(screen.getByText('general.receive')).toBeOnTheScreen();
        expect(screen.getByText('general.send')).toBeOnTheScreen();

        await fireEvent.press(screen.getByText('Olympus LSP'));
        expect(navigation.navigate).toHaveBeenCalledWith('Channel', {
            channel
        });

        await fireEvent.press(
            screen.getByText('components.LayerBalances.liquidity')
        );
        expect(
            screen.getByText('views.Channel.outboundCapacity')
        ).toBeOnTheScreen();
        expect(
            screen.getByText('views.Channel.inboundCapacity')
        ).toBeOnTheScreen();

        await fireEvent.press(
            screen.getByText('views.OpenChannel.openChannel')
        );
        expect(navigation.navigate).toHaveBeenCalledWith('OpenChannel');
    });

    it('uses ChannelsStore online totals and shows offline capacity when peers are offline', async () => {
        const onlineChannel = {
            chan_id: '1',
            displayName: 'Online Peer',
            localBalance: '50000',
            remoteBalance: '100000',
            sendingCapacity: '48000',
            receivingCapacity: '98000',
            isActive: true
        };
        const offlineChannel = {
            chan_id: '2',
            displayName: 'Offline Peer',
            localBalance: '40000',
            remoteBalance: '60000',
            sendingCapacity: '38000',
            receivingCapacity: '58000',
            isActive: false
        };
        await renderBalances({
            channels: [onlineChannel, offlineChannel],
            totalOutbound: 48_000,
            totalInbound: 98_000,
            totalOffline: 96_000
        });

        await fireEvent.press(screen.getByText('general.lightning'));
        await fireEvent.press(
            screen.getByText('components.LayerBalances.liquidity')
        );

        expect(
            screen.getByText('views.Channel.Total.offline')
        ).toBeOnTheScreen();
        const amounts = screen.container
            .queryAll((n) => n.type === 'Amount')
            .map((n) => n.props.sats);
        expect(amounts).toContain(48_000);
        expect(amounts).toContain(98_000);
        expect(amounts).toContain(96_000);
        expect(amounts).not.toContain(86_000);
    });

    it('labels closing, force-closing, and waiting-close channels as Closing instead of Pending', async () => {
        await renderBalances({
            pendingChannels: [
                {
                    channel_point: 'open:0',
                    displayName: 'Opening Peer',
                    localBalance: '10000',
                    pendingOpen: true
                },
                {
                    channel_point: 'close:0',
                    displayName: 'Coop Close Peer',
                    localBalance: '20000',
                    pendingClose: true
                },
                {
                    channel_point: 'force:0',
                    displayName: 'Force Close Peer',
                    localBalance: '30000',
                    forceClose: true
                },
                {
                    channel_point: 'wait:0',
                    displayName: 'Wait Close Peer',
                    localBalance: '40000',
                    closing: true
                }
            ]
        });

        await fireEvent.press(screen.getByText('general.lightning'));

        expect(
            screen.getAllByText(/views\.Wallet\.Wallet\.pending/)
        ).toHaveLength(1);
        expect(screen.getAllByText(/channel\.status\.closing/)).toHaveLength(3);
    });

    it('expands On-chain to show quick actions and confirmed/unconfirmed breakdown', async () => {
        const { navigation } = await renderBalances({
            balances: {
                settledBlockchainBalance: 75_000,
                confirmedBlockchainBalance: 70_000,
                unconfirmedBlockchainBalance: 5_000
            }
        });

        await fireEvent.press(screen.getByText('general.onchain'));

        expect(screen.getByText('general.confirmed')).toBeOnTheScreen();
        expect(screen.getByText('general.unconfirmed')).toBeOnTheScreen();

        await fireEvent.press(screen.getByText('general.coins'));
        expect(navigation.navigate).toHaveBeenCalledWith('CoinControl', {
            account: undefined
        });
    });

    it('switches the expanded card when another layer header is tapped', async () => {
        await renderBalances();

        await fireEvent.press(screen.getByText('general.lightning'));
        expect(
            screen.getByText('components.LayerBalances.noChannels')
        ).toBeOnTheScreen();

        await fireEvent.press(screen.getByText('general.onchain'));
        expect(screen.getByText('general.coins')).toBeOnTheScreen();
    });
});

describe('LayerBalances ecash', () => {
    const mints = [
        'https://a.mint',
        'https://b.mint',
        'https://c.mint',
        'https://d.mint'
    ];

    beforeEach(() => {
        (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(true);
    });

    it('shows the ecash balance, marked custodial, with mint icons and expandable mint rows', async () => {
        const { navigation } = await renderBalances({
            enableCashu: true,
            cashu: {
                totalBalanceSats: 2_100,
                mintUrls: mints,
                mintInfos: {
                    'https://a.mint': {
                        name: 'Mint A',
                        icon_url: 'https://a.mint/icon.png'
                    }
                },
                mintBalances: {
                    'https://a.mint': 1_500,
                    'https://b.mint': 600
                }
            }
        });

        const ecash = row('Ecash');
        expect(ecash.balance).toBe('2100.000');
        const avatars = screen.container.queryAll(
            (n) => n.type === 'MintAvatar'
        );
        expect(avatars.map((n) => n.props.mintUrl)).toEqual(mints.slice(0, 3));
        expect(avatars[0].props).toMatchObject({
            name: 'Mint A',
            iconUrl: 'https://a.mint/icon.png'
        });
        expect(screen.getByText('+1')).toBeOnTheScreen();
        expect(
            screen.container
                .queryAll((n) => n.type === 'Pill')
                .map((n) => n.props.title)
        ).toEqual(['GENERAL.CUSTODIALWALLET']);

        await fireEvent.press(screen.getByText('Ecash'));
        expect(screen.getByText('Mint A')).toBeOnTheScreen();
        expect(screen.getByText('b.mint')).toBeOnTheScreen();

        await fireEvent.press(screen.getByText('views.Cashu.AddMint.title'));
        expect(navigation.navigate).toHaveBeenCalledWith('AddMint');
    });

    it('asks for a mint instead of a balance when none is set up and navigates to Mints on press', async () => {
        const { navigation } = await renderBalances({
            enableCashu: true,
            cashu: { mintUrls: [] }
        });

        const ecash = row('Ecash');
        expect(ecash.balance).toBeUndefined();
        expect(
            screen.container
                .queryAll((n) => n.type === 'Pill')
                .map((n) => n.props.title)
        ).toEqual(['CASHU.TAPTOCONFIGURE']);

        await fireEvent.press(screen.getByText('Ecash'));
        expect(navigation.navigate).toHaveBeenCalledWith('Mints');
    });

    it('is left out while Cashu is turned off', async () => {
        await renderBalances();

        expect(row('Ecash')).toBeUndefined();
    });

    it('warms the ecash row color from exactly 10,000 sats', async () => {
        await renderBalances({
            enableCashu: true,
            cashu: { totalBalanceSats: 10_000 }
        });

        expect(row('Ecash').gradient).toEqual([
            'blend(theme:buttonBackground,theme:warning,0.1)',
            'theme:error'
        ]);
    });

    it('scales the warning blend with the ecash balance', async () => {
        await renderBalances({
            enableCashu: true,
            cashu: { totalBalanceSats: 50_000 }
        });

        expect(row('Ecash').gradient).toEqual([
            'blend(theme:buttonBackground,theme:warning,0.5)',
            'theme:error'
        ]);
    });

    it('keeps the plain row color below 10,000 sats', async () => {
        await renderBalances({
            enableCashu: true,
            cashu: { totalBalanceSats: 9_999 }
        });

        expect(row('Ecash').gradient).toBe('theme:buttonGradient');
    });
});

describe('LayerBalances accounts', () => {
    const ACCOUNTS = [
        { name: 'savings', XFP: 'abcd1234', balance: 30_000 },
        { name: 'cold', balance: 0, watch_only: true },
        { name: 'old', balance: 5, hidden: true }
    ];

    it('lists visible accounts with their fingerprint and watch-only icon', async () => {
        await renderBalances({ accounts: ACCOUNTS });

        expect(rows().map((r) => r.label)).toEqual([
            'general.lightning',
            'general.onchain',
            'savings',
            'cold'
        ]);
        expect(row('savings')).toMatchObject({
            texts: ['savings', 'abcd1234'],
            balance: 30_000
        });
        expect(
            screen.container.queryAll((n) => n.type === 'MatiSvg')
        ).toHaveLength(1);
    });

    it('lists hidden accounts too in edit mode, and locks every row', async () => {
        await renderBalances({ accounts: ACCOUNTS, editMode: true });

        expect(row('old').props).toMatchObject({ hidden: true, locked: true });
        expect(row('general.lightning').props.locked).toBe(true);
    });

    it('hides and unhides accounts from edit mode', async () => {
        await renderBalances({ accounts: ACCOUNTS, editMode: true });

        await fireEvent.press(
            screen.container.queryAll((n) => n.type === 'EyeOpened')[0]
        );
        await fireEvent.press(
            screen.container.queryAll((n) => n.type === 'EyeClosed')[0]
        );

        expect(utxosStore.hideAccount).toHaveBeenCalledWith('savings');
        expect(utxosStore.unhideAccount).toHaveBeenCalledWith('old');
    });

    it('shows only the first account and a link to the rest when consolidated', async () => {
        const { navigation } = await renderBalances({
            accounts: [
                { name: 'savings', balance: 30_000 },
                { name: 'spending', balance: 1_000 },
                { name: 'gifts', balance: 500 }
            ],
            consolidated: true
        });

        expect(rows().map((r) => r.label)).toEqual([
            'general.lightning',
            'general.onchain',
            'savings',
            MORE
        ]);
        expect(row(MORE).texts).toEqual([MORE, '+2']);

        await fireEvent.press(screen.getByText(MORE));

        expect(navigation.navigate).toHaveBeenCalledWith('Accounts');
    });

    it('shows no link when there is only one account', async () => {
        await renderBalances({
            accounts: [{ name: 'savings', balance: 30_000 }],
            consolidated: true
        });

        expect(row(MORE)).toBeUndefined();
    });
});
