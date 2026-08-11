import { action, observable, runInAction } from 'mobx';
import * as CryptoJS from 'crypto-js';

import NodeInfoStore from './NodeInfoStore';
import SettingsStore from './SettingsStore';

import lndMobile from '../lndmobile/LndMobileInjection';
const { channel } = lndMobile;
import {
    exportAllChannelBackups,
    restoreChannelBackups
} from '../lndmobile/channel';

import BackendUtils from '../utils/BackendUtils';
import {
    authChallengeRequestBody,
    isValidAuthChallenge,
    INVALID_AUTH_CHALLENGE_ERROR,
    OLYMPUS_AUTH_TAG
} from '../utils/AuthChallengeUtils';
import { LndMobileEventEmitter } from '../utils/LndMobileUtils';
import Base64Utils from '../utils/Base64Utils';
import { errorToUserFriendly } from '../utils/ErrorUtils';
import { localeString } from '../utils/LocaleUtils';
import { encryptString, decryptString } from '../utils/ZipUtils';
import { networkFetch, NetworkResponse } from '../utils/NetworkUtils';

import Storage from '../storage';

export const BACKUPS_HOST = 'https://backups.lnolymp.us';
// /api/recover error when the server has no backup for the node. Matched
// exactly in Wallet.fetchDataCore. The server reply is pinned by a test in
// olympus-lnd-backups routes/backups.test.js, so change both together.
export const NO_BACKUP_FOUND = 'No backup found';

// The backup server accepts uploads of up to 100 kB
const MAX_BACKUP_LENGTH = 1024 * 1024;

export const LEGACY_LAST_CHANNEL_BACKUP_STATUS = 'LAST_CHANNEL_BACKUP_STATUS';
export const LEGACY_LAST_CHANNEL_BACKUP_TIME = 'LAST_CHANNEL_BACKUP_TIME';

export const LAST_CHANNEL_BACKUP_STATUS = 'zeus-last-channel-backup-status';
export const LAST_CHANNEL_BACKUP_TIME = 'zeus-last-channel-backup-time';

// Returns the body of a successful backups server response. Failures throw
// the server's error message when the body is JSON, or the HTTP status when
// it isn't (e.g. an HTML error page from the proxy in front of the server).
const parseBackupsResponse = (response: NetworkResponse, route: string) => {
    const status = response.info().status;
    let data: any;
    try {
        data = response.json();
    } catch {}
    if (status !== 200 || !data?.success) {
        throw new Error(
            data?.error || `${route} response status code: ${status}`
        );
    }
    return data;
};

export default class ChannelBackupStore {
    @observable public channelEventsSubscription: any;
    @observable public backups: Array<any> = [];
    @observable public loading: boolean = false;
    @observable public error: boolean = false;
    @observable public error_msg: string;

    nodeInfoStore: NodeInfoStore;
    settingsStore: SettingsStore;

    constructor(nodeInfoStore: NodeInfoStore, settingsStore: SettingsStore) {
        this.nodeInfoStore = nodeInfoStore;
        this.settingsStore = settingsStore;
    }

    @action
    public reset = () => {
        // Remove the listener before dropping it, or initSubscribeChannelEvents
        // adds another one on every connect
        try {
            this.channelEventsSubscription?.remove?.();
        } catch (error: any) {
            console.error(
                'remove channel events listener error: ' + error?.message
            );
        }
        this.channelEventsSubscription = null;
        this.resetRecoveryState();
    };

    // Clears the recovery screen state without stopping automatic backups
    @action
    public resetRecoveryState = () => {
        this.error_msg = '';
        this.error = false;
        this.loading = false;
    };

    private logBackupStatus = async (status: string) => {
        await Storage.setItem(LAST_CHANNEL_BACKUP_STATUS, status);
        await Storage.setItem(LAST_CHANNEL_BACKUP_TIME, `${new Date()}`);
    };

    public backupChannels = async () => {
        const backup = await exportAllChannelBackups();
        if (!backup?.multi_chan_backup?.multi_chan_backup) {
            throw new Error();
        }
        const multi = backup.multi_chan_backup.multi_chan_backup;
        const multiString = Base64Utils.bytesToBase64(multi);

        if (!this.settingsStore.seedPhrase?.length) {
            await this.logBackupStatus('ERROR');
            throw new Error(
                localeString('stores.ChannelBackupStore.seedUnavailable')
            );
        }

        let encryptedBackup: string;
        try {
            encryptedBackup = await encryptString(
                multiString,
                this.settingsStore.seedPhrase.join(' ')
            );
        } catch (err) {
            await this.logBackupStatus('ERROR');
            throw err;
        }

        try {
            const authResponse = await networkFetch({
                method: 'POST',
                url: `${BACKUPS_HOST}/api/auth/v2`,
                headers: { 'Content-Type': 'application/json' },
                body: authChallengeRequestBody(
                    this.nodeInfoStore.nodeInfo.identity_pubkey
                ),
                enableTor: this.settingsStore.enableTor
            });

            if (authResponse.info().status !== 200) {
                this.logBackupStatus('ERROR');
                throw new Error();
            }

            const { verification } = authResponse.json();
            if (!isValidAuthChallenge(verification, OLYMPUS_AUTH_TAG)) {
                throw new Error(INVALID_AUTH_CHALLENGE_ERROR);
            }

            const messageSignData = await BackendUtils.signMessage(
                verification
            );
            const signature =
                messageSignData.zbase || messageSignData.signature;
            const backupResponse = await networkFetch({
                method: 'POST',
                url: `${BACKUPS_HOST}/api/backup`,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                    message: verification,
                    signature,
                    backup: encryptedBackup
                }),
                enableTor: this.settingsStore.enableTor
            });
            if (
                backupResponse.info().status === 200 &&
                backupResponse.json().success
            ) {
                // log success timestamp
                this.logBackupStatus('SUCCESS');
                return true;
            }

            this.logBackupStatus('ERROR');
            throw new Error();
        } catch {
            this.logBackupStatus('ERROR');
            throw new Error();
        }
    };

    public recoverStaticChannelBackup = async () => {
        const authResponse = await networkFetch({
            method: 'POST',
            url: `${BACKUPS_HOST}/api/auth/v2`,
            headers: { 'Content-Type': 'application/json' },
            body: authChallengeRequestBody(
                this.nodeInfoStore.nodeInfo.identity_pubkey
            ),
            enableTor: this.settingsStore.enableTor
        });
        const { verification } = parseBackupsResponse(authResponse, 'Auth');
        if (!verification) {
            throw new Error('Auth response has no verification');
        }
        if (!isValidAuthChallenge(verification, OLYMPUS_AUTH_TAG)) {
            throw new Error(INVALID_AUTH_CHALLENGE_ERROR);
        }

        const messageSignData = await BackendUtils.signMessage(verification);
        const signature = messageSignData.zbase || messageSignData.signature;
        const recoverResponse = await networkFetch({
            method: 'POST',
            url: `${BACKUPS_HOST}/api/recover`,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                message: verification,
                signature
            }),
            enableTor: this.settingsStore.enableTor
        });
        const { backup, created_at } = parseBackupsResponse(
            recoverResponse,
            'Recover'
        );
        if (!backup) {
            throw new Error('Recover response has no backup');
        }
        await this.triggerRecovery(backup);
        return { backup, created_at };
    };

    @action
    public triggerRecovery = async (backup: string): Promise<void> => {
        this.error_msg = '';
        this.loading = true;

        try {
            if (
                typeof backup !== 'string' ||
                backup.length > MAX_BACKUP_LENGTH
            ) {
                throw new Error(
                    localeString('stores.ChannelBackupStore.invalidBackup')
                );
            }

            let decryptedString: string;
            // 12 base64 chars decode to the first 9 bytes of the blob
            const prefix = Base64Utils.base64ToBytes(backup.substring(0, 12));
            if (Base64Utils.bytesToUtf8(prefix.subarray(0, 8)) === 'Salted__') {
                // Legacy CryptoJS OpenSSL format (EVP_BytesToKey, AES-CBC).
                // The passphrase is the COMMA-joined seed
                // (Array.prototype.toString). This path must be kept for
                // blobs already stored on the backup server.
                const decryptedBytes = CryptoJS.AES.decrypt(
                    backup,
                    this.settingsStore.seedPhrase.toString()
                );
                decryptedString = decryptedBytes.toString(CryptoJS.enc.Utf8);
            } else if (prefix[0] === 0x01) {
                // v1 native format (PBKDF2-HMAC-SHA256 100k, AES-256-GCM);
                // the passphrase is the space-joined seed
                decryptedString = await decryptString(
                    backup,
                    this.settingsStore.seedPhrase.join(' ')
                );
            } else {
                throw new Error(
                    localeString(
                        'stores.ChannelBackupStore.unrecognizedBackupFormat'
                    )
                );
            }

            await restoreChannelBackups(decryptedString);

            runInAction(() => {
                this.error_msg = '';
                this.loading = false;
            });
        } catch (err: any) {
            const errorMsg = errorToUserFriendly(err);
            runInAction(() => {
                this.error_msg = errorMsg;
                this.loading = false;
            });

            throw new Error(this.error_msg);
        }
    };

    @action
    public advancedRecoveryList = async () => {
        this.loading = true;
        this.error = false;
        this.backups = [];
        try {
            const authResponse = await networkFetch({
                method: 'POST',
                url: `${BACKUPS_HOST}/api/auth/v2`,
                headers: { 'Content-Type': 'application/json' },
                body: authChallengeRequestBody(
                    this.nodeInfoStore.nodeInfo.identity_pubkey
                ),
                enableTor: this.settingsStore.enableTor
            });
            const { verification } = parseBackupsResponse(authResponse, 'Auth');
            if (!verification) {
                throw new Error('Auth response has no verification');
            }
            if (!isValidAuthChallenge(verification, OLYMPUS_AUTH_TAG)) {
                throw new Error(INVALID_AUTH_CHALLENGE_ERROR);
            }

            const messageSignData = await BackendUtils.signMessage(
                verification
            );
            const signature =
                messageSignData.zbase || messageSignData.signature;
            const recoverResponse = await networkFetch({
                method: 'POST',
                url: `${BACKUPS_HOST}/api/recoverAdvanced`,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pubkey: this.nodeInfoStore.nodeInfo.identity_pubkey,
                    message: verification,
                    signature
                }),
                enableTor: this.settingsStore.enableTor
            });
            const { backups } = parseBackupsResponse(
                recoverResponse,
                'Recover advanced'
            );
            if (!backups) {
                throw new Error('Recover advanced response has no backups');
            }
            runInAction(() => {
                this.backups = backups;
                this.loading = false;
            });
            return backups;
        } catch (error) {
            // Callers render the error flag rather than catching
            console.error('advanced recovery list error', error);
            runInAction(() => {
                this.error = true;
                this.loading = false;
            });
        }
    };

    public initSubscribeChannelEvents = async () => {
        // Check if latest channel backup status is success
        // or if it's over three days ago and trigger backup
        const status = await Storage.getItem(LAST_CHANNEL_BACKUP_STATUS);
        const time = await Storage.getItem(LAST_CHANNEL_BACKUP_TIME);
        if (
            (status && status === 'ERROR') ||
            (time && this.isOlderThanThreeDays(time)) ||
            (!time && !status)
        ) {
            this.backupChannels().catch(console.error);
        }
        if (this.channelEventsSubscription?.remove)
            this.channelEventsSubscription.remove();
        this.channelEventsSubscription = LndMobileEventEmitter.addListener(
            'SubscribeChannelEvents',
            async (event: any) => {
                try {
                    if (!event?.data) return;

                    const channelEvent = channel.decodeChannelEvent(event.data);
                    if (
                        channelEvent.open_channel ||
                        channelEvent.closed_channel
                    ) {
                        this.backupChannels().catch(console.error);
                    }
                } catch (error: any) {
                    console.error(
                        'subscribe channel backups error: ' + error.message
                    );
                }
            }
        );

        await channel.subscribeChannelEvents();
    };

    private isOlderThanThreeDays(time: string) {
        const ONE_HOUR = 60 * 60 * 1000; /* ms */
        const THREE_DAYS = 3 * 24 * ONE_HOUR;
        return Number(new Date()) - Number(new Date(time)) > THREE_DAYS;
    }
}
