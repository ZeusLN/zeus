import { v4 as uuidv4 } from 'uuid';
import isEqual from 'lodash/isEqual';

import { createLndWallet, stopLnd, waitForRpcReady } from './LndMobileUtils';
import { optimizeNeutrinoPeers } from './NeutrinoPeersUtils';
import {
    createLdkNodeWallet,
    DEFAULT_SCORER_URL,
    stopLdkNode
} from './LdkNodeUtils';
import { localeString } from './LocaleUtils';

import SettingsStore, {
    Node,
    Settings,
    getLspConfigForNetwork,
    getTrustedZeroConfPeers
} from '../stores/SettingsStore';

interface WalletCreationParams {
    settingsStore: SettingsStore;
    enableCashu: boolean;
    clipboard: boolean;
    fiatEnabled: boolean;
    selectedCurrency: string;
    fiatRatesSource: string;
    initialMintUrls?: string[];
    implementation?: string;
    onChoosingPeers: () => void;
    onCreatingWallet: () => void;
    onError: () => void;
    onSuccess: () => void;
}

// Guards createOnboardingWallet synchronously against concurrent calls
// (e.g., double-tap on Create before React re-renders the loading view).
// Because saveNode appends to stored nodes, two concurrent calls would
// otherwise both get past the initial check and save two wallets.
let creationInProgress = false;

export async function createOnboardingWallet(params: WalletCreationParams) {
    if (creationInProgress) return;
    creationInProgress = true;
    try {
        await createOnboardingWalletCore(params);
    } finally {
        creationInProgress = false;
    }
}

async function createOnboardingWalletCore(params: WalletCreationParams) {
    const {
        settingsStore,
        enableCashu,
        clipboard,
        fiatEnabled,
        selectedCurrency,
        fiatRatesSource,
        initialMintUrls,
        implementation,
        onChoosingPeers,
        onCreatingWallet,
        onError,
        onSuccess
    } = params;

    const { setConnectingStatus, updateSettings, settings } = settingsStore;

    // Refuse to create a new wallet if one already exists. Overwriting the
    // `nodes` array would orphan the existing node directory and any funds it
    // holds. Treat this as a successful no-op so callers route the user back
    // to the Wallet view rather than into an error state.
    if (settings?.nodes?.length) {
        console.warn(
            'createOnboardingWallet: existing node detected, skipping creation'
        );
        // Wallet.tsx marked the session logged in against the lock-less
        // defaults when a failed launch read sent the user to IntroSplash;
        // reset it so Wallet enforces any lock or POS setting in the
        // recovered blob.
        settingsStore.startNewRootSession();
        onSuccess();
        return;
    }

    // Merged into the settings current when the write runs: wallet
    // creation takes seconds, and a group spread from `settings` here
    // would revert privacy or ecash changes made in the meantime.
    const commonSettings = (current: Settings) => ({
        privacy: {
            ...current.privacy,
            clipboard
        },
        fiatEnabled,
        fiat: selectedCurrency,
        fiatRatesSource,
        ecash: {
            ...current.ecash,
            enableCashu,
            ...(initialMintUrls && initialMintUrls.length > 0
                ? { initialMintUrls }
                : {})
        }
    });

    // Adds the new wallet to the stored list and resolves how the write
    // went: 'selected' when the new wallet is the only one, 'added' when
    // it was added after wallets already stored, false when the write did
    // not land. The check above reads memory, which holds the
    // defaults (no `nodes`) when the settings read failed at launch, so
    // the write can still find wallets stored. It keeps them and adds
    // the new one after them, since dropping either side loses a seed.
    // The onboarding choices are then left out, because those screens
    // showed the defaults in place of the user's settings, and
    // selectedNode stays on the user's wallet, so the caller stops the
    // new node rather than leave it running. A refused write (failed
    // settings load, data wipe) resolves with settings that lack the
    // new wallet, hence the comparison.
    const saveNode = async (
        node: Partial<Node>
    ): Promise<'selected' | 'added' | false> => {
        let nodes: Array<Partial<Node>> | undefined;
        let added = false;
        try {
            const newSettings = await updateSettings((current: Settings) => {
                const storedNodes = current.nodes || [];
                nodes = [...storedNodes, node];
                added = storedNodes.length > 0;
                if (added) return { nodes };
                return { nodes, ...commonSettings(current) };
            });
            if (!nodes || !isEqual(newSettings?.nodes, nodes)) return false;
            return added ? 'added' : 'selected';
        } catch (e) {
            // Callers await without a catch, so a rejected write must
            // surface through onError rather than escape (#5024)
            console.error('createOnboardingWallet: settings write failed', e);
            return false;
        }
    };

    if (implementation === 'ldk-node') {
        onCreatingWallet();

        const nodeDir = uuidv4();

        try {
            const lspConfig = getLspConfigForNetwork(
                settings || ({} as Settings),
                'mainnet'
            );
            const lsps1Token = settings?.lsps1Token;

            const lsps1Config =
                lspConfig.lsps1Pubkey && lspConfig.lsps1Host
                    ? {
                          nodeId: lspConfig.lsps1Pubkey,
                          address: lspConfig.lsps1Host,
                          token: lsps1Token || null
                      }
                    : undefined;

            const trustedPeers = getTrustedZeroConfPeers(lspConfig);

            const response = await createLdkNodeWallet({
                nodeDir,
                network: 'mainnet',
                scorerUrl: DEFAULT_SCORER_URL,
                lsps1Config,
                trustedPeers0conf: trustedPeers
            });

            if (response && response.mnemonic) {
                const saved = await saveNode({
                    implementation: 'ldk-node',
                    ldkNetwork: 'mainnet',
                    ldkNodeDir: nodeDir,
                    ldkMnemonic: response.mnemonic,
                    nickname: localeString('general.defaultNodeNickname')
                });
                if (saved !== 'selected') {
                    // The node was built for a wallet that is not stored,
                    // or not the selected one
                    await stopLdkNode();
                    if (!saved) {
                        onError();
                        return;
                    }
                    // Wallet marked the session logged in against the defaults
                    // when the launch read failed; reset it so Wallet enforces
                    // any lock or POS setting in the recovered blob
                    settingsStore.startNewRootSession();
                } else {
                    // Node is already built — tell Wallet.tsx to skip re-init
                    settingsStore.ldkNodeStarted = true;
                    settingsStore.justCreatedNodeDir = nodeDir;
                }

                setConnectingStatus(true);
                onSuccess();
            } else {
                onError();
            }
        } catch (e) {
            onError();
        }
    } else {
        // Default: embedded-lnd
        onChoosingPeers();

        try {
            await optimizeNeutrinoPeers(undefined);
        } catch (e) {
            onError();
            return;
        }

        onCreatingWallet();

        const lndDir = uuidv4();

        let response;
        try {
            response = await createLndWallet({ lndDir });
        } catch (e) {
            onError();
            return;
        }

        // createLndWallet marks lnd started and sets justCreatedNodeDir
        // before returning, even if admin_macaroon is missing. Right after
        // initWallet succeeds, Go lnd's RPC server may still be starting up,
        // and stopLnd treats RPC_NOT_READY as already stopped without
        // stopping the daemon; waiting for RPC ready lets StopDaemon take
        // effect.
        const stopCreatedLnd = async (waitForRpc: boolean) => {
            if (waitForRpc) {
                try {
                    await waitForRpcReady();
                } catch (e) {
                    console.error(
                        'createOnboardingWallet: waitForRpcReady failed',
                        e
                    );
                }
            }
            try {
                await stopLnd();
            } catch (e) {
                // stopLnd clears the flag before its shutdown poll, so set
                // it again: lnd may still be running and Wallet's next
                // connect has to retry the stop
                settingsStore.embeddedLndStarted = true;
                console.error('createOnboardingWallet: stopLnd failed', e);
            }
            settingsStore.justCreatedNodeDir = undefined;
        };

        const { wallet, seed, randomBase64 }: any = response;
        if (wallet && wallet.admin_macaroon) {
            const saved = await saveNode({
                adminMacaroon: wallet.admin_macaroon,
                seedPhrase: seed.cipher_seed_mnemonic,
                walletPassword: randomBase64,
                embeddedLndNetwork: 'Mainnet',
                implementation: 'embedded-lnd',
                nickname: localeString('general.defaultNodeNickname'),
                lndDir,
                isSqlite: false
            });
            if (saved !== 'selected') {
                // createLndWallet left lnd running for a wallet that is
                // not stored, or not the selected one, and marked it for
                // Wallet to reuse
                await stopCreatedLnd(true);
                if (!saved) {
                    onError();
                    return;
                }
                // Wallet marked the session logged in against the defaults
                // when the launch read failed; reset it so Wallet enforces
                // any lock or POS setting in the recovered blob
                settingsStore.startNewRootSession();
            }

            setConnectingStatus(true);
            onSuccess();
        } else {
            await stopCreatedLnd(false);
            onError();
        }
    }
}
