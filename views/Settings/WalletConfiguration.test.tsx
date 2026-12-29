jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@react-native-clipboard/clipboard', () => ({
    getString: jest.fn(() => Promise.resolve('')),
    setString: jest.fn()
}));
jest.mock('../../backends/LNC/credentialStore', () => ({
    hash: jest.fn(),
    LNC_STORAGE_KEY: 'lnc'
}));
jest.mock('../../stores/Stores');
jest.mock('../../stores/SettingsStore', () => ({
    INTERFACE_KEYS: [],
    LNC_MAILBOX_KEYS: [],
    EMBEDDED_NODE_NETWORK_KEYS: [],
    BLOCK_EXPLORER_KEYS: [],
    DEFAULT_MEMPOOL_INSTANCE: 'https://mempool.space',
    MEMPOOL_INSTANCE_KEYS: [],
    getLspConfigForNetwork: jest.fn(() => ({})),
    getTrustedZeroConfPeers: jest.fn(() => [])
}));
jest.mock('../../utils/BackendUtils', () => ({
    disconnect: jest.fn(() => Promise.resolve())
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (color: string) => (color === 'error' ? '#ff0000' : '#000000')
}));
jest.mock('../../utils/ActionUtils', () => ({
    confirmAction: jest.fn()
}));
jest.mock('../../utils/NavigationUtils', () => ({
    reAuthNavigation: jest.fn()
}));
jest.mock('../../utils/PhotoUtils', () => ({ getPhoto: jest.fn() }));
jest.mock('../../utils/DataClearUtils', () => ({
    clearNodeKeychainData: jest.fn(() => Promise.resolve()),
    clearCDKDatabase: jest.fn(() => Promise.resolve()),
    clearCDKDatabaseForNode: jest.fn(() => Promise.resolve()),
    deleteNodeDataDirectoryWithRetry: jest.fn(() => Promise.resolve(true))
}));
jest.mock('../../utils/LndMobileUtils', () => ({
    createLndWallet: jest.fn(),
    stopLnd: jest.fn(() => Promise.resolve())
}));
jest.mock('../../utils/NeutrinoPeersUtils', () => ({
    optimizeNeutrinoPeers: jest.fn(() => Promise.resolve())
}));
jest.mock('../../utils/LdkNodeUtils', () => ({
    getDefaultEsploraServer: jest.fn(() => ''),
    getDefaultRgsServer: jest.fn(() => ''),
    DEFAULT_VSS_SERVER: '',
    DEFAULT_SCORER_URL: 'https://scorer.default',
    createLdkNodeWallet: jest.fn(() => Promise.resolve({})),
    stopLdkNode: jest.fn(() => Promise.resolve())
}));
jest.mock('../../storage', () => ({
    getItem: jest.fn(() => Promise.resolve(null))
}));
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" onPress={onPress} disabled={disabled}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../components/CollapsedQR', () => 'CollapsedQR');
jest.mock('../../components/DropdownSetting', () => 'DropdownSetting');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/KeyValue', () => 'KeyValue');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
// the app's Modal reads the login state from SettingsStore, which the
// Stores mock does not have
jest.mock('../../components/Modal', () => require('react-native').Modal);
jest.mock('../../components/Pill', () => 'Pill');
jest.mock('../../components/Screen', () => 'Screen');
jest.mock('../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage',
    WarningMessage: 'WarningMessage'
}));
jest.mock('../../components/Switch', () => 'Switch');
jest.mock('../../components/TextInput', () => {
    const { TextInput } = require('react-native');
    return (props: any) => <TextInput {...props} />;
});
jest.mock('../../components/Accordion', () => 'Accordion');
jest.mock('../../components/VssServerPicker', () => ({
    __esModule: true,
    default: 'VssServerPicker',
    isVssServerValid: () => true
}));
jest.mock('../../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../../components/ShowHideToggle', () => 'ShowHideToggle');
jest.mock('../../assets/images/SVG/Scan.svg', () => 'Scan');
jest.mock('../../assets/images/SVG/Add.svg', () => 'AddIcon');

import * as React from 'react';
import { Alert } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import WalletConfiguration from './WalletConfiguration';
import { confirmAction } from '../../utils/ActionUtils';
import { createLdkNodeWallet, stopLdkNode } from '../../utils/LdkNodeUtils';
import { createLndWallet } from '../../utils/LndMobileUtils';
import Storage from '../../storage';
import { CUSTODIAL_LNDHUBS } from '../../utils/AddressUtils';
import {
    clearCDKDatabase,
    clearNodeKeychainData,
    deleteNodeDataDirectoryWithRetry
} from '../../utils/DataClearUtils';
import BackendUtils from '../../utils/BackendUtils';
import { reAuthNavigation } from '../../utils/NavigationUtils';
import { WALLET_FORM_FIELDS } from '../../utils/WalletFormUtils';

const LNDHUB_IMPORT = 'lndhub://alice:secret@https://lndhub.example.com';
const LNDCONNECT_IMPORT =
    'lndconnect://new-node.example.com:8080?macaroon=AgEDbG5k';
const CLNREST_IMPORT = 'clnrest+https://new-cln.example.com:3010?rune=newrune';

// The node renderView opened the screen on
let openedNode: any;

// Opens the screen on an existing node at index 1, so a save neither
// reconnects (the active node is 0) nor creates a new entry. Save is only
// shown once the form differs from the node.
const renderView = async (
    node: any,
    {
        clipboard = false,
        params = {}
    }: { clipboard?: boolean; params?: any } = {}
) => {
    openedNode = node;
    const settings: any = {
        privacy: { clipboard },
        selectedNode: 0,
        nodes: [{}, node]
    };
    // Applies the update before resolving, like SettingsStore
    const updateSettings = jest.fn((update: any) => {
        Object.assign(
            settings,
            typeof update === 'function' ? update(settings) : update
        );
        return Promise.resolve(settings);
    });
    const SettingsStore = {
        settings,
        updateSettings,
        setConnectingStatus: jest.fn()
    };
    const navigation = {
        goBack: jest.fn(),
        navigate: jest.fn(),
        reset: jest.fn()
    };
    await render(
        <WalletConfiguration
            {...({
                navigation,
                route: { params: { node, index: 1, ...params } },
                SettingsStore
            } as any)}
        />
    );
    return { updateSettings, navigation };
};

// The node the last save writes into slot 1 of the saved nodes, which
// holds the node the screen was opened on
const savedNode = (updateSettings: jest.Mock) => {
    const calls = updateSettings.mock.calls as any[];
    const update = calls[calls.length - 1][0];
    return update({ nodes: [{}, openedNode] }).nodes[1];
};

const pressButton = (name: string) =>
    fireEvent.press(screen.getByRole('button', { name }));

const save = () => pressButton('views.Settings.WalletConfiguration.saveWallet');

const editNickname = (nickname = 'Edited') =>
    fireEvent.changeText(
        screen.getByPlaceholderText('general.defaultNodeNickname'),
        nickname
    );

// Save on a config without certificate verification asks first
const saveWithoutCertVerification = async () => {
    await save();
    await pressButton(
        'views.Settings.WalletConfiguration.certificateUnderstand'
    );
};

const interfaceDropdown = () =>
    screen.container.queryAll(
        (n) =>
            n.type === 'DropdownSetting' &&
            n.props.title ===
                'views.Settings.WalletConfiguration.walletInterface'
    )[0];

// The Header mock does not render its props, so the right side of the
// header is rendered on its own. Call it last: it replaces `screen`.
const scanButton = async () => {
    const header = screen.container.queryAll((n) => n.type === 'Header')[0];
    await render(header.props.rightComponent);
    return screen.container.queryAll((n) => n.type === 'Scan')[0];
};

const importButton = () =>
    screen.queryByRole('button', {
        name: 'views.Settings.AddEditNode.import'
    });

const LND_NODE = {
    implementation: 'lnd',
    host: 'https://node.example.com',
    port: '8080',
    macaroonHex: 'deadbeef',
    rune: 'rune',
    certVerification: true
};

describe('WalletConfiguration', () => {
    beforeEach(() => {
        (confirmAction as jest.Mock).mockClear();
        (Clipboard.getString as jest.Mock).mockClear().mockResolvedValue('');
    });

    describe('lndhub clipboard import', () => {
        it('offers a copied lndhub address and clears REST fields left over from a previous config', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(LNDHUB_IMPORT);
            const { updateSettings } = await renderView(
                { ...LND_NODE, host: 'http://192.168.1.50' },
                { clipboard: true }
            );
            expect(
                screen.getByText('lndhub://********@https://lndhub.example.com')
            ).toBeOnTheScreen();

            await pressButton('views.Settings.AddEditNode.import');
            expect(
                screen.queryByText(
                    'lndhub://********@https://lndhub.example.com'
                )
            ).not.toBeOnTheScreen();
            expect(interfaceDropdown().props.selectedValue).toBe('lndhub');
            expect(screen.getByPlaceholderText('https://')).toHaveDisplayValue(
                'https://lndhub.example.com'
            );

            await save();

            expect(savedNode(updateSettings)).toMatchObject({
                implementation: 'lndhub',
                lndhubUrl: 'https://lndhub.example.com',
                username: 'alice',
                password: 'secret',
                host: '',
                port: '',
                macaroonHex: '',
                rune: ''
            });
        });

        it('does not read the clipboard when clipboard reading is off', async () => {
            await renderView(LND_NODE);

            expect(Clipboard.getString).not.toHaveBeenCalled();
            expect(
                screen.queryByRole('button', {
                    name: 'views.Settings.AddEditNode.import'
                })
            ).not.toBeOnTheScreen();
        });
    });

    describe('clipboard import banner', () => {
        it('does not show the lndhub login and password', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(LNDHUB_IMPORT);
            await renderView(LND_NODE, { clipboard: true });

            expect(
                screen.getByText('lndhub://********@https://lndhub.example.com')
            ).toBeOnTheScreen();
            expect(screen.queryByText(/secret/)).not.toBeOnTheScreen();
        });

        it('does not show the clnrest rune', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                'clnrest://cln.local:3010?rune=8hJ6ZKFvRune'
            );
            await renderView(LND_NODE, { clipboard: true });

            expect(
                screen.getByText('clnrest://cln.local:3010?rune=********')
            ).toBeOnTheScreen();
            expect(screen.queryByText(/8hJ6ZKFvRune/)).not.toBeOnTheScreen();
        });

        it('imports the unredacted lndhub password', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(LNDHUB_IMPORT);
            await renderView(LND_NODE, { clipboard: true });

            await pressButton('views.Settings.AddEditNode.import');

            const [username, password] = screen.getAllByPlaceholderText('...');
            expect(username).toHaveDisplayValue('alice');
            expect(password).toHaveDisplayValue('secret');
        });
    });

    describe('header scan button', () => {
        it.each([
            [
                'an LDK Node',
                { implementation: 'ldk-node', ldkMnemonic: 'abandon' }
            ],
            [
                'an embedded LND',
                { implementation: 'embedded-lnd', adminMacaroon: 'beef' }
            ]
        ])('is not shown on %s wallet that is set up', async (_, node) => {
            await renderView(node);

            expect(await scanButton()).toBeUndefined();
        });

        it('opens the scanner on a remote wallet', async () => {
            const { navigation } = await renderView(LND_NODE);

            const button = await scanButton();
            expect(button).toBeDefined();
            await fireEvent.press(button);

            expect(navigation.navigate).toHaveBeenCalledWith(
                'HandleAnythingQRScanner'
            );
        });

        it('is shown on a new wallet', async () => {
            await renderView(undefined, { params: { newEntry: true } });

            expect(await scanButton()).toBeDefined();
        });
    });

    describe('while an embedded LND wallet is being created', () => {
        // Presses Create on a new embedded LND wallet, with a connection
        // string on the clipboard. createLndWallet stays pending until the
        // test settles it.
        const startCreating = async () => {
            let fail: (error: Error) => void = () => {};
            (createLndWallet as jest.Mock).mockReturnValue(
                new Promise((_resolve, reject) => (fail = reject))
            );
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                LNDCONNECT_IMPORT
            );
            await render(
                <WalletConfiguration
                    {...({
                        navigation: {
                            goBack: jest.fn(),
                            navigate: jest.fn(),
                            reset: jest.fn()
                        },
                        route: {
                            params: {
                                node: { implementation: 'embedded-lnd' },
                                newEntry: true
                            }
                        },
                        SettingsStore: {
                            settings: {
                                privacy: { clipboard: true },
                                selectedNode: 0
                            },
                            updateSettings: jest.fn(() => Promise.resolve()),
                            setConnectingStatus: jest.fn()
                        },
                        SyncStore: { reset: jest.fn() }
                    } as any)}
                />
            );
            // The press handler waits for createLndWallet. The Pressable's
            // onClick calls it without waiting for it, so the act below ends
            // while the creation is pending (fireEvent would keep its act
            // open until then).
            const create = screen.getByRole('button', {
                name: 'views.Settings.NodeConfiguration.createWallet'
            });
            await act(async () => {
                create.props.onClick({ nativeEvent: {} });
            });
            const failCreation = async () => {
                await act(async () => {
                    fail(new Error('wallet creation failed'));
                    await new Promise(setImmediate);
                });
            };
            return { failCreation };
        };

        let log: jest.SpyInstance;
        beforeEach(() => {
            // createNewWallet logs the failed creation
            log = jest.spyOn(console, 'log').mockImplementation(() => {});
        });
        afterEach(() => log.mockRestore());

        it('offers no clipboard import, interface change or scan', async () => {
            const { failCreation } = await startCreating();

            expect(createLndWallet).toHaveBeenCalled();
            expect(importButton()).not.toBeOnTheScreen();
            expect(interfaceDropdown()).toBeUndefined();
            const scan = await scanButton();

            await failCreation();
            expect(scan).toBeUndefined();
        });

        it('offers them again when the creation fails', async () => {
            const { failCreation } = await startCreating();

            await failCreation();

            expect(importButton()).toBeOnTheScreen();
            expect(interfaceDropdown()).toBeDefined();
            expect(await scanButton()).toBeDefined();
        });
    });

    describe('LNC keys', () => {
        const PAIRING_PHRASE =
            'cherry truth mask employ box silver mass bunker fiscal vote';
        const LOCAL_KEY = 'd1'.repeat(32);
        const REMOTE_KEY = '02' + 'd2'.repeat(32);

        beforeEach(() => {
            (Storage.getItem as jest.Mock).mockResolvedValue(
                JSON.stringify({ localKey: LOCAL_KEY, remoteKey: REMOTE_KEY })
            );
        });

        afterEach(() => {
            (Storage.getItem as jest.Mock).mockResolvedValue(null);
        });

        it('masks the local and remote keys like the pairing phrase', async () => {
            await renderView({
                implementation: 'lightning-node-connect',
                pairingPhrase: PAIRING_PHRASE
            });

            expect(
                screen.getByDisplayValue(PAIRING_PHRASE).props.secureTextEntry
            ).toBe(true);
            expect(
                screen.getByDisplayValue(LOCAL_KEY).props.secureTextEntry
            ).toBe(true);
            expect(
                screen.getByDisplayValue(REMOTE_KEY).props.secureTextEntry
            ).toBe(true);
        });

        it('shows the keys after the show/hide toggle is pressed', async () => {
            await renderView({
                implementation: 'lightning-node-connect',
                pairingPhrase: PAIRING_PHRASE
            });

            const [toggle] = screen.container.queryAll(
                (n) => n.type === 'ShowHideToggle'
            );
            await act(async () => toggle.props.onPress());

            expect(
                screen.getByDisplayValue(LOCAL_KEY).props.secureTextEntry
            ).toBe(false);
            expect(
                screen.getByDisplayValue(REMOTE_KEY).props.secureTextEntry
            ).toBe(false);
        });
    });

    describe('lndhub account creation', () => {
        const createAccount = jest.fn(() => Promise.resolve({}));

        // A new lndhub wallet with Use Tor on and no account yet
        const renderForm = async (lndhubUrl: string) => {
            await render(
                <WalletConfiguration
                    {...({
                        navigation: { goBack: jest.fn(), navigate: jest.fn() },
                        route: {
                            params: {
                                node: {
                                    implementation: 'lndhub',
                                    lndhubUrl,
                                    certVerification: true,
                                    enableTor: true
                                },
                                newEntry: true
                            }
                        },
                        SettingsStore: {
                            settings: { privacy: { clipboard: false } },
                            createAccount
                        }
                    } as any)}
                />
            );
        };

        beforeEach(() => {
            createAccount.mockClear();
        });

        it('passes Use Tor for a custom server', async () => {
            await renderForm('https://lndhub.example.com');

            await pressButton('views.Settings.AddEditNode.createLndhub');

            expect(createAccount).toHaveBeenCalledWith(
                'https://lndhub.example.com',
                true,
                true
            );
        });

        it('passes Use Tor for a listed custodial server after the warning', async () => {
            const custodialUrl = CUSTODIAL_LNDHUBS[0];
            await renderForm(custodialUrl);

            await pressButton('views.Settings.AddEditNode.createLndhub');
            expect(createAccount).not.toHaveBeenCalled();

            await pressButton('views.Settings.AddEditNode.lndhubUnderstand');

            expect(createAccount).toHaveBeenCalledWith(
                custodialUrl,
                true,
                true
            );
        });
    });

    describe('deleting an LNC wallet', () => {
        const LNC_NODE = {
            implementation: 'lightning-node-connect',
            nickname: 'Node at home',
            pairingPhrase:
                'cherry truth mask employ box silver mass bunker fiscal vote'
        };

        // Deletes the wallet at index 1 of nodes through the Delete button
        const deleteSecondWallet = async (nodes: any[]) => {
            const SettingsStore = {
                settings: { privacy: { clipboard: false }, nodes },
                updateSettings: jest.fn((update: any) =>
                    Promise.resolve(update({ nodes }))
                ),
                setConnectingStatus: jest.fn()
            };
            await render(
                <WalletConfiguration
                    {...({
                        navigation: {
                            goBack: jest.fn(),
                            navigate: jest.fn(),
                            popTo: jest.fn(),
                            reset: jest.fn()
                        },
                        route: {
                            params: { node: nodes[1], index: 1 }
                        },
                        SettingsStore
                    } as any)}
                />
            );

            await pressButton(
                'views.Settings.WalletConfiguration.deleteWallet'
            );
            const [, , proceed] = (confirmAction as jest.Mock).mock.calls[0];
            await act(async () => proceed.onPress());
        };

        beforeEach(() => {
            (clearNodeKeychainData as jest.Mock).mockClear();
        });

        it('keeps the LNC credentials while a copy uses the same pairing phrase', async () => {
            const copy = { ...LNC_NODE, nickname: 'Node at home copy' };
            await deleteSecondWallet([LNC_NODE, copy]);

            expect(clearNodeKeychainData).toHaveBeenCalledWith(copy, {
                keepLncCredentials: true
            });
        });

        it('clears the LNC credentials of the last wallet with the pairing phrase', async () => {
            const other = {
                ...LNC_NODE,
                nickname: 'Other node',
                pairingPhrase:
                    'ozone ozone ozone ozone ozone ozone ozone ozone ozone ozone'
            };
            await deleteSecondWallet([LNC_NODE, other]);

            expect(clearNodeKeychainData).toHaveBeenCalledWith(other, {
                keepLncCredentials: false
            });
        });
    });

    describe('replacing an LNC pairing phrase', () => {
        const OLD_PHRASE =
            'cherry truth mask employ box silver mass bunker fiscal vote';
        const NEW_PHRASE =
            'ozone ozone ozone ozone ozone ozone ozone ozone ozone ozone';
        const LNC_NODE = {
            implementation: 'lightning-node-connect',
            nickname: 'Node at home',
            pairingPhrase: OLD_PHRASE
        };

        // Opens the wallet at `index` of nodes, pastes `phrase` into the
        // pairing phrase field and saves
        const saveWithPhrase = async (
            nodes: any[],
            index: number,
            phrase: string,
            // What the settings update resolves with; the saved nodes by
            // default
            resolveWith: (saved: any) => any = (saved) => saved,
            // the active wallet when Save is tapped
            selectedNode = 0
        ) => {
            const SettingsStore = {
                settings: {
                    privacy: { clipboard: false },
                    nodes,
                    selectedNode
                },
                updateSettings: jest.fn((update: any) =>
                    Promise.resolve(resolveWith(update({ nodes })))
                ),
                setConnectingStatus: jest.fn()
            };
            const navigation = {
                goBack: jest.fn(),
                navigate: jest.fn(),
                reset: jest.fn()
            };
            await render(
                <WalletConfiguration
                    {...({
                        navigation,
                        route: {
                            params: { node: nodes[index], index }
                        },
                        SettingsStore
                    } as any)}
                />
            );

            await act(async () =>
                fireEvent.changeText(
                    screen.getByDisplayValue(OLD_PHRASE),
                    phrase
                )
            );
            // the pasted phrase can be the stored one
            await editNickname();
            await save();
            return { navigation, SettingsStore };
        };

        beforeEach(() => {
            (clearNodeKeychainData as jest.Mock).mockReset();
            (clearNodeKeychainData as jest.Mock).mockResolvedValue(undefined);
            (BackendUtils.disconnect as jest.Mock).mockClear();
        });

        it('clears the credentials of the replaced phrase', async () => {
            await saveWithPhrase([{}, LNC_NODE], 1, NEW_PHRASE);

            expect(clearNodeKeychainData).toHaveBeenCalledTimes(1);
            expect(clearNodeKeychainData).toHaveBeenCalledWith({
                pairingPhrase: OLD_PHRASE
            });
        });

        it('clears them after the active wallet is disconnected', async () => {
            await saveWithPhrase([LNC_NODE], 0, NEW_PHRASE);

            expect(clearNodeKeychainData).toHaveBeenCalledWith({
                pairingPhrase: OLD_PHRASE
            });
            expect(
                (BackendUtils.disconnect as jest.Mock).mock
                    .invocationCallOrder[0]
            ).toBeLessThan(
                (clearNodeKeychainData as jest.Mock).mock.invocationCallOrder[0]
            );
        });

        it('keeps the credentials when the phrase is unchanged', async () => {
            await saveWithPhrase([{}, LNC_NODE], 1, `  ${OLD_PHRASE}`);

            expect(clearNodeKeychainData).not.toHaveBeenCalled();
        });

        it('keeps the credentials while a copy uses the replaced phrase', async () => {
            const copy = { ...LNC_NODE, nickname: 'Node at home copy' };
            await saveWithPhrase([copy, LNC_NODE], 1, NEW_PHRASE);

            expect(clearNodeKeychainData).not.toHaveBeenCalled();
        });

        it('keeps the credentials when the save does not return the nodes', async () => {
            const { navigation } = await saveWithPhrase(
                [{}, LNC_NODE],
                1,
                NEW_PHRASE,
                () => undefined
            );

            expect(clearNodeKeychainData).not.toHaveBeenCalled();
            expect(navigation.goBack).toHaveBeenCalledTimes(1);
        });

        it('keeps them when the saved nodes are not a list', async () => {
            await saveWithPhrase([{}, LNC_NODE], 1, NEW_PHRASE, () => ({
                nodes: undefined
            }));

            expect(clearNodeKeychainData).not.toHaveBeenCalled();
        });

        // A write queued ahead of the save can change the active wallet
        // after Save read the settings, so the saved settings decide
        // whether the edited wallet is the active one
        describe('when the active wallet changed before the save was written', () => {
            const reconnect = {
                index: 0,
                routes: [{ name: 'Wallet' }]
            };

            it('reconnects a wallet that became active', async () => {
                const { navigation, SettingsStore } = await saveWithPhrase(
                    [{}, LNC_NODE],
                    1,
                    NEW_PHRASE,
                    (saved) => ({ ...saved, selectedNode: 1 })
                );

                expect(BackendUtils.disconnect).toHaveBeenCalledTimes(1);
                expect(SettingsStore.setConnectingStatus).toHaveBeenCalledWith(
                    true
                );
                expect(navigation.reset).toHaveBeenCalledWith(reconnect);
                expect(navigation.goBack).not.toHaveBeenCalled();
            });

            it('leaves the screen of a wallet that is no longer active', async () => {
                const { navigation, SettingsStore } = await saveWithPhrase(
                    [LNC_NODE, {}],
                    0,
                    NEW_PHRASE,
                    (saved) => ({ ...saved, selectedNode: 1 })
                );

                expect(BackendUtils.disconnect).not.toHaveBeenCalled();
                expect(
                    SettingsStore.setConnectingStatus
                ).not.toHaveBeenCalled();
                expect(navigation.reset).not.toHaveBeenCalled();
                expect(navigation.goBack).toHaveBeenCalledTimes(1);
            });

            it('goes by the settings read at Save when the save returns none', async () => {
                const { navigation } = await saveWithPhrase(
                    [{}, LNC_NODE],
                    1,
                    NEW_PHRASE,
                    () => undefined,
                    1
                );

                expect(BackendUtils.disconnect).toHaveBeenCalledTimes(1);
                expect(navigation.reset).toHaveBeenCalledWith(reconnect);
                expect(navigation.goBack).not.toHaveBeenCalled();
            });
        });

        // The save makes a new embedded LND wallet the active one
        it.each([
            ['at the index the list gave it', 1],
            ['at a stale index', 3]
        ])('opens a new embedded LND wallet stored %s', async (_, index) => {
            const nodes = [{}];
            const SettingsStore = {
                settings: {
                    privacy: { clipboard: false },
                    nodes,
                    selectedNode: 0
                },
                updateSettings: jest.fn((update: any) =>
                    Promise.resolve({ selectedNode: 0, ...update({ nodes }) })
                ),
                setConnectingStatus: jest.fn()
            };
            const navigation = {
                goBack: jest.fn(),
                navigate: jest.fn(),
                reset: jest.fn()
            };
            // The save of a new embedded LND wallet follows wallet creation
            // in native code, so it is called on the mounted view
            const view: { current?: any } = {};
            const proto = (WalletConfiguration as any).prototype;
            const didMount = proto.componentDidMount;
            const mounted = jest
                .spyOn(proto, 'componentDidMount')
                .mockImplementation(function (this: any) {
                    view.current = this;
                    return didMount.call(this);
                });
            await render(
                <WalletConfiguration
                    {...({
                        navigation,
                        route: {
                            params: {
                                node: { implementation: 'embedded-lnd' },
                                index,
                                newEntry: true
                            }
                        },
                        SettingsStore
                    } as any)}
                />
            );

            mounted.mockRestore();

            await act(async () =>
                view.current.saveWalletConfiguration(undefined, true)
            );

            expect(SettingsStore.setConnectingStatus).toHaveBeenCalledTimes(1);
            expect(SettingsStore.setConnectingStatus).toHaveBeenCalledWith(
                true
            );
            expect(navigation.reset).toHaveBeenCalledTimes(1);
            expect(navigation.reset).toHaveBeenCalledWith({
                index: 0,
                routes: [{ name: 'Wallet' }]
            });
            expect(navigation.goBack).not.toHaveBeenCalled();
            expect(navigation.navigate).not.toHaveBeenCalled();
            expect(BackendUtils.disconnect).not.toHaveBeenCalled();
            expect(clearNodeKeychainData).not.toHaveBeenCalled();
        });

        describe('when clearing the credentials fails', () => {
            let consoleError: jest.SpyInstance;

            beforeEach(() => {
                (clearNodeKeychainData as jest.Mock).mockRejectedValue(
                    new Error('keychain unavailable')
                );
                consoleError = jest
                    .spyOn(console, 'error')
                    .mockImplementation(() => undefined);
            });

            afterEach(() => {
                consoleError.mockRestore();
                (clearNodeKeychainData as jest.Mock).mockResolvedValue(
                    undefined
                );
            });

            it('still reconnects the active wallet', async () => {
                const { navigation, SettingsStore } = await saveWithPhrase(
                    [LNC_NODE],
                    0,
                    NEW_PHRASE
                );

                expect(clearNodeKeychainData).toHaveBeenCalledTimes(1);
                expect(SettingsStore.setConnectingStatus).toHaveBeenCalledWith(
                    true
                );
                expect(navigation.reset).toHaveBeenCalledWith({
                    index: 0,
                    routes: [{ name: 'Wallet' }]
                });
            });

            it('still leaves the screen of an inactive wallet', async () => {
                const { navigation } = await saveWithPhrase(
                    [{}, LNC_NODE],
                    1,
                    NEW_PHRASE
                );

                expect(clearNodeKeychainData).toHaveBeenCalledTimes(1);
                expect(navigation.goBack).toHaveBeenCalledTimes(1);
            });
        });
    });

    describe('deleting a wallet', () => {
        const NWC_A = {
            implementation: 'nostr-wallet-connect',
            nostrWalletConnectUrl: 'nostr+walletconnect://a'
        };
        const NWC_B = {
            implementation: 'nostr-wallet-connect',
            nostrWalletConnectUrl: 'nostr+walletconnect://b'
        };

        // Deletes the first of two NWC wallets through the Delete button
        const deleteFirstWallet = async (active: boolean) => {
            const nodes = [NWC_A, NWC_B];
            const SettingsStore = {
                settings: {
                    privacy: { clipboard: false },
                    nodes,
                    selectedNode: active ? 0 : 1
                },
                updateSettings: jest.fn((update: any) =>
                    Promise.resolve(update({ nodes }))
                ),
                setConnectingStatus: jest.fn(),
                invalidateConnection: jest.fn()
            };
            await render(
                <WalletConfiguration
                    {...({
                        navigation: {
                            goBack: jest.fn(),
                            navigate: jest.fn(),
                            popTo: jest.fn(),
                            reset: jest.fn()
                        },
                        route: {
                            params: {
                                node: NWC_A,
                                index: 0,
                                active
                            }
                        },
                        SettingsStore,
                        NostrWalletConnectStore: {
                            deleteCurrentWalletConnections: jest.fn(() =>
                                Promise.resolve()
                            ),
                            deleteWalletConfigConnections: jest.fn(() =>
                                Promise.resolve()
                            ),
                            deleteAllConnectionData: jest.fn(() =>
                                Promise.resolve()
                            )
                        }
                    } as any)}
                />
            );

            await pressButton(
                'views.Settings.WalletConfiguration.deleteWallet'
            );
            const [, , proceed] = (confirmAction as jest.Mock).mock.calls[0];
            await act(async () => proceed.onPress());
            return SettingsStore;
        };

        beforeEach(() => {
            (confirmAction as jest.Mock).mockClear();
        });

        // The next wallet takes the deleted one's index without a
        // reconnect, and two NWC wallets look the same to the guard
        it('ends the connection of the active wallet it deletes', async () => {
            const SettingsStore = await deleteFirstWallet(true);

            expect(SettingsStore.invalidateConnection).toHaveBeenCalledTimes(1);
            expect(SettingsStore.updateSettings).toHaveBeenCalled();
        });

        it('keeps the connection when the wallet it deletes is not active', async () => {
            const SettingsStore = await deleteFirstWallet(false);

            expect(SettingsStore.invalidateConnection).not.toHaveBeenCalled();
            expect(SettingsStore.updateSettings).toHaveBeenCalled();
        });
    });

    describe('Tor route param', () => {
        // handleAnything opens a scanned BTCPay config with the Tor hint as
        // a route param; the node itself carries no enableTor
        const BTCPAY_NODE = {
            implementation: 'lnd',
            host: 'http://abcdefghijklmnop.onion/lnd-rest/btc/',
            macaroonHex: 'deadbeef',
            certVerification: true
        };

        it('saves a scanned onion config with Tor on', async () => {
            const { updateSettings } = await renderView(BTCPAY_NODE, {
                params: { enableTor: true }
            });
            await save();

            expect(savedNode(updateSettings).enableTor).toBe(true);
        });

        it('keeps Tor off without the param', async () => {
            const { updateSettings } = await renderView(LND_NODE);
            await editNickname();
            await save();

            expect(savedNode(updateSettings).enableTor).toBeFalsy();
        });

        it('leaves the screen after the save', async () => {
            const { navigation } = await renderView(LND_NODE);
            await editNickname();
            await save();

            expect(navigation.goBack).toHaveBeenCalledTimes(1);
        });
    });

    describe('lndconnect clipboard import', () => {
        it('switches to LND and clears the credentials of a previous config', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                LNDCONNECT_IMPORT
            );
            const { updateSettings } = await renderView(
                {
                    implementation: 'cln-rest',
                    host: 'https://my-cln.example.com',
                    port: '3010',
                    rune: 'rune',
                    lndhubUrl: 'https://lndhub.example.com',
                    username: 'alice',
                    password: 'secret',
                    pairingPhrase: 'pairing phrase',
                    customMailboxServer: 'mailbox.example.com:443',
                    nostrWalletConnectUrl: 'nostr+walletconnect://abc',
                    certVerification: true
                },
                { clipboard: true }
            );

            await pressButton('views.Settings.AddEditNode.import');
            expect(interfaceDropdown().props.selectedValue).toBe('lnd');

            await save();

            expect(savedNode(updateSettings)).toMatchObject({
                implementation: 'lnd',
                host: 'https://new-node.example.com',
                port: '8080',
                macaroonHex: '0201036c6e64',
                certVerification: true,
                rune: '',
                lndhubUrl: '',
                username: '',
                password: '',
                pairingPhrase: '',
                customMailboxServer: '',
                nostrWalletConnectUrl: ''
            });
        });

        it('asks about the certificate after an import over an lndhub config', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                LNDCONNECT_IMPORT
            );
            // lndhub forces certVerification on
            const { updateSettings } = await renderView(
                {
                    implementation: 'lndhub',
                    lndhubUrl: 'https://lndhub.example.com',
                    username: 'alice',
                    password: 'secret',
                    existingAccount: true,
                    certVerification: true
                },
                { clipboard: true }
            );

            await pressButton('views.Settings.AddEditNode.import');
            await save();

            expect(
                screen.getByText(
                    'views.Settings.AddEditNode.certificateWarning1'
                )
            ).toBeOnTheScreen();
            expect(updateSettings).not.toHaveBeenCalled();
        });

        // Only lndhub forces certVerification. Elsewhere it is the user's
        // choice, and the interface dropdown is the only place that resets it.
        it.each([
            ['lndconnect', LNDCONNECT_IMPORT, 'lnd'],
            ['clnrest', CLNREST_IMPORT, 'cln-rest']
        ])(
            'keeps certificate verification on after a %s import',
            async (_, importString, implementation) => {
                (Clipboard.getString as jest.Mock).mockResolvedValue(
                    importString
                );
                const { updateSettings } = await renderView(
                    {
                        implementation: 'cln-rest',
                        host: 'https://my-cln.example.com',
                        port: '3010',
                        rune: 'rune',
                        certVerification: true
                    },
                    { clipboard: true }
                );

                await pressButton('views.Settings.AddEditNode.import');
                await save();

                expect(
                    screen.queryByText(
                        'views.Settings.AddEditNode.certificateWarning1'
                    )
                ).not.toBeOnTheScreen();
                expect(savedNode(updateSettings)).toMatchObject({
                    implementation,
                    certVerification: true
                });
            }
        );

        it('can be saved on a saved wallet', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                LNDCONNECT_IMPORT
            );
            const { updateSettings } = await renderView(LND_NODE, {
                clipboard: true
            });
            expect(
                screen.queryByRole('button', {
                    name: 'views.Settings.WalletConfiguration.saveWallet'
                })
            ).not.toBeOnTheScreen();

            await pressButton('views.Settings.AddEditNode.import');
            await save();

            expect(savedNode(updateSettings)).toMatchObject({
                implementation: 'lnd',
                host: 'https://new-node.example.com',
                port: '8080',
                macaroonHex: '0201036c6e64'
            });
        });

        it('clears an input error of a previous config', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                LNDCONNECT_IMPORT
            );
            const { updateSettings } = await renderView(
                {
                    implementation: 'cln-rest',
                    host: 'https://my-cln.example.com',
                    port: '3010',
                    rune: ''
                },
                { clipboard: true }
            );
            // A pasted rune with invalid characters sets runeError
            await fireEvent.changeText(
                screen.getByPlaceholderText('Lt1c...'),
                'not a rune!'
            );

            await pressButton('views.Settings.AddEditNode.import');
            await saveWithoutCertVerification();

            expect(savedNode(updateSettings)).toMatchObject({
                implementation: 'lnd',
                rune: ''
            });
        });

        it.each([
            [
                'an LDK Node',
                { implementation: 'ldk-node', ldkMnemonic: 'abandon' }
            ],
            [
                'an embedded LND',
                { implementation: 'embedded-lnd', adminMacaroon: 'beef' }
            ]
        ])('is not offered on %s wallet that is set up', async (_, node) => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                LNDCONNECT_IMPORT
            );
            await renderView(node, { clipboard: true });

            expect(
                screen.queryByRole('button', {
                    name: 'views.Settings.AddEditNode.import'
                })
            ).not.toBeOnTheScreen();
        });
    });

    describe('clnrest clipboard import', () => {
        it('clears the macaroon and lndhub login of a previous config', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                CLNREST_IMPORT
            );
            const { updateSettings } = await renderView(
                {
                    ...LND_NODE,
                    lndhubUrl: 'https://lndhub.example.com',
                    username: 'alice',
                    password: 'secret'
                },
                { clipboard: true }
            );

            await pressButton('views.Settings.AddEditNode.import');
            expect(interfaceDropdown().props.selectedValue).toBe('cln-rest');

            await save();

            expect(savedNode(updateSettings)).toMatchObject({
                implementation: 'cln-rest',
                host: 'https://new-cln.example.com',
                port: '3010',
                rune: 'newrune',
                macaroonHex: '',
                lndhubUrl: '',
                username: '',
                password: ''
            });
        });
    });

    describe('port field', () => {
        const portField = () => screen.getByPlaceholderText('443/8080');
        const saveButton = () =>
            screen.getByRole('button', {
                name: 'views.Settings.WalletConfiguration.saveWallet'
            });

        it('marks an invalid port of a saved wallet', async () => {
            await renderView({ ...LND_NODE, port: '8080@evil.example' });

            expect(portField().props.textColor).toBe('#ff0000');
            await editNickname();
            expect(saveButton()).toBeDisabled();
        });

        it('keeps a saved port with a path', async () => {
            const { updateSettings } = await renderView({
                ...LND_NODE,
                port: '8443/lnd'
            });

            await editNickname();

            expect(portField().props.textColor).toBe('#000000');
            expect(saveButton()).toBeEnabled();

            await save();

            expect(savedNode(updateSettings)).toMatchObject({
                port: '8443/lnd'
            });
        });

        it.each([
            [
                'lndconnect',
                'lndconnect://new-node.example.com:8080@evil.example?macaroon=AgEDbG5k'
            ],
            [
                'clnrest',
                'clnrest+https://new-cln.example.com:3010@evil.example?rune=newrune'
            ]
        ])(
            'marks an invalid port from a %s import',
            async (_label, importString) => {
                (Clipboard.getString as jest.Mock).mockResolvedValue(
                    importString
                );
                await renderView(LND_NODE, { clipboard: true });

                await pressButton('views.Settings.AddEditNode.import');

                expect(portField().props.textColor).toBe('#ff0000');
                expect(saveButton()).toBeDisabled();
            }
        );

        it('clears the mark when a valid config is imported', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                LNDCONNECT_IMPORT
            );
            await renderView(
                { ...LND_NODE, port: '8080@evil.example' },
                { clipboard: true }
            );

            await pressButton('views.Settings.AddEditNode.import');

            expect(portField()).toHaveDisplayValue('8080');
            expect(portField().props.textColor).toBe('#000000');
            expect(saveButton()).toBeEnabled();
        });
    });

    describe('lndhub clipboard import without a host', () => {
        it('imports the credentials and leaves the URL empty', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(
                'lndhub://alice:secret'
            );
            await renderView(LND_NODE, { clipboard: true });

            await pressButton('views.Settings.AddEditNode.import');

            expect(
                screen.container.queryAll((n) => n.type === 'ErrorMessage')
            ).toHaveLength(0);
            expect(interfaceDropdown().props.selectedValue).toBe('lndhub');
            expect(screen.getByPlaceholderText('https://')).toHaveDisplayValue(
                ''
            );
            expect(screen.getByDisplayValue('alice')).toBeOnTheScreen();
            expect(screen.getByDisplayValue('secret')).toBeOnTheScreen();
        });
    });

    describe('implementation dropdown', () => {
        it('clears the previous server address and credentials', async () => {
            // existingAccount shows the username and password fields
            // certVerification starts false so the switch to lndhub has
            // to set it
            const { updateSettings } = await renderView({
                ...LND_NODE,
                certVerification: false,
                lndhubUrl: 'https://old-lndhub.example.com',
                existingAccount: true
            });

            await fireEvent(interfaceDropdown(), 'valueChange', 'lndhub');

            expect(interfaceDropdown().props.selectedValue).toBe('lndhub');
            expect(screen.getByPlaceholderText('https://')).toHaveDisplayValue(
                ''
            );

            await fireEvent.changeText(
                screen.getByPlaceholderText('https://'),
                'https://lndhub.example.com'
            );
            const [username, password] = screen.getAllByPlaceholderText('...');
            await fireEvent.changeText(username, 'alice');
            await fireEvent.changeText(password, 'secret');
            await save();

            expect(savedNode(updateSettings)).toMatchObject({
                implementation: 'lndhub',
                certVerification: true,
                lndhubUrl: 'https://lndhub.example.com',
                host: '',
                port: '',
                macaroonHex: '',
                rune: ''
            });
        });
    });

    describe('wallet deletion', () => {
        const OTHER_NODE = { ...LND_NODE, host: 'https://other.example.com' };
        let alertSpy: jest.SpyInstance;

        beforeEach(() => {
            alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        });

        afterEach(() => {
            alertSpy.mockRestore();
        });

        // Opens the saved wallet at index 0 and confirms "Delete Wallet"
        const deleteWallet = async (
            nodes: any[],
            active: boolean,
            nwcOverrides: Record<string, jest.Mock> = {},
            refuseWrite = false
        ) => {
            const calls: string[] = [];
            const settings = { nodes, selectedNode: 0, privacy: {} };
            const SettingsStore = {
                settings,
                updateSettings: jest.fn(async (update: any, options?: any) => {
                    calls.push('updateSettings');
                    const resolved =
                        typeof update === 'function'
                            ? update(settings)
                            : update;
                    // A refused write resolves with the unchanged
                    // settings, as SettingsStore.applySettingsUpdate does
                    if (refuseWrite) return settings;
                    // SettingsStore.setSettings refuses an empty wallet
                    // list over a populated one without the opt-in
                    if (
                        resolved.nodes?.length === 0 &&
                        settings.nodes.length > 0 &&
                        !options?.allowEmptyNodes
                    ) {
                        return settings;
                    }
                    return { ...settings, ...resolved };
                }),
                setConnectingStatus: jest.fn(),
                invalidateConnection: jest.fn()
            };
            const NostrWalletConnectStore = {
                deleteCurrentWalletConnections: jest.fn(async () => {
                    calls.push('deleteCurrentWalletConnections');
                }),
                deleteWalletConfigConnections: jest.fn(async () => {
                    calls.push('deleteWalletConfigConnections');
                }),
                deleteAllConnectionData: jest.fn(async () => {
                    calls.push('deleteAllConnectionData');
                }),
                ...nwcOverrides
            };
            const navigation = {
                goBack: jest.fn(),
                navigate: jest.fn(),
                popTo: jest.fn(),
                reset: jest.fn()
            };
            await render(
                <WalletConfiguration
                    {...({
                        navigation,
                        route: {
                            params: {
                                node: nodes[0],
                                index: 0,
                                active
                            }
                        },
                        SettingsStore,
                        NostrWalletConnectStore
                    } as any)}
                />
            );
            await pressButton(
                'views.Settings.WalletConfiguration.deleteWallet'
            );
            const [, , confirm] = (confirmAction as jest.Mock).mock.calls[0];
            await act(async () => confirm.onPress());
            return { calls, navigation, NostrWalletConnectStore };
        };

        it("deletes the active wallet's NWC connections before removing its config", async () => {
            const { calls, navigation } = await deleteWallet(
                [LND_NODE, OTHER_NODE],
                true
            );

            expect(calls).toEqual([
                'deleteCurrentWalletConnections',
                'updateSettings'
            ]);
            expect(navigation.popTo).toHaveBeenCalledWith('Wallets');
        });

        it('removes all NWC connection data with the last wallet', async () => {
            const { calls, navigation } = await deleteWallet([LND_NODE], true);

            expect(calls).toEqual([
                'deleteCurrentWalletConnections',
                'updateSettings',
                'deleteAllConnectionData'
            ]);
            expect(navigation.reset).toHaveBeenCalled();
        });

        it("deletes an inactive wallet's NWC connections by its config, not the current wallet's", async () => {
            const { calls, NostrWalletConnectStore } = await deleteWallet(
                [LND_NODE, OTHER_NODE],
                false
            );

            expect(calls).toEqual([
                'deleteWalletConfigConnections',
                'updateSettings'
            ]);
            expect(
                NostrWalletConnectStore.deleteWalletConfigConnections
            ).toHaveBeenCalledWith(LND_NODE, [OTHER_NODE]);
        });

        it('moves NWC connections to the new config id when a saved wallet is edited', async () => {
            const nodes = [LND_NODE, OTHER_NODE];
            const settings = { nodes, selectedNode: 1, privacy: {} };
            const NostrWalletConnectStore = {
                rekeyWalletConfigConnections: jest.fn(() => Promise.resolve())
            };
            await render(
                <WalletConfiguration
                    {...({
                        navigation: {
                            goBack: jest.fn(),
                            navigate: jest.fn(),
                            popTo: jest.fn(),
                            reset: jest.fn()
                        },
                        route: {
                            params: {
                                node: LND_NODE,
                                index: 0,
                                active: false
                            }
                        },
                        SettingsStore: {
                            settings,
                            updateSettings: jest.fn(async (update: any) =>
                                typeof update === 'function'
                                    ? update(settings)
                                    : update
                            ),
                            setConnectingStatus: jest.fn()
                        },
                        NostrWalletConnectStore
                    } as any)}
                />
            );

            await fireEvent.changeText(
                screen.getByPlaceholderText('443/8080'),
                '9090'
            );
            await save();

            expect(
                NostrWalletConnectStore.rekeyWalletConfigConnections
            ).toHaveBeenCalledWith(
                LND_NODE,
                expect.objectContaining({ host: LND_NODE.host, port: '9090' }),
                [OTHER_NODE]
            );
        });

        it('keeps the data directory when the settings write is refused', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            (deleteNodeDataDirectoryWithRetry as jest.Mock).mockClear();
            const { navigation } = await deleteWallet(
                [LND_NODE, OTHER_NODE],
                true,
                {},
                true
            );

            expect(deleteNodeDataDirectoryWithRetry).not.toHaveBeenCalled();
            expect(navigation.popTo).not.toHaveBeenCalled();
            expect(navigation.reset).not.toHaveBeenCalled();
            expect(alertSpy).toHaveBeenCalledWith(
                'general.error',
                'views.Settings.WalletConfiguration.deleteWallet.failed'
            );
            consoleError.mockRestore();
        });

        it('keeps the data directory when the write deleting the last wallet is refused', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            (deleteNodeDataDirectoryWithRetry as jest.Mock).mockClear();
            const { calls, navigation } = await deleteWallet(
                [LND_NODE],
                true,
                {},
                true
            );

            expect(deleteNodeDataDirectoryWithRetry).not.toHaveBeenCalled();
            expect(calls).not.toContain('deleteAllConnectionData');
            expect(navigation.reset).not.toHaveBeenCalled();
            expect(alertSpy).toHaveBeenCalledTimes(1);
            consoleError.mockRestore();
        });

        it('deletes the data directory once the config is removed', async () => {
            (deleteNodeDataDirectoryWithRetry as jest.Mock).mockClear();
            await deleteWallet([LND_NODE, OTHER_NODE], true);

            expect(deleteNodeDataDirectoryWithRetry).toHaveBeenCalledTimes(1);
            expect(alertSpy).not.toHaveBeenCalled();
        });

        it('opts in to an empty wallet list when deleting the last wallet', async () => {
            (deleteNodeDataDirectoryWithRetry as jest.Mock).mockClear();
            const { calls, navigation } = await deleteWallet([LND_NODE], true);

            expect(deleteNodeDataDirectoryWithRetry).toHaveBeenCalledTimes(1);
            expect(calls).toContain('deleteAllConnectionData');
            expect(navigation.reset).toHaveBeenCalled();
        });

        it('does not offer a retry when cleanup fails after the config is removed', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            (clearCDKDatabase as jest.Mock).mockRejectedValueOnce(
                new Error('database locked')
            );
            await deleteWallet([LND_NODE], true);

            expect(consoleError).toHaveBeenCalledWith(
                'Error deleting wallet:',
                expect.any(Error)
            );
            expect(alertSpy).not.toHaveBeenCalled();
            consoleError.mockRestore();
        });

        it('still deletes an inactive wallet when its NWC connections cannot be deleted', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const { calls, navigation } = await deleteWallet(
                [LND_NODE, OTHER_NODE],
                false,
                {
                    deleteWalletConfigConnections: jest.fn(() =>
                        Promise.reject(new Error('storage failure'))
                    )
                }
            );

            expect(calls).toEqual(['updateSettings']);
            expect(navigation.popTo).toHaveBeenCalledWith('Wallets');
            consoleError.mockRestore();
        });

        it('still deletes the wallet when its NWC connections cannot be deleted', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const { calls, navigation } = await deleteWallet(
                [LND_NODE, OTHER_NODE],
                true,
                {
                    deleteCurrentWalletConnections: jest.fn(() =>
                        Promise.reject(new Error('storage failure'))
                    )
                }
            );

            expect(calls).toEqual(['updateSettings']);
            expect(navigation.popTo).toHaveBeenCalledWith('Wallets');
            consoleError.mockRestore();
        });

        it('still leaves the screen when NWC data cannot be removed with the last wallet', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const { calls, navigation } = await deleteWallet([LND_NODE], true, {
                deleteAllConnectionData: jest.fn(() =>
                    Promise.reject(new Error('storage failure'))
                )
            });

            expect(calls).toEqual([
                'deleteCurrentWalletConnections',
                'updateSettings'
            ]);
            expect(navigation.reset).toHaveBeenCalled();
            consoleError.mockRestore();
        });
    });

    describe('deleting an on-device wallet', () => {
        const LDK_NODE = {
            implementation: 'ldk-node',
            ldkNodeDir: 'ldk-1',
            nickname: 'LDK wallet'
        };
        const EMBEDDED_NODE = {
            implementation: 'embedded-lnd',
            lndDir: 'lnd-1',
            nickname: 'Embedded wallet'
        };

        let alertSpy: jest.SpyInstance;

        beforeEach(() => {
            alertSpy = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => void 0);
        });

        afterEach(() => {
            alertSpy.mockRestore();
        });

        // Opens the saved wallet at index 0 and confirms "Delete Wallet"
        const confirmDelete = async (
            node: any,
            {
                active = true,
                channels = [],
                pendingChannels = [],
                confirmedBlockchainBalance = 0,
                unconfirmedBlockchainBalance = 0,
                vssError = null,
                connecting = false,
                hasChannelData = true,
                hasPendingChannelData = true,
                hasBlockchainBalanceData = true
            }: {
                active?: boolean;
                channels?: any[];
                pendingChannels?: any[];
                confirmedBlockchainBalance?: number;
                unconfirmedBlockchainBalance?: number;
                vssError?: string | null;
                connecting?: boolean;
                hasChannelData?: boolean;
                hasPendingChannelData?: boolean;
                hasBlockchainBalanceData?: boolean;
            } = {}
        ) => {
            const nodes = [node, LND_NODE];
            const settings = { nodes, selectedNode: 0, privacy: {} };
            const SettingsStore = {
                settings,
                updateSettings: jest.fn(async (update: any) => ({
                    ...settings,
                    ...(typeof update === 'function'
                        ? update(settings)
                        : update)
                })),
                setConnectingStatus: jest.fn(),
                invalidateConnection: jest.fn(),
                connecting,
                ldkNodeStarted: active && node.implementation === 'ldk-node'
            };
            await render(
                <WalletConfiguration
                    {...({
                        navigation: {
                            goBack: jest.fn(),
                            navigate: jest.fn(),
                            popTo: jest.fn(),
                            reset: jest.fn()
                        },
                        route: {
                            params: { node, index: 0, active }
                        },
                        SettingsStore,
                        AlertStore: { vssError },
                        ChannelsStore: {
                            channels,
                            pendingChannels,
                            hasChannelData,
                            hasPendingChannelData
                        },
                        BalanceStore: {
                            confirmedBlockchainBalance,
                            unconfirmedBlockchainBalance,
                            hasBlockchainBalanceData
                        },
                        NostrWalletConnectStore: {
                            deleteCurrentWalletConnections: jest.fn(() =>
                                Promise.resolve()
                            ),
                            deleteAllConnectionData: jest.fn(() =>
                                Promise.resolve()
                            )
                        },
                        SyncStore: { reset: jest.fn() }
                    } as any)}
                />
            );
            await pressButton(
                'views.Settings.WalletConfiguration.deleteWallet'
            );
            const [, , confirm] = (confirmAction as jest.Mock).mock.calls[0];
            await act(async () => confirm.onPress());
            return SettingsStore;
        };

        const alertMessage = () => alertSpy.mock.calls[0][1];

        it('asks to make an inactive LDK Node wallet active instead of deleting it', async () => {
            const SettingsStore = await confirmDelete(LDK_NODE, {
                active: false
            });

            expect(alertSpy).toHaveBeenCalledTimes(1);
            expect(alertMessage()).toBe(
                'views.Settings.WalletConfiguration.deleteWallet.inactiveWarningLdk'
            );
            expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
        });

        it('warns before deleting an LDK Node wallet with open channels', async () => {
            const SettingsStore = await confirmDelete(LDK_NODE, {
                channels: [{ channelId: 'a' }]
            });

            expect(alertMessage()).toBe(
                'views.Settings.WalletConfiguration.deleteWallet.channelsWarningLdk'
            );
            expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
        });

        it('warns before deleting an LDK Node wallet with pending channels', async () => {
            const SettingsStore = await confirmDelete(LDK_NODE, {
                pendingChannels: [{ channelId: 'a' }]
            });

            expect(alertMessage()).toBe(
                'views.Settings.WalletConfiguration.deleteWallet.channelsWarningLdk'
            );
            expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
        });

        it('warns that channel state is local only when VSS is failing', async () => {
            const SettingsStore = await confirmDelete(LDK_NODE, {
                channels: [{ channelId: 'a' }],
                vssError: 'connection refused'
            });

            expect(alertMessage()).toBe(
                'views.Settings.WalletConfiguration.deleteWallet.channelsWarningLdkVssError'
            );
            expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
        });

        it('keeps the balance warning for an LDK Node wallet without channels when VSS is failing', async () => {
            await confirmDelete(LDK_NODE, {
                confirmedBlockchainBalance: 1000,
                vssError: 'connection refused'
            });

            expect(alertMessage()).toBe(
                'views.Settings.WalletConfiguration.deleteWallet.balanceWarning'
            );
        });

        it('offers the seed backup from the LDK Node channels warning', async () => {
            await confirmDelete(LDK_NODE, {
                channels: [{ channelId: 'a' }]
            });

            const buttons = alertSpy.mock.calls[0][2];
            const backup = buttons.find(
                (b: any) => b.text === 'views.Settings.Seed.title'
            );
            backup.onPress();
            expect(reAuthNavigation).toHaveBeenCalledWith(
                expect.anything(),
                'Seed',
                { skipWarning: true, implementation: 'ldk-node' }
            );
        });

        it('warns before deleting an LDK Node wallet with an on-chain balance', async () => {
            const SettingsStore = await confirmDelete(LDK_NODE, {
                unconfirmedBlockchainBalance: 1000
            });

            expect(alertMessage()).toBe(
                'views.Settings.WalletConfiguration.deleteWallet.balanceWarning'
            );
            expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
        });

        it('deletes the LDK Node wallet after the balance warning is accepted', async () => {
            const SettingsStore = await confirmDelete(LDK_NODE, {
                confirmedBlockchainBalance: 1000
            });

            const [proceed] = alertSpy.mock.calls[0][2];
            await act(async () => proceed.onPress());
            expect(SettingsStore.updateSettings).toHaveBeenCalled();
        });

        it('deletes an empty active LDK Node wallet without a warning', async () => {
            (stopLdkNode as jest.Mock).mockClear();
            const SettingsStore = await confirmDelete(LDK_NODE);

            expect(alertSpy).not.toHaveBeenCalled();
            expect(SettingsStore.updateSettings).toHaveBeenCalled();
            expect(stopLdkNode).toHaveBeenCalledTimes(1);
            expect(SettingsStore.ldkNodeStarted).toBe(false);
        });

        const NOT_LOADED =
            'views.Settings.WalletConfiguration.deleteWallet.notLoadedWarning';

        // what the stores hold after a connect that failed to start the node
        const NEVER_LOADED = {
            hasChannelData: false,
            hasPendingChannelData: false,
            hasBlockchainBalanceData: false
        };

        describe.each([
            ['LDK Node', LDK_NODE],
            ['embedded LND', EMBEDDED_NODE]
        ])('%s wallet whose data is not loaded', (_, node) => {
            it.each([
                ['its node did not start', NEVER_LOADED],
                ['it is still connecting', { connecting: true }],
                ['its channels did not load', { hasChannelData: false }],
                [
                    'its pending channels did not load',
                    { hasPendingChannelData: false }
                ],
                [
                    'its on-chain balance did not load',
                    { hasBlockchainBalanceData: false }
                ]
            ])(
                'warns instead of deleting it when %s',
                async (_reason, state) => {
                    const SettingsStore = await confirmDelete(node, state);

                    expect(alertSpy).toHaveBeenCalledTimes(1);
                    expect(alertMessage()).toBe(NOT_LOADED);
                    expect(SettingsStore.updateSettings).not.toHaveBeenCalled();
                }
            );

            it('deletes it once the warning is accepted', async () => {
                const SettingsStore = await confirmDelete(node, NEVER_LOADED);

                const [proceed] = alertSpy.mock.calls[0][2];
                await act(async () => proceed.onPress());
                expect(SettingsStore.updateSettings).toHaveBeenCalled();
            });

            it('offers the seed backup', async () => {
                (reAuthNavigation as jest.Mock).mockClear();
                await confirmDelete(node, NEVER_LOADED);

                const backup = alertSpy.mock.calls[0][2].find(
                    (b: any) => b.text === 'views.Settings.Seed.title'
                );
                backup.onPress();
                expect(reAuthNavigation).toHaveBeenCalledWith(
                    expect.anything(),
                    'Seed',
                    {
                        skipWarning: true,
                        ...(node === LDK_NODE && { implementation: 'ldk-node' })
                    }
                );
            });

            it('keeps the channels warning when a channel is known', async () => {
                await confirmDelete(node, {
                    ...NEVER_LOADED,
                    pendingChannels: [{ channelId: 'a' }]
                });

                expect(alertMessage()).toContain('channelsWarning');
            });
        });

        it('does not warn about unloaded data for a remote wallet', async () => {
            const SettingsStore = await confirmDelete(LND_NODE, NEVER_LOADED);

            expect(alertSpy).not.toHaveBeenCalled();
            expect(SettingsStore.updateSettings).toHaveBeenCalled();
        });

        it('deletes an empty active embedded LND wallet without a warning', async () => {
            const SettingsStore = await confirmDelete(EMBEDDED_NODE);

            expect(alertSpy).not.toHaveBeenCalled();
            expect(SettingsStore.updateSettings).toHaveBeenCalled();
        });

        it('keeps the embedded LND inactive and channels messages', async () => {
            await confirmDelete(EMBEDDED_NODE, { active: false });
            expect(alertMessage()).toBe(
                'views.Settings.WalletConfiguration.deleteWallet.inactiveWarning'
            );

            alertSpy.mockClear();
            (confirmAction as jest.Mock).mockClear();
            await confirmDelete(EMBEDDED_NODE, {
                channels: [{ channelId: 'a' }]
            });
            expect(alertMessage()).toBe(
                'views.Settings.WalletConfiguration.deleteWallet.channelsWarning'
            );
        });
    });

    describe('cleartext HTTP gate', () => {
        // LndHub requests go to lndhubUrl only, so a stale host on an
        // lndhub config decides nothing
        const LNDHUB_NODE = {
            implementation: 'lndhub',
            username: 'alice',
            password: 'secret',
            existingAccount: true,
            certVerification: true
        };

        it('warns on lndhub with an http:// lndhubUrl behind a stale https:// host', async () => {
            const { updateSettings } = await renderView({
                ...LNDHUB_NODE,
                host: 'https://node.example.com',
                lndhubUrl: 'http://lndhub.example.com'
            });
            await editNickname();
            await save();

            expect(confirmAction).toHaveBeenCalledTimes(1);
            expect(updateSettings).not.toHaveBeenCalled();
        });

        it('saves after the warning is accepted', async () => {
            const { updateSettings } = await renderView({
                ...LNDHUB_NODE,
                lndhubUrl: 'http://lndhub.example.com'
            });
            await editNickname();
            await save();

            const [, , proceed] = (confirmAction as jest.Mock).mock.calls[0];
            await act(async () => proceed.onPress());
            expect(savedNode(updateSettings).lndhubUrl).toBe(
                'http://lndhub.example.com'
            );
        });

        it('ignores a stale http:// host on an lndhub config', async () => {
            const { updateSettings } = await renderView({
                ...LNDHUB_NODE,
                host: 'http://192.168.1.50',
                lndhubUrl: 'https://lndhub.example.com'
            });
            await editNickname();
            await save();

            expect(confirmAction).not.toHaveBeenCalled();
            expect(updateSettings).toHaveBeenCalled();
        });

        it('warns on lndhub with an http:// lndhubUrl and no host', async () => {
            const { updateSettings } = await renderView({
                ...LNDHUB_NODE,
                host: '',
                lndhubUrl: 'http://lndhub.example.com'
            });
            await editNickname();
            await save();

            expect(confirmAction).toHaveBeenCalledTimes(1);
            expect(updateSettings).not.toHaveBeenCalled();
        });

        it('does not warn on lndhub with an https:// lndhubUrl', async () => {
            const { updateSettings } = await renderView({
                ...LNDHUB_NODE,
                host: '',
                lndhubUrl: 'https://lndhub.example.com'
            });
            await editNickname();
            await save();

            expect(confirmAction).not.toHaveBeenCalled();
            expect(updateSettings).toHaveBeenCalled();
        });

        it('does not warn on lndhub over an http:// onion host', async () => {
            const { updateSettings } = await renderView({
                ...LNDHUB_NODE,
                host: '',
                lndhubUrl: 'http://abcdefghijklmnop.onion'
            });
            await editNickname();
            await save();

            expect(confirmAction).not.toHaveBeenCalled();
            expect(updateSettings).toHaveBeenCalled();
        });

        it('ignores a stale http:// lndhubUrl on an lnd config', async () => {
            const { updateSettings } = await renderView({
                ...LND_NODE,
                lndhubUrl: 'http://lndhub.example.com'
            });
            await editNickname();
            await save();

            expect(confirmAction).not.toHaveBeenCalled();
            expect(updateSettings).toHaveBeenCalled();
        });

        it('warns on lnd with an http:// host', async () => {
            const { updateSettings } = await renderView({
                ...LND_NODE,
                host: 'http://192.168.1.50'
            });
            await editNickname();
            await save();

            expect(confirmAction).toHaveBeenCalledTimes(1);
            expect(updateSettings).not.toHaveBeenCalled();
        });
    });

    describe('restoring an embedded LND wallet', () => {
        // Wallet A was restored earlier and its recovery has not run yet
        const restore = async (recoveryCipherSeed?: string) => {
            const updateSettings = jest.fn(() => Promise.resolve());
            const view: any = new WalletConfiguration({
                navigation: { reset: jest.fn(), navigate: jest.fn() },
                route: { params: { newEntry: true } },
                SettingsStore: {
                    settings: { privacy: {}, selectedNode: 0 },
                    updateSettings,
                    setConnectingStatus: jest.fn()
                }
            } as any);
            view.setState = (update: any) => Object.assign(view.state, update);
            Object.assign(view.state, {
                implementation: 'embedded-lnd',
                lndDir: 'walletB'
            });

            view.saveWalletConfiguration(recoveryCipherSeed, true);
            await new Promise(setImmediate);

            const current = {
                nodes: [{}],
                recovery: true,
                recoveryWalletDirs: ['walletA']
            };
            return (updateSettings.mock.calls as any[]).map(([update]) =>
                typeof update === 'function' ? update(current) : update
            );
        };

        it('keeps wallet A pending when wallet B is restored from an aezeed', async () => {
            const updates = await restore('aezeed words');

            // One write: a kill after the node is saved cannot leave
            // wallet B without its recovery
            expect(updates).toHaveLength(1);
            expect(updates[0]).toMatchObject({
                selectedNode: 1,
                recovery: true,
                recoveryWalletDirs: ['walletA', 'walletB']
            });
            expect(updates[0].nodes[1]).toMatchObject({ lndDir: 'walletB' });
        });

        it('leaves the recovery settings alone without a cipher seed', async () => {
            const updates = await restore();

            expect(updates.length).toBeGreaterThan(0);
            for (const update of updates) {
                expect(update).not.toHaveProperty('recovery');
                expect(update).not.toHaveProperty('recoveryWalletDirs');
            }
        });
    });

    describe('new LDK Node wallet', () => {
        it('builds the node with the default scorer URL', async () => {
            const view: any = new WalletConfiguration({
                navigation: {},
                route: { params: { newEntry: true } },
                SettingsStore: { settings: { privacy: {} } }
            } as any);
            view.setState = (update: any) => Object.assign(view.state, update);
            view.saveLdkNodeWalletConfiguration = jest.fn();

            await view.createLdkNodeNewWallet('mainnet');

            expect(createLdkNodeWallet).toHaveBeenCalledWith(
                expect.objectContaining({
                    scorerUrl: 'https://scorer.default'
                })
            );
            expect(view.props.SettingsStore.ldkNodeStarted).toBe(true);
        });

        it("trusts the 0-conf peers of the wallet's network", async () => {
            const lspConfig = { lsps1Pubkey: '', lsps1Host: '' };
            const settings = { privacy: {} };
            const SettingsStoreModule = jest.requireMock(
                '../../stores/SettingsStore'
            );
            SettingsStoreModule.getLspConfigForNetwork.mockReturnValueOnce(
                lspConfig
            );
            SettingsStoreModule.getTrustedZeroConfPeers.mockReturnValueOnce([
                'peer-for-this-network'
            ]);
            const view: any = new WalletConfiguration({
                navigation: {},
                route: { params: { newEntry: true } },
                SettingsStore: { settings }
            } as any);
            view.setState = (update: any) => Object.assign(view.state, update);
            view.saveLdkNodeWalletConfiguration = jest.fn();

            await view.createLdkNodeNewWallet('regtest');

            expect(
                SettingsStoreModule.getLspConfigForNetwork
            ).toHaveBeenLastCalledWith(settings, 'regtest');
            expect(
                SettingsStoreModule.getTrustedZeroConfPeers
            ).toHaveBeenLastCalledWith(lspConfig);
            expect(createLdkNodeWallet).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    lsps1Config: undefined,
                    trustedPeers0conf: ['peer-for-this-network']
                })
            );
        });
    });

    // The index passed to this screen comes from the wallet list, which can
    // be older than the stored list
    describe('stored list changed since the screen was opened', () => {
        const { Alert } = require('react-native');
        const {
            clearCDKDatabaseForNode,
            deleteNodeDataDirectoryWithRetry
        } = require('../../utils/DataClearUtils');

        const SPENDING = {
            implementation: 'ldk-node',
            nickname: 'Spending',
            ldkNodeDir: 'dir-spending',
            ldkMnemonic: 'spending words'
        };
        const SAVINGS = {
            implementation: 'ldk-node',
            nickname: 'Savings',
            ldkNodeDir: 'dir-savings',
            ldkMnemonic: 'savings words'
        };

        let alert: jest.SpyInstance;

        beforeEach(() => {
            alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
            (clearNodeKeychainData as jest.Mock).mockClear();
            (clearCDKDatabaseForNode as jest.Mock).mockClear();
            (deleteNodeDataDirectoryWithRetry as jest.Mock).mockClear();
            (stopLdkNode as jest.Mock).mockClear();
        });

        afterEach(() => {
            alert.mockRestore();
        });

        // `stored` is what the settings hold; `params` what the list passed
        const open = async (stored: any[], params: any, selectedNode = 0) => {
            const SettingsStore: any = {
                settings: {
                    privacy: { clipboard: false },
                    nodes: stored,
                    selectedNode
                },
                updateSettings: jest.fn((update: any) => {
                    const patch =
                        typeof update === 'function'
                            ? update(SettingsStore.settings)
                            : update;
                    SettingsStore.settings = {
                        ...SettingsStore.settings,
                        ...patch
                    };
                    return Promise.resolve(SettingsStore.settings);
                }),
                setConnectingStatus: jest.fn(),
                setInitialStart: jest.fn(),
                invalidateConnection: jest.fn()
            };
            const navigation = {
                goBack: jest.fn(),
                navigate: jest.fn(),
                popTo: jest.fn(),
                reset: jest.fn()
            };
            const props: any = {
                navigation,
                route: { params },
                SettingsStore,
                // loaded, with no channels or on-chain funds, so deleting the
                // active wallet asks no further questions
                AlertStore: {},
                ChannelsStore: {
                    channels: [],
                    pendingChannels: [],
                    hasChannelData: true,
                    hasPendingChannelData: true
                },
                BalanceStore: {
                    confirmedBlockchainBalance: 0,
                    unconfirmedBlockchainBalance: 0,
                    hasBlockchainBalanceData: true
                },
                SyncStore: { reset: jest.fn() },
                NostrWalletConnectStore: {
                    deleteCurrentWalletConnections: jest.fn(() =>
                        Promise.resolve()
                    ),
                    deleteWalletConfigConnections: jest.fn(() =>
                        Promise.resolve()
                    ),
                    deleteAllConnectionData: jest.fn(() => Promise.resolve())
                }
            };
            const view = await render(<WalletConfiguration {...props} />);
            return { SettingsStore, navigation, props, view };
        };

        const confirmDelete = async () => {
            await pressButton(
                'views.Settings.WalletConfiguration.deleteWallet'
            );
            const [, , proceed] = (confirmAction as jest.Mock).mock.calls[0];
            await act(async () => proceed.onPress());
        };

        it('does not delete the wallet that moved into the index of a deleted one', async () => {
            // Spending was deleted after the list was loaded
            const { SettingsStore } = await open([SAVINGS], {
                node: SPENDING,
                index: 0,
                active: true
            });

            await confirmDelete();

            expect(SettingsStore.settings.nodes).toEqual([SAVINGS]);
            expect(clearNodeKeychainData).not.toHaveBeenCalled();
            expect(clearCDKDatabaseForNode).not.toHaveBeenCalled();
            expect(deleteNodeDataDirectoryWithRetry).not.toHaveBeenCalled();
            expect(SettingsStore.invalidateConnection).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledWith(
                'general.error',
                'views.Settings.WalletConfiguration.walletChanged'
            );
        });

        it('does not delete another embedded LND wallet sharing the default nickname', async () => {
            const FIRST = {
                implementation: 'embedded-lnd',
                nickname: 'general.defaultNodeNickname',
                lndDir: 'lnd-first',
                seedPhrase: ['first']
            };
            const SECOND = {
                implementation: 'embedded-lnd',
                nickname: 'general.defaultNodeNickname',
                lndDir: 'lnd-second',
                seedPhrase: ['second']
            };
            // FIRST was deleted and SECOND moved into index 0
            const { SettingsStore } = await open([SECOND], {
                node: FIRST,
                index: 0,
                active: true
            });

            await confirmDelete();

            expect(SettingsStore.settings.nodes).toEqual([SECOND]);
            expect(clearNodeKeychainData).not.toHaveBeenCalled();
            expect(clearCDKDatabaseForNode).not.toHaveBeenCalled();
            expect(deleteNodeDataDirectoryWithRetry).not.toHaveBeenCalled();
            expect(SettingsStore.invalidateConnection).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledWith(
                'general.error',
                'views.Settings.WalletConfiguration.walletChanged'
            );
        });

        it('does not delete a duplicate sharing the same connection details', async () => {
            const ORIGINAL = { ...LND_NODE, nickname: 'Home' };
            const DUPLICATE = { ...LND_NODE, nickname: 'Home copy' };
            // ORIGINAL was deleted and DUPLICATE moved into index 0
            const { SettingsStore } = await open([DUPLICATE], {
                node: ORIGINAL,
                index: 0,
                active: false
            });

            await confirmDelete();

            expect(SettingsStore.settings.nodes).toEqual([DUPLICATE]);
            expect(clearNodeKeychainData).not.toHaveBeenCalled();
            expect(deleteNodeDataDirectoryWithRetry).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledWith(
                'general.error',
                'views.Settings.WalletConfiguration.walletChanged'
            );
        });

        it('does not delete when another wallet became active at the same index', async () => {
            // Spending is still at index 0, but stored selection moved to Savings
            const { SettingsStore, props } = await open(
                [SPENDING, SAVINGS],
                {
                    node: SPENDING,
                    index: 0,
                    active: true
                },
                1
            );

            await confirmDelete();

            expect(SettingsStore.settings.nodes).toEqual([SPENDING, SAVINGS]);
            expect(SettingsStore.invalidateConnection).not.toHaveBeenCalled();
            expect(
                props.NostrWalletConnectStore.deleteCurrentWalletConnections
            ).not.toHaveBeenCalled();
            expect(
                props.NostrWalletConnectStore.deleteWalletConfigConnections
            ).not.toHaveBeenCalled();
            expect(stopLdkNode).not.toHaveBeenCalled();
            expect(clearNodeKeychainData).not.toHaveBeenCalled();
            expect(clearCDKDatabaseForNode).not.toHaveBeenCalled();
            expect(deleteNodeDataDirectoryWithRetry).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledWith(
                'general.error',
                'views.Settings.WalletConfiguration.walletChanged'
            );
        });

        it('still deletes a remote wallet opened inactive at selectedNode (fromStartup)', async () => {
            const HOME = { ...LND_NODE, nickname: 'Home' };
            const WORK = { ...LND_NODE, nickname: 'Work', host: 'work.local' };
            const { SettingsStore, props } = await open(
                [HOME, WORK],
                {
                    node: HOME,
                    index: 0,
                    active: false
                },
                0
            );

            await confirmDelete();

            expect(SettingsStore.settings.nodes).toEqual([WORK]);
            expect(SettingsStore.invalidateConnection).not.toHaveBeenCalled();
            expect(
                props.NostrWalletConnectStore.deleteCurrentWalletConnections
            ).not.toHaveBeenCalled();
            expect(
                props.NostrWalletConnectStore.deleteWalletConfigConnections
            ).toHaveBeenCalledWith(HOME, [WORK]);
            expect(alert).not.toHaveBeenCalled();
        });

        it('deletes the wallet when it is still at its index', async () => {
            // an on-device wallet is only deleted while it is active
            const { SettingsStore } = await open([SPENDING, SAVINGS], {
                node: SPENDING,
                index: 0,
                active: true
            });

            await confirmDelete();

            expect(SettingsStore.settings.nodes).toEqual([SAVINGS]);
            expect(clearNodeKeychainData).toHaveBeenCalledWith(
                SPENDING,
                expect.anything()
            );
            expect(alert).not.toHaveBeenCalled();
        });

        it('does not overwrite the wallet that moved into the index of a deleted one', async () => {
            const { SettingsStore } = await open([SAVINGS], {
                node: SPENDING,
                index: 0
            });

            await editNickname();
            await save();

            expect(SettingsStore.settings.nodes).toEqual([SAVINGS]);
            expect(alert).toHaveBeenCalledWith(
                'general.error',
                'views.Settings.WalletConfiguration.walletChanged'
            );
        });

        it('saves a wallet where it is stored now', async () => {
            const HOME = { ...LND_NODE, nickname: 'Home' };
            const WORK = {
                ...LND_NODE,
                nickname: 'Work',
                host: 'https://work.example.com'
            };
            // Home moved from index 1 to 0 after the list was loaded
            const { SettingsStore } = await open([HOME, WORK], {
                node: HOME,
                index: 1
            });

            await editNickname();
            await save();

            expect(SettingsStore.settings.nodes).toHaveLength(2);
            expect(SettingsStore.settings.nodes[0]).not.toBe(HOME);
            expect(SettingsStore.settings.nodes[0]).toMatchObject({
                ...HOME,
                nickname: 'Edited'
            });
            expect(SettingsStore.settings.nodes[1]).toBe(WORK);
            expect(alert).not.toHaveBeenCalled();
        });

        it('treats a connection string opened over a stored wallet as a new entry', async () => {
            const { SettingsStore, navigation, props, view } = await open(
                [SPENDING, SAVINGS],
                { node: SPENDING, index: 0, active: true }
            );
            expect(
                screen.container.queryAll((n) => n.type === 'Pill')
            ).toHaveLength(1);
            const linked = {
                implementation: 'lnd',
                host: 'https://linked.example.com',
                port: '8080',
                macaroonHex: 'abcd',
                certVerification: true
            };

            await act(async () =>
                view.rerender(
                    <WalletConfiguration
                        {...props}
                        route={{
                            params: {
                                node: linked,
                                newEntry: true,
                                isValid: true
                            }
                        }}
                    />
                )
            );

            expect(
                screen.container.queryAll((n) => n.type === 'Pill')
            ).toHaveLength(0);
            expect(
                screen.queryByRole('button', {
                    name: 'views.Settings.WalletConfiguration.deleteWallet'
                })
            ).toBeNull();

            await save();

            expect(SettingsStore.settings.nodes).toHaveLength(3);
            expect(SettingsStore.settings.nodes[0]).toBe(SPENDING);
            expect(SettingsStore.settings.nodes[1]).toBe(SAVINGS);
            expect(SettingsStore.settings.nodes[2]).toMatchObject({
                host: 'https://linked.example.com'
            });
            expect(navigation.popTo).toHaveBeenCalledWith('Wallets');
            expect(navigation.navigate).not.toHaveBeenCalled();
            expect(navigation.reset).not.toHaveBeenCalled();
            expect(SettingsStore.setConnectingStatus).not.toHaveBeenCalled();
        });

        // Add and Duplicate open a new entry at the end of the list
        it('appends a new entry once when Save is pressed twice in the same tick', async () => {
            const copy = { ...LND_NODE, nickname: 'Copy' };
            const { SettingsStore } = await open([LND_NODE], {
                node: copy,
                newEntry: true,
                index: 1,
                active: false
            });
            // Inside one act the first press has not re-rendered Save as
            // disabled when the second one lands
            await act(async () => {
                save();
                save();
            });

            expect(SettingsStore.updateSettings).toHaveBeenCalledTimes(1);
            expect(SettingsStore.settings.nodes).toHaveLength(2);
            expect(SettingsStore.settings.nodes[1]).toMatchObject(copy);
        });

        it('saves again after a save found the wallet gone', async () => {
            const { SettingsStore } = await open([SAVINGS], {
                node: SPENDING,
                index: 0
            });

            await editNickname();
            await save();
            expect(alert).toHaveBeenCalledTimes(1);

            // The second press reaches the store instead of being dropped
            await save();
            expect(SettingsStore.updateSettings).toHaveBeenCalledTimes(2);
            expect(SettingsStore.settings.nodes).toEqual([SAVINGS]);
            expect(alert).toHaveBeenCalledTimes(2);
        });

        describe('set wallet as active', () => {
            const HOME = { ...LND_NODE, nickname: 'Home' };
            const WORK = {
                ...LND_NODE,
                nickname: 'Work',
                host: 'https://work.example.com'
            };
            const OLD = {
                ...LND_NODE,
                nickname: 'Old',
                host: 'https://old.example.com'
            };

            const setActive = () =>
                pressButton(
                    'views.Settings.WalletConfiguration.setWalletActive'
                );

            it('selects the wallet where it is stored now', async () => {
                // The list showed Old, Home, Work with Work active. Old was
                // deleted after it was loaded, so Home moved from 1 to 0.
                const { SettingsStore, navigation } = await open(
                    [HOME, WORK],
                    { node: HOME, index: 1, active: false },
                    1
                );

                await setActive();

                expect(SettingsStore.settings.selectedNode).toBe(0);
                expect(SettingsStore.settings.nodes).toEqual([HOME, WORK]);
                expect(SettingsStore.setConnectingStatus).toHaveBeenCalledWith(
                    true
                );
                expect(navigation.popTo).toHaveBeenCalledWith('Wallet');
                expect(alert).not.toHaveBeenCalled();
            });

            it('selects nothing when the wallet was deleted', async () => {
                const { SettingsStore, navigation } = await open(
                    [HOME, WORK],
                    { node: OLD, index: 0, active: false },
                    1
                );

                await setActive();

                expect(SettingsStore.settings.selectedNode).toBe(1);
                expect(SettingsStore.settings.nodes).toEqual([HOME, WORK]);
                expect(alert).toHaveBeenCalledWith(
                    'general.error',
                    'views.Settings.WalletConfiguration.walletChanged'
                );
                expect(
                    SettingsStore.setConnectingStatus
                ).not.toHaveBeenCalled();
                expect(SettingsStore.setInitialStart).not.toHaveBeenCalled();
                expect(navigation.popTo).not.toHaveBeenCalled();
            });
        });
    });
});

describe('WalletConfiguration saved lndhub account QR', () => {
    // The account QR holds the login and the password
    it('marks the account address sensitive for the copy button', async () => {
        await renderView({
            implementation: 'lndhub',
            lndhubUrl: 'https://lndhub.example.com',
            existingAccount: true,
            username: 'alice',
            password: 'secret',
            certVerification: true
        });

        const qrCodes = screen.container.queryAll(
            (n: any) => n.type === 'CollapsedQR'
        );
        expect(qrCodes).toHaveLength(1);
        expect(qrCodes[0].props).toMatchObject({
            value: 'lndhub://alice:secret@https://lndhub.example.com',
            sensitive: true
        });
    });
});

describe('WalletConfiguration saved state', () => {
    const NICKNAME = 'Home';
    const LNDHUB_NODE = {
        implementation: 'lndhub',
        nickname: NICKNAME,
        lndhubUrl: 'https://lndhub.example.com',
        existingAccount: true,
        username: 'alice',
        password: 'secret',
        certVerification: true
    };
    const CLN_NODE = {
        implementation: 'cln-rest',
        nickname: NICKNAME,
        host: 'https://cln.example.com',
        port: '3010',
        rune: 'rune',
        certVerification: true
    };
    const LNC_NODE = {
        implementation: 'lightning-node-connect',
        nickname: NICKNAME,
        pairingPhrase:
            'cherry truth mask employ box silver mass bunker fiscal vote',
        mailboxServer: 'custom-defined',
        customMailboxServer: 'lnc.example.com:443'
    };
    const NWC_NODE = {
        implementation: 'nostr-wallet-connect',
        nickname: NICKNAME,
        nostrWalletConnectUrl: 'nostr+walletconnect://abc'
    };

    const button = (name: string) =>
        screen.queryByRole('button', {
            name: `views.Settings.WalletConfiguration.${name}`
        });

    const expectSaved = () => {
        expect(button('deleteWallet')).toBeOnTheScreen();
        expect(button('duplicateWallet')).toBeOnTheScreen();
        expect(button('setWalletActive')).toBeOnTheScreen();
        expect(button('saveWallet')).not.toBeOnTheScreen();
    };

    const expectUnsaved = () => {
        expect(button('deleteWallet')).not.toBeOnTheScreen();
        expect(button('duplicateWallet')).not.toBeOnTheScreen();
        expect(button('setWalletActive')).not.toBeOnTheScreen();
        expect(button('saveWallet')).toBeOnTheScreen();
    };

    const ofType = (type: string) =>
        screen.container.queryAll((n) => n.type === type);

    const toggle = (index: number) =>
        act(async () => ofType('Switch')[index].props.onValueChange());

    beforeEach(() => {
        (Clipboard.getString as jest.Mock).mockReset().mockResolvedValue('');
        (Storage.getItem as jest.Mock).mockReset().mockResolvedValue(null);
    });

    it.each([
        ['nickname', { ...LND_NODE, nickname: NICKNAME }, NICKNAME],
        ['host', LND_NODE, LND_NODE.host],
        ['port', LND_NODE, LND_NODE.port],
        ['macaroon', LND_NODE, LND_NODE.macaroonHex],
        ['rune', CLN_NODE, CLN_NODE.rune],
        ['lndhub URL', LNDHUB_NODE, LNDHUB_NODE.lndhubUrl],
        ['username', LNDHUB_NODE, LNDHUB_NODE.username],
        ['password', LNDHUB_NODE, LNDHUB_NODE.password],
        ['pairing phrase', LNC_NODE, LNC_NODE.pairingPhrase],
        ['mailbox server', LNC_NODE, LNC_NODE.customMailboxServer],
        ['NWC URL', NWC_NODE, NWC_NODE.nostrWalletConnectUrl]
    ])(
        'shows the actions again when the %s is typed back',
        async (_field, node: any, value) => {
            await renderView(node);
            expectSaved();

            const edited = value.slice(0, -1);
            await fireEvent.changeText(screen.getByDisplayValue(value), edited);
            expectUnsaved();

            await fireEvent.changeText(screen.getByDisplayValue(edited), value);
            expectSaved();
        }
    );

    it.each([
        ['Use Tor', LND_NODE, 0],
        ['Certificate Verification', LND_NODE, 1],
        ['Existing Account', LNDHUB_NODE, 0]
    ])(
        'shows the actions again when %s is switched back',
        async (_name, node: any, index) => {
            await renderView(node);
            expectSaved();

            await toggle(index);
            expectUnsaved();

            await toggle(index);
            expectSaved();
        }
    );

    it('hides the lndhub account QR only while the form is edited', async () => {
        await renderView(LNDHUB_NODE);
        expect(ofType('CollapsedQR')).toHaveLength(1);

        await editNickname();
        expect(ofType('CollapsedQR')).toHaveLength(0);

        await editNickname(NICKNAME);
        expect(ofType('CollapsedQR')).toHaveLength(1);
    });

    it('opens a config with unset fields as saved', async () => {
        await renderView({
            host: LND_NODE.host,
            macaroonHex: LND_NODE.macaroonHex
        });
        expectSaved();

        // An unset nickname is cleared to ''
        await editNickname();
        await editNickname('');
        expectSaved();
    });

    it('does not count the loaded LNC keys as an edit', async () => {
        (Storage.getItem as jest.Mock).mockResolvedValue(
            JSON.stringify({ localKey: 'local', remoteKey: 'remote' })
        );
        await renderView(LNC_NODE);

        expect(screen.getByDisplayValue('local')).toBeOnTheScreen();
        expectSaved();
    });

    it.each([
        ['a duplicated wallet', { newEntry: true, index: 2 }],
        ['a scanned connection', { newEntry: true, index: undefined }],
        ['a node passed without an index', { index: undefined }]
    ])('never shows %s as saved', async (_name, params) => {
        await renderView({ ...LND_NODE, nickname: NICKNAME }, { params });
        expectUnsaved();

        await editNickname();
        await editNickname(NICKNAME);
        expectUnsaved();
    });

    it('goes by the values of a clipboard import', async () => {
        const importString = async (value: string) => {
            (Clipboard.getString as jest.Mock).mockResolvedValue(value);
            await renderView(
                { ...LND_NODE, macaroonHex: '0201036c6e64', rune: '' },
                { clipboard: true }
            );
            await pressButton('views.Settings.AddEditNode.import');
        };

        await importString(LNDCONNECT_IMPORT);
        expectUnsaved();

        await screen.unmount();
        await importString(
            'lndconnect://node.example.com:8080?macaroon=AgEDbG5k'
        );
        expectSaved();
    });

    it('offers Save after an account was created on a stored wallet', async () => {
        const node = { ...LNDHUB_NODE, existingAccount: false };
        await render(
            <WalletConfiguration
                {...({
                    navigation: {},
                    route: { params: { node, index: 1 } },
                    SettingsStore: {
                        settings: { selectedNode: 0, nodes: [{}, node] },
                        createAccount: () =>
                            Promise.resolve({ login: 'bob', password: 'new' })
                    }
                } as any)}
            />
        );
        expectSaved();

        await pressButton('views.Settings.AddEditNode.createLndhub');

        expect(screen.getByDisplayValue('bob')).toBeOnTheScreen();
        expectUnsaved();
    });

    it('writes no field that is not compared', async () => {
        const { updateSettings } = await renderView(LND_NODE);
        await editNickname();
        await save();

        expect(Object.keys(savedNode(updateSettings)).sort()).toEqual(
            [...WALLET_FORM_FIELDS].sort()
        );
    });

    describe('wallet picture', () => {
        const PHOTO = 'preset://a';

        // `returnWith` is what SetWalletPicture does: popTo with the photo
        // as the only param
        const open = async () => {
            const node = { ...LND_NODE, nickname: NICKNAME, photo: PHOTO };
            const props: any = {
                navigation: { navigate: jest.fn() },
                SettingsStore: {
                    settings: { selectedNode: 0, nodes: [{}, node] }
                }
            };
            const params: any = { node, index: 1 };
            const view = await render(
                <WalletConfiguration {...props} route={{ params }} />
            );
            const rerender = (nextParams: any) =>
                act(async () =>
                    view.rerender(
                        <WalletConfiguration
                            {...props}
                            route={{ params: nextParams }}
                        />
                    )
                );
            return {
                node,
                removePhoto: () => fireEvent.press(ofType('Image')[0]),
                returnWith: (photo: string) => rerender({ photo }),
                reopen: () => rerender({ ...params })
            };
        };

        it('shows the actions again when the same picture is picked', async () => {
            const { removePhoto, returnWith } = await open();
            expectSaved();

            await removePhoto();
            expect(ofType('Image')).toHaveLength(0);
            expectUnsaved();

            await returnWith('preset://b');
            expectUnsaved();

            await returnWith(PHOTO);
            expect(ofType('Image')).toHaveLength(1);
            expectSaved();
        });

        it('keeps the picture removed and the edits when none is picked', async () => {
            const { removePhoto, returnWith } = await open();
            await removePhoto();
            await editNickname();

            await returnWith('');

            expect(ofType('Image')).toHaveLength(0);
            expect(screen.getByDisplayValue('Edited')).toBeOnTheScreen();
            expectUnsaved();
        });

        it('does not take a picture kept over new props for the stored one', async () => {
            const { returnWith, reopen } = await open();
            await returnWith('preset://b');

            await reopen();

            expectUnsaved();
        });

        it('does not change the stored config before Save', async () => {
            const { node, removePhoto } = await open();
            await removePhoto();

            expect(node.photo).toBe(PHOTO);
        });
    });

    it('compares with the written config after a save', async () => {
        const { updateSettings, navigation } = await renderView({
            ...LND_NODE,
            nickname: NICKNAME
        });
        await editNickname();
        await save();
        expect(savedNode(updateSettings).nickname).toBe('Edited');

        // goBack is mocked, so the screen stays
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
        expectSaved();

        await editNickname(NICKNAME);
        expectUnsaved();
    });

    it('keeps an edit made while the save runs unsaved', async () => {
        const { updateSettings } = await renderView(LND_NODE);
        let finish: () => void = () => {};
        updateSettings.mockImplementationOnce((update: any) => {
            const settings = update({ nodes: [{}, LND_NODE] });
            return new Promise((resolve) => {
                finish = () => resolve(settings);
            });
        });
        await editNickname();
        await act(async () => {
            save();
        });
        await editNickname('Edited again');
        await act(async () => finish());

        expectUnsaved();
    });

    it('does not add a created LDK Node wallet a second time', async () => {
        (createLdkNodeWallet as jest.Mock).mockResolvedValueOnce({
            mnemonic: 'abandon'
        });
        await render(
            <WalletConfiguration
                {...({
                    navigation: { popTo: jest.fn() },
                    route: {
                        params: {
                            node: { implementation: 'ldk-node' },
                            newEntry: true,
                            index: 1
                        }
                    },
                    SettingsStore: {
                        settings: { selectedNode: 0, nodes: [{}] },
                        updateSettings: jest.fn((update: any) =>
                            Promise.resolve(update({ nodes: [{}] }))
                        ),
                        setConnectingStatus: jest.fn()
                    }
                } as any)}
            />
        );
        await pressButton('views.Settings.NodeConfiguration.createWallet');

        expect(button('saveWallet')).toBeDisabled();
    });
});
