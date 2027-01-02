jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ ListItem: 'ListItem' }));
jest.mock('../../../../components/Button', () => 'Button');
jest.mock('../../../../components/Header', () => 'Header');
jest.mock('../../../../components/Text', () => 'Text');
jest.mock('../../../../components/TextInput', () => 'TextInput');
jest.mock('../../../../components/Screen', () => 'Screen');
jest.mock('../../../../components/Switch', () => 'Switch');
jest.mock('../../../../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../../../../components/SuccessErrorMessage', () => ({
    SuccessMessage: 'SuccessMessage',
    WarningMessage: 'WarningMessage',
    ErrorMessage: 'ErrorMessage'
}));
jest.mock('../../../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../../../assets/images/SVG/Stopwatch.svg', () => 'Stopwatch');
jest.mock('../../../../stores/SettingsStore', () => ({
    DEFAULT_NEUTRINO_PEERS_MAINNET: [],
    DEFAULT_NEUTRINO_PEERS_TESTNET: []
}));
jest.mock('../../../../utils/NeutrinoPeersUtils', () => ({
    bitcoinP2pPort: () => 8333,
    optimizeNeutrinoPeers: jest.fn(),
    pingPeer: jest.fn(),
    NEUTRINO_PING_THRESHOLD_MS: 1000
}));
jest.mock('../../../../utils/LocaleUtils');
jest.mock('../../../../utils/RestartUtils', () => ({
    restartNeeded: jest.fn()
}));
jest.mock('../../../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => key
}));

import { Alert } from 'react-native';
import NeutrinoPeers from './NeutrinoPeers';
import {
    optimizeNeutrinoPeers,
    pingPeer
} from '../../../../utils/NeutrinoPeersUtils';
import { restartNeeded } from '../../../../utils/RestartUtils';

const optimizeMock = optimizeNeutrinoPeers as jest.Mock;
const pingMock = pingPeer as jest.Mock;

const OPTIMIZE = 'views.Settings.EmbeddedNode.NeutrinoPeers.optimize';

const findWhere = (node: any, matches: (node: any) => boolean): any => {
    if (Array.isArray(node))
        return node.map((child) => findWhere(child, matches)).find(Boolean);
    if (!node?.props) return undefined;
    if (matches(node)) return node;
    return findWhere(Object.values(node.props), matches);
};
const find = (node: any) => findWhere(node, (n) => n.props.title === OPTIMIZE);

const setup = (after: any, network: string = 'Mainnet', initial: any = {}) => {
    let settings: any = {
        neutrinoPeersMainnet: ['a', 'b'],
        neutrinoPeersTestnet: ['t'],
        dontAllowOtherPeers: true,
        ...initial
    };
    const SettingsStore = {
        settings,
        embeddedLndNetwork: network,
        getSettings: jest.fn(async () => settings),
        updateSettings: jest.fn()
    };
    optimizeMock.mockImplementation(async () => {
        settings = { ...settings, ...after };
    });
    const view = new NeutrinoPeers({
        navigation: {},
        SettingsStore
    } as any);
    view.setState = (patch: any) => Object.assign(view.state, patch);
    const press = () => find(view.render()).props.onPress();
    const toggle = () =>
        findWhere(
            view.render(),
            (n) => n.type === 'Switch'
        ).props.onValueChange();
    const reset = () =>
        findWhere(
            view.render(),
            (n) => n.props.title === 'general.reset'
        ).props.onPress();
    return { view, press, toggle, reset, SettingsStore };
};

describe('NeutrinoPeers Optimize', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    it.each([
        ['the same peers', { neutrinoPeersMainnet: ['a', 'b'] }, 0],
        ['a new order', { neutrinoPeersMainnet: ['b', 'a'] }, 0],
        ['other peers', { neutrinoPeersMainnet: ['a', 'c'] }, 1],
        ['only the flag changed', { dontAllowOtherPeersMainnet: false }, 1]
    ])('with %s asks for a restart %#', async (_, after, restarts) => {
        const { view, press } = setup(after);

        await press();

        expect(restartNeeded).toHaveBeenCalledTimes(restarts);
        expect(view.state.dontAllowOtherPeers).toBe(
            (after as any).dontAllowOtherPeersMainnet ?? true
        );
    });

    it.each([
        ['testnet peers changed', { neutrinoPeersTestnet: ['u'] }, 1],
        ['mainnet peers changed', { neutrinoPeersMainnet: ['c'] }, 0],
        ['its flag changed', { dontAllowOtherPeersTestnet: false }, 1],
        ['the mainnet flag changed', { dontAllowOtherPeersMainnet: false }, 0]
    ])(
        'on testnet with %s asks for a restart %#',
        async (_, after, restarts) => {
            await setup(after, 'Testnet').press();

            expect(optimizeMock).toHaveBeenCalledWith(true, undefined, true);
            expect(restartNeeded).toHaveBeenCalledTimes(restarts);
        }
    );

    it.each([
        ['succeeds', () => optimizeMock.mockResolvedValue(undefined)],
        ['fails', () => optimizeMock.mockRejectedValue(new Error('offline'))]
    ])('can run again after a run that %s', async (_, outcome) => {
        const { press } = setup({});
        outcome();

        await press();
        await press();

        expect(optimizeMock).toHaveBeenCalledTimes(2);
    });

    it('re-enables the button and asks for no restart when it fails', async () => {
        const { view, press } = setup({});
        optimizeMock.mockRejectedValue(new Error('offline'));

        await press();

        expect(view.state.loading).toBe(false);
        expect(restartNeeded).not.toHaveBeenCalled();
    });

    it('runs once for two quick presses', async () => {
        const { press } = setup({});

        await Promise.all([press(), press()]);

        expect(optimizeMock).toHaveBeenCalledTimes(1);
    });

    it('lets the Optimize button replace peers the user entered', async () => {
        const { press } = setup(
            { neutrinoPeersMainnet: ['a', 'b'] },
            'Mainnet',
            { neutrinoPeersMainnet: ['bitcoind.home.example'] }
        );

        await press();

        expect(optimizeMock).toHaveBeenCalledWith(false, undefined, true);
    });

    it('does not optimize under embedded Tor, and says why', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const { press } = setup({}, 'Mainnet', { embeddedTor: true });

        await press();

        expect(alert).toHaveBeenCalledWith(
            OPTIMIZE,
            'views.Settings.EmbeddedNode.NeutrinoPeers.optimizeTor'
        );
        expect(optimizeMock).not.toHaveBeenCalled();
        expect(restartNeeded).not.toHaveBeenCalled();
    });
});

describe('NeutrinoPeers peer restriction per network', () => {
    beforeEach(() => jest.clearAllMocks());

    it.each([
        ['Mainnet', 'dontAllowOtherPeersMainnet'],
        ['Testnet', 'dontAllowOtherPeersTestnet']
    ])('on %s shows, toggles and resets %s', async (network, key) => {
        const { view, toggle, reset, SettingsStore } = setup({}, network, {
            dontAllowOtherPeers: false,
            [key]: true
        });
        expect(view.state.dontAllowOtherPeers).toBe(true);

        await toggle();
        expect(SettingsStore.updateSettings).toHaveBeenLastCalledWith({
            [key]: false
        });

        Object.assign(view.state, { dontAllowOtherPeers: true });
        await reset();
        expect(SettingsStore.updateSettings).toHaveBeenLastCalledWith(
            expect.objectContaining({ [key]: false })
        );
    });
});

const INVALID = 'views.Settings.EmbeddedNode.NeutrinoPeers.invalidPeer';
const EXISTS = 'views.Settings.EmbeddedNode.NeutrinoPeers.peerExists';

const setupAdd = (network: string = 'Mainnet') => {
    const SettingsStore = {
        settings: {
            neutrinoPeersMainnet: ['Node.Example.com'],
            neutrinoPeersTestnet: ['t.example.com'],
            dontAllowOtherPeers: false
        },
        embeddedLndNetwork: network,
        updateSettings: jest.fn(async () => {})
    };
    const view = new NeutrinoPeers({ navigation: {}, SettingsStore } as any);
    view.setState = (patch: any) => Object.assign(view.state, patch);
    const type = (text: string) => view.setState({ addPeer: text });
    const addButton = () =>
        findWhere(view.render(), (n) => n.props.icon?.name === 'plus');
    const errorText = () =>
        [INVALID, EXISTS].find(
            (key) =>
                !!findWhere(
                    view.render(),
                    (n) => n.props.children === key && n.type === 'Text'
                )
        );
    return { view, SettingsStore, type, addButton, errorText };
};

describe('NeutrinoPeers add peer', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        pingMock.mockResolvedValue({ ms: 50, reachable: true });
    });

    it.each(['dnodnod', 'localhost', '999.1.1.1', 'http://a.example.com'])(
        'refuses %j and says why',
        async (text) => {
            const { view, SettingsStore, type, addButton, errorText } =
                setupAdd();
            type(text);

            expect(errorText()).toBe(INVALID);
            await addButton().props.onPress();

            expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
            expect(restartNeeded).not.toHaveBeenCalled();
            expect(view.state.neutrinoPeers).toEqual(['Node.Example.com']);
        }
    );

    it('refuses a peer already in the list, whatever its case', async () => {
        const { SettingsStore, type, addButton, errorText } = setupAdd();
        type(' node.example.COM ');

        expect(errorText()).toBe(EXISTS);
        await addButton().props.onPress();

        expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
    });

    it('adds a valid peer, trimmed, and asks for a restart', async () => {
        const { view, SettingsStore, type, addButton, errorText } = setupAdd();
        type('  btcd2.lnolymp.us:8333 ');

        expect(errorText()).toBeUndefined();
        await addButton().props.onPress();

        expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
            neutrinoPeersMainnet: ['Node.Example.com', 'btcd2.lnolymp.us:8333']
        });
        expect(view.state.addPeer).toBe('');
        expect(restartNeeded).toHaveBeenCalledTimes(1);
    });

    it('saves a testnet peer to the testnet list', async () => {
        const { SettingsStore, type, addButton } = setupAdd('Testnet');
        type('1.2.3.4');

        await addButton().props.onPress();

        expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
            neutrinoPeersTestnet: ['t.example.com', '1.2.3.4']
        });
    });

    it('does not ping an invalid peer', async () => {
        const { view, type } = setupAdd();
        type('dnodnod');
        const stopwatch = findWhere(
            view.render(),
            (n) => n.props.children?.type === 'Stopwatch'
        );

        await stopwatch.props.onPress();

        expect(pingMock).not.toHaveBeenCalled();
    });

    it('pings a valid peer', async () => {
        const { view, type } = setupAdd();
        type(' btcd2.lnolymp.us ');
        const stopwatch = findWhere(
            view.render(),
            (n) => n.props.children?.type === 'Stopwatch'
        );

        await stopwatch.props.onPress();

        expect(pingMock).toHaveBeenCalledWith(
            'btcd2.lnolymp.us',
            undefined,
            8333
        );
    });

    it('pings a peer that is already in the list', async () => {
        const { view, type, errorText } = setupAdd();
        type('node.example.com');
        expect(errorText()).toBe(EXISTS);
        const stopwatch = findWhere(
            view.render(),
            (n) => n.props.children?.type === 'Stopwatch'
        );

        await stopwatch.props.onPress();

        expect(pingMock).toHaveBeenCalledWith(
            'node.example.com',
            undefined,
            8333
        );
    });

    it.each([
        ['empty', '', true, true],
        ['invalid', 'dnodnod', true, true],
        ['already in the list', 'node.example.com', false, true],
        ['valid', 'btcd2.lnolymp.us', false, false]
    ])(
        'with %s text, ping disabled is %s and add disabled is %s',
        (_, text, pingDisabled, addDisabled) => {
            const { view, type, addButton } = setupAdd();
            type(text);
            const stopwatch = findWhere(
                view.render(),
                (n) => n.props.children?.type === 'Stopwatch'
            );

            expect(!!stopwatch.props.disabled).toBe(pingDisabled);
            expect(!!addButton().props.disabled).toBe(addDisabled);
        }
    );

    it('dims the stopwatch while the text is not a valid peer', () => {
        const { view, type } = setupAdd();
        const fill = () =>
            findWhere(view.render(), (n) => n.type === 'Stopwatch').props.fill;

        type('btcd2.lnolymp.us');
        expect(fill()).toBe('text');
        type('dnodnod');
        expect(fill()).toBe('secondaryText');
    });

    it.each([
        ['invalid', 'dnodnod', true],
        ['already in the list', 'node.example.com', true],
        ['valid', 'btcd2.lnolymp.us', false],
        ['empty', '', false]
    ])('with %s text the input is flagged and red: %s', (_, text, flagged) => {
        const { view, type } = setupAdd();
        type(text);
        const input = findWhere(
            view.render(),
            (n) => n.props.placeholder === 'btcd.lnolymp.us'
        );

        expect(input.props.error).toBe(flagged);
        expect(input.props.textColor).toBe(flagged ? 'error' : 'text');
    });

    it('announces the reason as an alert', () => {
        const { view, type } = setupAdd();
        type('dnodnod');
        const alert = findWhere(
            view.render(),
            (n) => n.props.accessibilityRole === 'alert'
        );

        expect(alert.props.children.props.children).toBe(INVALID);
        expect(alert.props.accessibilityLiveRegion).toBe('polite');
    });
});
