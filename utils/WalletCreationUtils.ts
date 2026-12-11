import { v4 as uuidv4 } from 'uuid';
import isEqual from 'lodash/isEqual';

import {
    optimizeNeutrinoPeers,
    createLndWallet,
    stopLnd
} from './LndMobileUtils';
import { createLdkNodeWallet, stopLdkNode } from './LdkNodeUtils';
import { localeString } from './LocaleUtils';

import SettingsStore, { Node, Settings } from '../stores/SettingsStore';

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

export async function createOnboardingWallet(params: WalletCreationParams) {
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

    // Adds the new wallet to the stored list and resolves whether the
    // write landed. The check above reads memory, which holds the
    // defaults (no `nodes`) when the settings read failed at launch, so
    // the write can still find wallets stored. It keeps them and adds
    // the new one after them, since dropping either side loses a seed.
    // The onboarding choices are then left out, because those screens
    // showed the defaults in place of the user's settings, and
    // selectedNode stays on the user's wallet. A refused write (failed
    // settings load, data wipe) resolves with settings that lack the
    // new wallet, hence the comparison.
    const saveNode = async (node: Partial<Node>): Promise<boolean> => {
        let nodes: Array<Partial<Node>> | undefined;
        try {
            const newSettings = await updateSettings((current: Settings) => {
                const storedNodes = current.nodes || [];
                nodes = [...storedNodes, node];
                if (storedNodes.length > 0) return { nodes };
                return { nodes, ...commonSettings(current) };
            });
            return !!nodes && isEqual(newSettings?.nodes, nodes);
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
            const response = await createLdkNodeWallet({
                nodeDir,
                network: 'mainnet'
            });

            if (response && response.mnemonic) {
                const saved = await saveNode({
                    implementation: 'ldk-node',
                    ldkNetwork: 'mainnet',
                    ldkNodeDir: nodeDir,
                    ldkMnemonic: response.mnemonic,
                    nickname: localeString('general.defaultNodeNickname')
                });
                if (!saved) {
                    // The node was built for a wallet that is not stored
                    await stopLdkNode();
                    onError();
                    return;
                }

                // Node is already built — tell Wallet.tsx to skip re-init
                settingsStore.ldkNodeStarted = true;
                settingsStore.justCreatedNodeDir = nodeDir;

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
            if (!saved) {
                // createLndWallet left lnd running for a wallet that is
                // not stored, and marked it for Wallet to reuse
                try {
                    await stopLnd();
                } catch (e) {
                    console.error('createOnboardingWallet: stopLnd failed', e);
                }
                settingsStore.justCreatedNodeDir = undefined;
                onError();
                return;
            }

            setConnectingStatus(true);
            onSuccess();
        } else {
            onError();
        }
    }
}
