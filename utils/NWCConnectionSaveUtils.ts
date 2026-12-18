import { BackHandler } from 'react-native';

import { nostrWalletConnectStore } from '../stores/Stores';

import { localeString } from './LocaleUtils';
import NostrConnectUtils from './NostrConnectUtils';
import {
    NWCConnectionForm,
    buildConnectionParams,
    getRelayUrl,
    isCustomRelay,
    isRelayChanged
} from './NWCConnectionFormUtils';

interface GuardedNavigation {
    setOptions?: (options: { gestureEnabled: boolean }) => void;
    addListener: (
        event: 'beforeRemove',
        callback: (e: any) => void
    ) => () => void;
}

/**
 * The connection checks that need the store or the network: a name another
 * connection already has, and a new custom relay that does not answer.
 * Returns the error to show, or undefined when both pass.
 */
export async function checkConnectionDetails(
    form: NWCConnectionForm,
    {
        connectionId,
        original
    }: { connectionId?: string; original?: NWCConnectionForm | null }
): Promise<string | undefined> {
    const { connection } = nostrWalletConnectStore.getConnection({
        connectionName: form.name.trim()
    });
    if (connection && connection.id !== connectionId) {
        return localeString(
            'stores.NostrWalletConnectStore.error.connectionNameExists'
        );
    }
    const relayIsNew = !original || isRelayChanged(form, original);
    if (isCustomRelay(form) && relayIsNew) {
        const { status, error } = await NostrConnectUtils.pingRelay(
            getRelayUrl(form)
        );
        if (!status) {
            return (
                error ||
                localeString(
                    'views.Settings.NostrWalletConnect.validation.invalidRelay'
                )
            );
        }
    }
    return undefined;
}

/**
 * Creates the connection, or updates it when `connectionId` is given.
 * Returns the connection's id, and its pairing URL when there is a new one:
 * always for a new connection, and for an edit that changed the relay.
 * Throws an Error with the message to show when the save fails.
 */
export async function saveConnection(
    form: NWCConnectionForm,
    {
        connectionId,
        original
    }: { connectionId?: string; original?: NWCConnectionForm | null }
): Promise<{ connectionId: string; nostrUrl?: string }> {
    if (connectionId) {
        // creating checks this on its first step; editing has one page
        const checkError = await checkConnectionDetails(form, {
            connectionId,
            original
        });
        if (checkError) throw new Error(checkError);

        const updated = await nostrWalletConnectStore.updateConnection(
            connectionId,
            buildConnectionParams(form, { isEdit: true })
        );
        if (!updated.success) {
            throw new Error(
                nostrWalletConnectStore.errorMessage ||
                    localeString(
                        'stores.NostrWalletConnectStore.error.failedToUpdateConnection'
                    )
            );
        }
        return { connectionId, nostrUrl: updated.nostrUrl };
    }

    const nostrUrl = await nostrWalletConnectStore.createConnection(
        buildConnectionParams(form, { isEdit: false })
    );
    if (!nostrUrl) {
        throw new Error(
            nostrWalletConnectStore.errorMessage ||
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToCreateConnection'
                )
        );
    }
    return {
        connectionId: nostrWalletConnectStore.connections[0].id,
        nostrUrl
    };
}

/**
 * Keeps the user on the screen while a save is in flight: hiding the
 * header Back button doesn't stop the hardware back button or the iOS
 * swipe-back gesture, and leaving mid-save is how two saves on one
 * connection overlap in NostrWalletConnectStore. Like
 * utils/DataClearUtils.ts's blockNavigationDuringWipe, but released once
 * the save settles. The returned function releases it and sets the
 * swipe-back gesture to `gestureEnabledAfter()`.
 */
export function blockNavigationWhileSaving(
    navigation: GuardedNavigation,
    gestureEnabledAfter: () => boolean
): () => void {
    navigation.setOptions?.({ gestureEnabled: false });
    const backSubscription = BackHandler.addEventListener(
        'hardwareBackPress',
        () => true
    );
    const removeBeforeRemove = navigation.addListener('beforeRemove', (e) =>
        e.preventDefault()
    );
    return () => {
        navigation.setOptions?.({ gestureEnabled: gestureEnabledAfter() });
        backSubscription.remove();
        removeBeforeRemove();
    };
}
