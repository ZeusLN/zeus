import { action, computed, observable, reaction, runInAction } from 'mobx';
import {
    AppState,
    DeviceEventEmitter,
    NativeModules,
    Platform
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import SettingsStore from './SettingsStore';

import {
    requestNewTorIdentity,
    restartTor,
    setTorRequestOutcomeListener,
    subscribeTorStatus
} from '../utils/TorUtils';
import type { TorStatus } from '../utils/TorUtils';
import { localeString } from '../utils/LocaleUtils';

export const TOR_PERSISTENT_SERVICE_ENABLED = 'persistentTorServiceEnabled';
const NEW_IDENTITY_EVENT = 'TorServiceNewIdentity';

// Consecutive requests that must fail at the transport level before a
// daemon that reports itself as running is shown as degraded
export const TOR_FAILURE_THRESHOLD = 2;

export type TorIndicator =
    | 'off'
    | 'connecting'
    | 'connected'
    | 'degraded'
    | 'error';

// Theme color keys for each indicator state
export const TOR_INDICATOR_COLORS: { [key in TorIndicator]: string } = {
    connected: 'success',
    connecting: 'bitcoin',
    degraded: 'bitcoin',
    // warning is a brighter red than error, which is also the background
    // of the wallet's connection error screen
    error: 'warning',
    off: 'secondaryText'
};

export const getTorIndicator = (
    status: TorStatus | null,
    consecutiveFailures: number
): TorIndicator => {
    if (!status) return 'off';
    switch (status.state) {
        case 'starting':
        case 'stopping':
            return 'connecting';
        case 'failed':
            return 'error';
        case 'running':
            if (
                status.connectivity.network === 'down' ||
                !status.connectivity.circuitEstablished ||
                consecutiveFailures >= TOR_FAILURE_THRESHOLD
            ) {
                return 'degraded';
            }
            return 'connected';
        default:
            return 'off';
    }
};

export const getTorStatusText = (
    status: TorStatus | null,
    consecutiveFailures: number
): string => {
    if (status?.state === 'starting') {
        return localeString('views.Settings.Networking.Tor.bootstrapping', {
            progress: Math.round(status.bootstrap.progress)
        });
    }
    if (status?.state === 'stopping') {
        return localeString('views.Settings.Networking.Tor.stopping');
    }
    switch (getTorIndicator(status, consecutiveFailures)) {
        case 'connected':
            return localeString('views.Settings.Networking.Tor.connected');
        case 'degraded':
            return localeString('views.Settings.Networking.Tor.degraded');
        case 'error':
            return localeString('views.Settings.Networking.Tor.error');
        default:
            return localeString('views.Settings.Networking.Tor.stopped');
    }
};

// Hostname of a URL or a bare host[:port], lowercased. Unparseable input
// is returned lowercased so it can still be compared.
export const hostOf = (address: string): string => {
    const trimmed = (address || '').trim();
    try {
        const withScheme = trimmed.includes('://')
            ? trimmed
            : `https://${trimmed}`;
        return new URL(withScheme).hostname.toLowerCase();
    } catch {
        return trimmed.toLowerCase();
    }
};

export default class TorStore {
    @observable public status: TorStatus | null = null;
    // Consecutive transport failures per host. Only the node's host counts
    // toward the indicator, so unrelated Tor traffic (fiat rates, LNURL
    // hosts) neither masks nor causes a degraded node connection
    private failuresByHost = observable.map<string, number>();
    @observable public persistentServiceEnabled: boolean = false;
    @observable public actionInFlight: 'newIdentity' | 'restart' | null = null;
    @observable public actionError: string | null = null;

    private settingsStore: SettingsStore;
    private initialized = false;
    private serviceRunning = false;
    private lastNotificationText: string | null = null;
    private syncingService = false;
    private syncServicePending = false;

    constructor(settingsStore: SettingsStore) {
        this.settingsStore = settingsStore;
    }

    // Active wallet endpoint for the selected backend. Backends that talk
    // REST read different fields (lndhubUrl for LNDHub, host for LND and
    // CLNRest), and stale fields from another implementation can stay on the
    // config.
    @computed private get nodeAddress(): string {
        const { implementation, host, url, lndhubUrl } = this.settingsStore;
        switch (implementation || 'lnd') {
            case 'lndhub':
                return lndhubUrl || '';
            case 'lnd':
            case 'cln-rest':
                return host || url || '';
            default:
                return '';
        }
    }

    @computed private get nodeHost(): string {
        return hostOf(this.nodeAddress);
    }

    // Whether the active wallet routes its node traffic through Tor
    @computed public get torInUse(): boolean {
        return (
            !!this.settingsStore.enableTor || this.nodeHost.endsWith('.onion')
        );
    }

    @computed public get consecutiveFailures(): number {
        return this.nodeHost ? this.failuresByHost.get(this.nodeHost) || 0 : 0;
    }

    @computed public get indicator(): TorIndicator {
        return getTorIndicator(this.status, this.consecutiveFailures);
    }

    @computed public get statusText(): string {
        return getTorStatusText(this.status, this.consecutiveFailures);
    }

    public initialize = async () => {
        if (this.initialized) return;
        this.initialized = true;

        setTorRequestOutcomeListener(this.onRequestOutcome);
        subscribeTorStatus(this.onStatus);

        if (Platform.OS === 'android') {
            await this.loadPersistentServiceSetting();
            DeviceEventEmitter.addListener(NEW_IDENTITY_EVENT, () => {
                this.newIdentity();
            });
            reaction(
                () => [
                    this.persistentServiceEnabled,
                    this.torInUse,
                    this.status?.state,
                    this.statusText
                ],
                () => this.syncAndroidService(),
                { fireImmediately: true }
            );
            // Android does not allow starting a foreground service from
            // the background, so a start deferred there happens here
            AppState.addEventListener('change', (state) => {
                if (state === 'active') this.syncAndroidService();
            });
        }
    };

    @action
    private onStatus = (status: TorStatus) => {
        this.status = status;
        if (status.state !== 'running') this.failuresByHost.clear();
    };

    @action
    private onRequestOutcome = (ok: boolean, url: string) => {
        const host = hostOf(url);
        this.failuresByHost.set(
            host,
            ok ? 0 : (this.failuresByHost.get(host) || 0) + 1
        );
    };

    public newIdentity = () =>
        this.runAction('newIdentity', requestNewTorIdentity);

    public restart = () => this.runAction('restart', restartTor);

    private runAction = async (
        name: 'newIdentity' | 'restart',
        fn: () => Promise<void>
    ) => {
        if (this.actionInFlight) return;
        runInAction(() => {
            this.actionInFlight = name;
            this.actionError = null;
        });
        try {
            await fn();
            runInAction(() => {
                this.failuresByHost.clear();
            });
        } catch (e: any) {
            runInAction(() => {
                this.actionError = e?.message || String(e);
            });
        } finally {
            runInAction(() => {
                this.actionInFlight = null;
            });
        }
    };

    private loadPersistentServiceSetting = async () => {
        try {
            const stored = await AsyncStorage.getItem(
                TOR_PERSISTENT_SERVICE_ENABLED
            );
            runInAction(() => {
                this.persistentServiceEnabled = stored === 'true';
            });
        } catch (e) {
            console.warn('Failed to load persistent Tor service setting', e);
        }
    };

    public setPersistentServiceEnabled = async (enabled: boolean) => {
        await AsyncStorage.setItem(
            TOR_PERSISTENT_SERVICE_ENABLED,
            enabled.toString()
        );
        runInAction(() => {
            this.persistentServiceEnabled = enabled;
        });
    };

    private syncAndroidService = async () => {
        const { TorServiceModule } = NativeModules;
        if (Platform.OS !== 'android' || !TorServiceModule) return;

        // Serialize native service calls so an in-flight start or stop
        // settles before the next sync runs and a late rejection cannot
        // overwrite newer state.
        if (this.syncingService) {
            this.syncServicePending = true;
            return;
        }

        this.syncingService = true;
        try {
            do {
                this.syncServicePending = false;
                await this.syncAndroidServiceOnce(TorServiceModule);
            } while (this.syncServicePending);
        } finally {
            this.syncingService = false;
        }
    };

    private syncAndroidServiceOnce = async (TorServiceModule: any) => {
        const state = this.status?.state;
        const shouldRun =
            this.persistentServiceEnabled &&
            this.torInUse &&
            (state === 'starting' || state === 'running' || state === 'failed');

        try {
            if (!shouldRun) {
                if (this.serviceRunning) {
                    await TorServiceModule.stopService();
                    this.serviceRunning = false;
                    this.lastNotificationText = null;
                }
                return;
            }

            const text = this.statusText;
            if (this.serviceRunning && text === this.lastNotificationText) {
                return;
            }
            if (!this.serviceRunning && AppState.currentState !== 'active') {
                return;
            }

            const title = localeString('views.Settings.Networking.tor');
            // New circuit needs a running daemon; an empty label tells the
            // service to leave the action off the notification
            const newIdentityLabel =
                state === 'running'
                    ? localeString('views.Settings.Networking.Tor.newIdentity')
                    : '';
            if (this.serviceRunning) {
                await TorServiceModule.updateNotification(
                    title,
                    text,
                    newIdentityLabel
                );
            } else {
                await TorServiceModule.startService(
                    title,
                    text,
                    newIdentityLabel
                );
                this.serviceRunning = true;
            }
            this.lastNotificationText = text;
        } catch (e) {
            console.warn('Failed to sync Tor foreground service', e);
        }
    };
}
