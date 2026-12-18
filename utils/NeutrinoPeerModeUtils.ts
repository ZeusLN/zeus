import type { Settings } from '../stores/SettingsStore';

/**
 * Whether embedded LND may only connect to the network's own neutrino peers
 * (neutrino.connect) instead of also finding others (neutrino.addpeer).
 * Each network keeps its own flag, like its own peer list; settings saved
 * before that fall back to the old shared flag.
 */
export function getDontAllowOtherPeers(
    settings: Partial<Settings> | undefined,
    isTestnet: boolean
): boolean {
    const value = isTestnet
        ? settings?.dontAllowOtherPeersTestnet
        : settings?.dontAllowOtherPeersMainnet;
    return value ?? settings?.dontAllowOtherPeers ?? false;
}

export const dontAllowOtherPeersKey = (
    isTestnet: boolean
): 'dontAllowOtherPeersTestnet' | 'dontAllowOtherPeersMainnet' =>
    isTestnet ? 'dontAllowOtherPeersTestnet' : 'dontAllowOtherPeersMainnet';
