import { AppState, AppStateStatus, Platform } from 'react-native';

import type SettingsStore from '../stores/SettingsStore';

// With loginBackground enabled, Zeus locks whenever the app backgrounds
// (views/Wallet/Wallet.tsx). On Android, system dialogs like the share sheet,
// the SAF save/open pickers, the photo picker and the runtime permission
// prompt run as separate activities, so presenting one
// fires a 'background' AppState event and the user lands on the lockscreen
// the moment the dialog closes, even though they never left the app. On iOS
// these dialogs are in-process ('inactive' only), so no lock fires.
//
// This module lets such flows suppress that one lock without weakening the
// lock's intent:
// - Only the lock fired while the dialog is up is skipped.
// - If the user was away longer than the dialog's limit, the lock applies
//   after all. Pickers and permission prompts get
//   BACKGROUND_LOCK_SUPPRESSION_MAX_MS. A share sheet gets
//   SHARE_SHEET_LOCK_SUPPRESSION_MAX_MS: once the user picks a target they
//   are in another app, and react-native-share only settles when they come
//   back, so the time away is the only sign that they left.
//
// The decision has to wait for the 'active' event. On Android a dialog's
// result arrives via onActivityResult just BEFORE onResume, so the flow
// settles while AppState still reads 'background', whether the user only
// closed the dialog or comes back from another app. JS timers are paused
// while the activity is paused, so nothing can be measured in the
// background either. A flow that settles in the background therefore keeps
// its skipped lock on record until the app is back in front, and the
// AppState handlers (views/Wallet/Wallet.tsx, App.tsx) ask
// skippedBackgroundLockIsOverdue on 'active'.
//
// A lock re-armed here only shows the Lockscreen on the next 'active'
// event, so it must not be re-armed after that event, or the session would
// stay locked with no Lockscreen in front of it. If the app is still
// backgrounded BACKGROUND_LOCK_REARM_GRACE_MS after the flow settled (a
// platform whose timers run in the background), the lock is re-armed.
//
// On iOS these dialogs never fire 'background', so one that arrives while a
// dialog is up means the user left the app or locked the phone, and the lock
// is never skipped there.

export const BACKGROUND_LOCK_SUPPRESSION_MAX_MS = 60 * 1000;
// Cancelling a share sheet takes a few seconds; sharing to another app and
// coming back takes longer
export const SHARE_SHEET_LOCK_SUPPRESSION_MAX_MS = 10 * 1000;
export const BACKGROUND_LOCK_REARM_GRACE_MS = 2 * 1000;

interface SuppressionOp {
    startedAt: number;
    startedAtMonotonic: number;
    maxMs: number;
    lockWasSkipped: boolean;
}

const activeSuppressions = new Set<SuppressionOp>();
// The last flow settled in the background after its lock was skipped; the
// record is kept until the app is back in front.
let awaitingReturnOp: SuppressionOp | null = null;

// performance.now() cannot be set but stops while the phone sleeps, so check
// both clocks, and treat a wall clock that shows less time than the
// monotonic one as set back.
const suppressionOverdue = (op: SuppressionOp): boolean => {
    const elapsed = Date.now() - op.startedAt;
    const elapsedMonotonic = global.performance.now() - op.startedAtMonotonic;
    return (
        elapsed > op.maxMs ||
        elapsedMonotonic > op.maxMs ||
        elapsed < elapsedMonotonic - 1000
    );
};

// When an op that skipped a background lock hands off to another active op,
// preserve the skipped lock and the earliest start/strictest limit so the
// user's time away is not reset.
const carrySkippedLock = (from: SuppressionOp, to: SuppressionOp): void => {
    if (!from.lockWasSkipped) return;
    to.lockWasSkipped = true;
    if (from.startedAt < to.startedAt) {
        to.startedAt = from.startedAt;
    }
    if (from.startedAtMonotonic < to.startedAtMonotonic) {
        to.startedAtMonotonic = from.startedAtMonotonic;
    }
    if (from.maxMs < to.maxMs) {
        to.maxMs = from.maxMs;
    }
};

// Called by the Wallet AppState handler on 'background'. Returns true if the
// lock should be skipped because a system dialog is being presented.
export const shouldSkipBackgroundLock = (): boolean => {
    if (activeSuppressions.size === 0 || Platform.OS !== 'android') {
        return false;
    }
    activeSuppressions.forEach((op) => {
        op.lockWasSkipped = true;
    });
    return true;
};

// Called by the AppState handlers on 'active', before they decide whether
// to show the Lockscreen. Returns true if the lock was skipped for a dialog
// that is still up, or that settled while the app was in the background,
// and the user has been away longer than that dialog's limit.
export const skippedBackgroundLockIsOverdue = (): boolean => {
    for (const op of activeSuppressions) {
        if (op.lockWasSkipped && suppressionOverdue(op)) {
            return true;
        }
    }
    return (
        awaitingReturnOp !== null &&
        awaitingReturnOp.lockWasSkipped &&
        suppressionOverdue(awaitingReturnOp)
    );
};

// Resolves true if the app foregrounds within the re-arm grace window,
// false if it is still backgrounded when the window closes.
const returnsToForeground = (): Promise<boolean> =>
    new Promise((resolve) => {
        const settle = (returned: boolean) => {
            clearTimeout(timer);
            subscription.remove();
            resolve(returned);
        };
        const subscription = AppState.addEventListener(
            'change',
            (status: AppStateStatus) => {
                if (status === 'active') settle(true);
            }
        );
        const timer = setTimeout(
            () => settle(false),
            BACKGROUND_LOCK_REARM_GRACE_MS
        );
    });

const runWithLockSuppressed = async <T>(
    getSettingsStore: () => SettingsStore | undefined,
    task: () => Promise<T>,
    maxMs: number
): Promise<T> => {
    const op: SuppressionOp = {
        startedAt: Date.now(),
        startedAtMonotonic: global.performance.now(),
        maxMs,
        lockWasSkipped: false
    };
    if (awaitingReturnOp) {
        if (AppState.currentState !== 'active') {
            carrySkippedLock(awaitingReturnOp, op);
        }
        awaitingReturnOp = null;
    }
    activeSuppressions.add(op);
    try {
        return await task();
    } finally {
        activeSuppressions.delete(op);

        if (activeSuppressions.size > 0) {
            // Another dialog is still active; keep suppression up and carry
            // any skipped lock to the remaining active operations.
            activeSuppressions.forEach((other) => carrySkippedLock(op, other));
        } else {
            const settingsStore = op.lockWasSkipped
                ? getSettingsStore()
                : undefined;
            // Once the app is back in front the 'active' handlers have decided
            if (
                settingsStore?.settings?.loginBackground &&
                settingsStore.loginMethodConfigured() &&
                AppState.currentState !== 'active'
            ) {
                if (suppressionOverdue(op)) {
                    settingsStore.setLoginStatus(false);
                } else {
                    awaitingReturnOp = op;
                    const returned = await returnsToForeground();
                    if (awaitingReturnOp === op) {
                        awaitingReturnOp = null;
                        if (!returned && activeSuppressions.size === 0) {
                            settingsStore.setLoginStatus(false);
                        }
                    }
                }
            }
        }
    }
};

// Runs a flow that presents a system dialog (share sheet, document picker,
// save dialog) with background-lock suppression, restoring normal lock
// semantics once it settles.
export const suppressBackgroundLockDuring = <T>(
    settingsStore: SettingsStore,
    task: () => Promise<T>
): Promise<T> =>
    runWithLockSuppressed(
        () => settingsStore,
        task,
        BACKGROUND_LOCK_SUPPRESSION_MAX_MS
    );

// The same, for call sites with no SettingsStore at hand. Stores is
// required only when a skipped lock has to be re-armed, rather than
// imported, because stores load utils that present these dialogs
// (SwapStore loads SwapUtils). Every share sheet, picker and permission
// prompt goes through one of these (checks/system-dialog-lock.test.ts).
const appSettingsStore = (): SettingsStore | undefined =>
    require('../stores/Stores').settingsStore;

// Pickers, save dialogs and permission prompts
export const duringSystemDialog = <T>(task: () => Promise<T>): Promise<T> =>
    runWithLockSuppressed(
        appSettingsStore,
        task,
        BACKGROUND_LOCK_SUPPRESSION_MAX_MS
    );

// Share sheets, with the shorter limit
export const duringShareSheet = <T>(task: () => Promise<T>): Promise<T> =>
    runWithLockSuppressed(
        appSettingsStore,
        task,
        SHARE_SHEET_LOCK_SUPPRESSION_MAX_MS
    );
