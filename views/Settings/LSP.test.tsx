jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => {
    const { Text, View } = require('react-native');
    const ListItem: any = ({ children }: any) => <View>{children}</View>;
    ListItem.Title = ({ children }: any) => <Text>{children}</Text>;
    ListItem.Content = ListItem;
    return { Icon: 'Icon', ListItem };
});
jest.mock('../../stores/Stores');
jest.mock('../../stores/SettingsStore', () => ({
    DEFAULT_LSP_MAINNET: 'https://flow.zeuslsp.com',
    DEFAULT_LSP_TESTNET: 'https://flow.testnet.zeuslsp.com',
    DEFAULT_LSP_MUTINYNET: 'https://flow.mutinynet.zeuslsp.com',
    DEFAULT_LSP_SHRINCSNET: '',
    getLspConfigForNetwork: (settings: any, nodeInfo: any) => ({
        flowHost: nodeInfo?.isShrincsnet
            ? settings.lspShrincsnet || ''
            : nodeInfo?.isTestNet
            ? settings.lspTestnet
            : settings.lspMainnet,
        defaultFlowHost: nodeInfo?.isShrincsnet
            ? ''
            : 'https://flow.zeuslsp.com'
    })
}));
jest.mock('../../utils/BackendUtils', () => ({
    supportsSimpleTaprootChannels: jest.fn(() => false)
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../utils/UrlUtils', () => ({ goToUrl: jest.fn() }));
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Switch', () => 'Switch');
jest.mock('../../components/TextInput', () => 'TextInput');

import * as React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import LSP from './LSP';
import BackendUtils from '../../utils/BackendUtils';

const mount = async (
    settings: any,
    nodeInfo: any = {},
    flowState: any = { flowLspNotConfigured: false }
) => {
    const SettingsStore = {
        settings: { enableLSP: true, nodes: [], selectedNode: 0, ...settings },
        updateSettings: jest.fn().mockResolvedValue({})
    };
    const NodeInfoStore = {
        nodeInfo,
        flowLspNotConfigured: () => flowState
    };
    await render(
        <LSP
            navigation={{} as any}
            SettingsStore={SettingsStore as any}
            NodeInfoStore={NodeInfoStore as any}
        />
    );
    return { SettingsStore };
};

// the LSP host field, then the discount code field
const fields = () =>
    screen.container.queryAll((n: any) => n.type === 'TextInput');
const typeHost = (text: string) =>
    act(async () => fields()[0].props.onChangeText(text));
const typeAccessKey = (text: string) =>
    act(async () => fields()[1].props.onChangeText(text));

describe('LSP settings discount code', () => {
    it('clears the discount code when the host is edited', async () => {
        const { SettingsStore } = await mount({
            lspMainnet: 'https://lsp-a.example',
            lspAccessKey: 'key-for-lsp-a'
        });

        await typeHost('https://lsp-b.example');

        expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
            lspMainnet: 'https://lsp-b.example',
            lspAccessKey: ''
        });
        expect(fields()[1].props.value).toBe('');
    });

    it('restores the discount code when the host is edited back', async () => {
        const { SettingsStore } = await mount({
            lspMainnet: 'https://lsp-a.example',
            lspAccessKey: 'k'
        });

        await typeHost('https://lsp-a.exampleX');
        await typeHost('https://lsp-a.example');

        expect(SettingsStore.updateSettings).toHaveBeenLastCalledWith({
            lspMainnet: 'https://lsp-a.example',
            lspAccessKey: 'k'
        });
        expect(fields()[1].props.value).toBe('k');
    });

    it('keeps the discount code when the same host is pasted', async () => {
        const { SettingsStore } = await mount({
            lspMainnet: 'https://lsp-a.example',
            lspAccessKey: 'k'
        });

        await typeHost(' https://lsp-a.example ');

        expect(SettingsStore.updateSettings).toHaveBeenLastCalledWith({
            lspMainnet: ' https://lsp-a.example '
        });
        expect(fields()[1].props.value).toBe('k');
    });

    it('clears it when the testnet host is edited', async () => {
        const { SettingsStore } = await mount(
            {
                lspTestnet: 'https://lsp-a.example',
                lspAccessKey: 'key-for-lsp-a'
            },
            { isTestNet: true }
        );

        await typeHost('https://lsp-b.example');

        expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
            lspTestnet: 'https://lsp-b.example',
            lspAccessKey: ''
        });
    });

    it('writes only the host when no discount code is set', async () => {
        const { SettingsStore } = await mount({
            lspMainnet: 'https://lsp-a.example',
            lspAccessKey: ''
        });

        await typeHost('https://lsp-b.example');

        expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
            lspMainnet: 'https://lsp-b.example'
        });
    });

    it('keeps a code entered after the host was changed', async () => {
        const { SettingsStore } = await mount({
            lspMainnet: 'https://lsp-a.example',
            lspAccessKey: ''
        });

        await typeHost('https://lsp-b.example');
        await typeAccessKey('key-for-lsp-b');

        expect(SettingsStore.updateSettings).toHaveBeenLastCalledWith({
            lspAccessKey: 'key-for-lsp-b'
        });
    });
});

describe('LSP settings simple taproot request', () => {
    // the Enable LSP switch, then the simple taproot switch when the
    // backend supports simple taproot channels
    const switches = () =>
        screen.container.queryAll((n: any) => n.type === 'Switch');
    const resetButtons = () =>
        screen.container.queryAll((n: any) => n.type === 'Button');
    // everything else at its default, so only the request decides
    // whether reset is offered
    const defaults = {
        lspMainnet: 'https://flow.zeuslsp.com',
        lspAccessKey: ''
    };

    beforeEach(() => {
        jest.mocked(BackendUtils.supportsSimpleTaprootChannels).mockReturnValue(
            true
        );
    });

    afterEach(() => {
        jest.mocked(BackendUtils.supportsSimpleTaprootChannels).mockReturnValue(
            false
        );
    });

    it('reads an absent setting as off and offers no reset', async () => {
        await mount(defaults);

        expect(switches()).toHaveLength(2);
        expect(switches()[1].props.value).toBe(false);
        expect(resetButtons()).toHaveLength(0);
    });

    it('offers a reset when the request is on, and reset turns it off', async () => {
        const { SettingsStore } = await mount({
            ...defaults,
            requestSimpleTaproot: true
        });

        expect(switches()[1].props.value).toBe(true);
        expect(resetButtons()).toHaveLength(1);

        await act(async () => resetButtons()[0].props.onPress());

        expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
            enableLSP: true,
            lspMainnet: 'https://flow.zeuslsp.com',
            lspTestnet: 'https://flow.testnet.zeuslsp.com',
            lspMutinynet: 'https://flow.mutinynet.zeuslsp.com',
            lspShrincsnet: '',
            lspAccessKey: '',
            requestSimpleTaproot: false
        });
        expect(switches()[1].props.value).toBe(false);
    });

    it('offers no reset for the request when the backend does not support simple taproot channels', async () => {
        jest.mocked(BackendUtils.supportsSimpleTaprootChannels).mockReturnValue(
            false
        );

        await mount({ ...defaults, requestSimpleTaproot: true });

        expect(switches()).toHaveLength(1);
        expect(resetButtons()).toHaveLength(0);
    });
});

describe('LSP settings on a network with no Flow host (#5681)', () => {
    it('still shows the host field, so one can be entered', async () => {
        const { SettingsStore } = await mount(
            { lspMainnet: '' },
            { isRegTest: true },
            // the node is ready, only the host is missing
            { flowLspNotConfigured: true, nodeNotConfigured: false }
        );

        expect(fields()).toHaveLength(2);
        await typeHost('http://localhost:8080');
        expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
            lspMainnet: 'http://localhost:8080'
        });
    });

    it('shows the node checklist instead when the node is not set up for Flow', async () => {
        await mount(
            {},
            {},
            { flowLspNotConfigured: true, nodeNotConfigured: true }
        );

        expect(fields()).toHaveLength(0);
    });
});

describe('LSP settings reset', () => {
    const resetButtons = () =>
        screen.container.queryAll((n: any) => n.type === 'Button');

    // The network rules of SettingsStore: regtest and plain signet have no
    // Flow LSP, and the stored mainnet default reads as no host there
    beforeEach(() => {
        jest.spyOn(
            jest.requireMock('../../stores/SettingsStore'),
            'getLspConfigForNetwork'
        ).mockImplementation((settings: any, nodeInfo: any) => {
            const noLsp =
                !nodeInfo?.isMutinynet &&
                !nodeInfo?.isShrincsnet &&
                (!!nodeInfo?.isRegTest || !!nodeInfo?.isSigNet);
            return {
                flowHost: nodeInfo?.isShrincsnet
                    ? settings.lspShrincsnet || ''
                    : nodeInfo?.isMutinynet
                    ? settings.lspMutinynet
                    : nodeInfo?.isTestNet
                    ? settings.lspTestnet
                    : noLsp &&
                      settings.lspMainnet === 'https://flow.zeuslsp.com'
                    ? ''
                    : settings.lspMainnet,
                defaultFlowHost: nodeInfo?.isShrincsnet
                    ? ''
                    : nodeInfo?.isMutinynet
                    ? 'https://flow.mutinynet.zeuslsp.com'
                    : nodeInfo?.isTestNet
                    ? 'https://flow.testnet.zeuslsp.com'
                    : noLsp
                    ? ''
                    : 'https://flow.zeuslsp.com'
            };
        });
    });
    afterEach(() => jest.restoreAllMocks());

    // On regtest and signet, Reset showed the mainnet host, which the saved
    // settings resolve to no host, and stayed visible (#6077)
    it.each([
        [
            'regtest',
            { isRegTest: true },
            { lspMainnet: 'http://localhost:8080' },
            ''
        ],
        [
            'signet',
            { isSigNet: true },
            { lspMainnet: 'http://localhost:8080' },
            ''
        ],
        [
            'SHRINCSnet',
            { isSigNet: true, isShrincsnet: true },
            { lspShrincsnet: 'https://flow.shrincsnet.example' },
            ''
        ],
        [
            'Mutinynet',
            { isSigNet: true, isMutinynet: true },
            { lspMutinynet: 'https://lsp.example' },
            'https://flow.mutinynet.zeuslsp.com'
        ],
        [
            'testnet',
            { isTestNet: true },
            { lspTestnet: 'https://lsp.example' },
            'https://flow.testnet.zeuslsp.com'
        ],
        [
            'mainnet',
            {},
            { lspMainnet: 'https://lsp.example' },
            'https://flow.zeuslsp.com'
        ]
    ])(
        'resets the host on %s to its default and hides Reset',
        async (_network, nodeInfo, settings, defaultHost) => {
            await mount({ lspAccessKey: '', ...settings }, nodeInfo);
            expect(resetButtons()).toHaveLength(1);

            await act(async () => resetButtons()[0].props.onPress());

            expect(fields()[0].props.value).toBe(defaultHost);
            expect(resetButtons()).toHaveLength(0);
        }
    );

    it('writes to lspShrincsnet when editing the Flow host on SHRINCSnet', async () => {
        const { SettingsStore } = await mount(
            { lspShrincsnet: '', lspAccessKey: '' },
            { isSigNet: true, isShrincsnet: true }
        );

        await typeHost('https://flow.shrincsnet.zeuslsp.com');

        expect(SettingsStore.updateSettings).toHaveBeenCalledWith({
            lspShrincsnet: 'https://flow.shrincsnet.zeuslsp.com'
        });
    });
});
