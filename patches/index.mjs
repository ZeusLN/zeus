// Postinstall patches for Zeus
// Run with: node patches/index.mjs

import { patchJcenter } from './patch-jcenter.mjs';
import { patchNativeEventEmitter } from './patch-native-event-emitter.mjs';
import { patchReactNativeNotifications } from './patch-react-native-notifications.mjs';
import { patchNotificationsCompletionOnce } from './patch-notifications-completion-once.mjs';
import { patchNobleHashes } from './patch-noble-hashes.mjs';
import { verifyKeychainCloudSync } from './verify-keychain-cloudsync.mjs';
import { patchKeychainAtomicUpdate } from './patch-keychain-atomic-update.mjs';
import { patchBlobUtilNoRetry } from './patch-blob-util-no-retry.mjs';
import { patchVisionCameraNullability } from './patch-vision-camera-nullability.mjs';

console.log('Running postinstall patches...\n');

(async () => {
    try {
        patchJcenter();
        patchNativeEventEmitter();
        patchReactNativeNotifications();
        patchNotificationsCompletionOnce();
        patchNobleHashes();
        verifyKeychainCloudSync();
        patchKeychainAtomicUpdate();
        patchBlobUtilNoRetry();
        patchVisionCameraNullability();
    } catch (error) {
        console.error(`\nPostinstall patch failed:\n\n${error.message}\n`);
        process.exit(1);
    }

    console.log('\nAll patches applied successfully.');
})();
