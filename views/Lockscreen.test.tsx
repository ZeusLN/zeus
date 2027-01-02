import React from 'react';
import { DeviceEventEmitter, Platform, StyleSheet } from 'react-native';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor
} from '@testing-library/react-native';

// mobx-react's main entry needs react-dom; the stores arrive as props here
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
// Shows the title, and whether the button is styled as a warning. The
// label keeps the plain title as the button's accessible name.
jest.mock('../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, warning, onPress }: any) => (
        <Pressable role="button" accessibilityLabel={title} onPress={onPress}>
            <Text>{title + (warning ? ' (warning)' : '')}</Text>
        </Pressable>
    );
});
// Each header shows which Back it wires up
jest.mock('../components/Header', () => {
    const { Text } = require('react-native');
    return ({ onBack }: any) => (
        <Text testID="header">{onBack ? 'dismiss' : 'back'}</Text>
    );
});
jest.mock('../components/LoadingIndicator', () => () => null);
// Stands in for the keypad: one press submits mockPinEntry (the stored PIN
// unless a test changes it), the other a wrong one
let mockPinEntry = '1234';
jest.mock('../components/Pin', () => {
    const { Pressable, Text } = require('react-native');
    return ({ onSubmit }: any) => (
        <>
            <Pressable role="button" onPress={() => onSubmit(mockPinEntry)}>
                <Text>Submit PIN</Text>
            </Pressable>
            <Pressable role="button" onPress={() => onSubmit('0000')}>
                <Text>Submit wrong PIN</Text>
            </Pressable>
        </>
    );
});
jest.mock('../components/ShowHideToggle', () => {
    const { Text } = require('react-native');
    return ({ onPress }: any) => <Text onPress={onPress}>show/hide</Text>;
});
jest.mock('../components/TextInput', () => {
    const { TextInput } = require('react-native');
    return (props: any) => <TextInput testID="passphrase" {...props} />;
});
jest.mock('../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: any) => <Text>{message}</Text>
    };
});
jest.mock('../stores/SettingsStore', () => ({
    PosEnabled: {
        Disabled: 'disabled',
        Square: 'square',
        Standalone: 'standalone'
    }
}));
// ShareIntentProcessor imports the store graph, which loads native modules
jest.mock('../stores/Stores');
jest.mock('../utils/DataClearUtils', () => ({
    blockNavigationDuringWipe: jest.fn(),
    clearAllData: jest.fn(),
    isWipePending: jest.fn(),
    markWipePending: jest.fn()
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/LockKdf');
jest.mock('../utils/RestartUtils', () => ({
    restartApp: jest.fn()
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));

// The native randombytes module cannot init under jest; back it with node
// crypto so a real PIN verifier can be derived
jest.mock('react-native-randombytes', () => ({
    randomBytes: (length: number) => require('crypto').randomBytes(length)
}));

import {
    clearAllData,
    isWipePending,
    markWipePending
} from '../utils/DataClearUtils';
import { restartApp } from '../utils/RestartUtils';
import * as LockKdf from '../utils/LockKdf';
import * as LockVerifierUtils from '../utils/LockVerifierUtils';
import { deriveVerifier, VerifierRecord } from '../utils/LockVerifierUtils';
import Lockscreen from './Lockscreen';

const PIN = '1234';
const PASSWORD = 'correct horse';
let pinVerifier: VerifierRecord;
let passphraseVerifier: VerifierRecord;

beforeAll(async () => {
    pinVerifier = await deriveVerifier(PIN);
    passphraseVerifier = await deriveVerifier(PASSWORD);
});

const deferred = () => {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

// Stands in for SettingsStore.updateSettings: resolves a function patch
// against the saved settings, passes the result to `write` (which may delay
// or reject it), then saves it and resolves with the saved settings
const makeUpdateSettings = (
    saved: any,
    write: (patch: any) => Promise<void> = async () => {}
) =>
    jest.fn(async (patch: any) => {
        const resolved = typeof patch === 'function' ? patch(saved) : patch;
        await write(resolved);
        Object.assign(saved, resolved);
        return { ...saved };
    });

const isReset = (patch: any) => patch.authenticationAttempts === 0;

const renderLockscreen = async (
    updateSettings: jest.Mock,
    {
        biometry = false,
        posStatus = 'inactive',
        biometryResult = 'success',
        params = {},
        settings = { pinVerifier }
    }: {
        biometry?: boolean;
        posStatus?: string;
        biometryResult?: string;
        params?: any;
        settings?: any;
    } = {}
) => {
    const SettingsStore = {
        settings,
        posStatus,
        triggerSettingsRefresh: false,
        isBiometryConfigured: jest.fn(() => biometry),
        authenticateWithBiometry: jest.fn(async () => biometryResult),
        bindLegacyBiometryKey: jest.fn(),
        disableBiometry: jest.fn(() => Promise.resolve(true)),
        isPosEnabled: jest.fn(() => false),
        loginRequired: jest.fn(() => true),
        setLoginStatus: jest.fn(),
        setPosStatus: jest.fn(),
        getSettings: jest.fn(),
        updateSettings
    };
    const navigation = {
        pop: jest.fn(),
        popTo: jest.fn(),
        replace: jest.fn()
    };
    const ref = React.createRef<any>();
    const { unmount } = await render(
        <Lockscreen
            ref={ref}
            SettingsStore={SettingsStore as any}
            navigation={navigation as any}
            route={{ params } as any}
        />
    );
    return { SettingsStore, navigation, unmount, lockscreen: ref };
};

// enters a passphrase on the component itself, skipping the field
const submitPassphrase = async (lockscreen: any, passphrase: string) => {
    await act(async () => {
        lockscreen.current.setState({ passphraseAttempt: passphrase });
    });
    await act(async () => {
        await lockscreen.current.onAttemptLogIn();
    });
};

const submitPin = () =>
    fireEvent.press(screen.getByRole('button', { name: 'Submit PIN' }));
const submitWrongPin = () =>
    fireEvent.press(screen.getByRole('button', { name: 'Submit wrong PIN' }));

// PIN verification is an async key derivation, so a login reaches the
// attempt reset some time after the PIN is submitted
const untilCalled = (mock: jest.Mock) =>
    waitFor(() => expect(mock).toHaveBeenCalled(), { timeout: 5000 });

const submitPassword = async (buttonTitle: string) => {
    await fireEvent.changeText(
        screen.getByPlaceholderText('****************'),
        PASSWORD
    );
    await fireEvent.press(screen.getByRole('button', { name: buttonTitle }));
};

let errorSpy: jest.SpyInstance;

beforeEach(() => {
    jest.clearAllMocks();
    mockPinEntry = PIN;
    (isWipePending as jest.Mock).mockResolvedValue(false);
    (markWipePending as jest.Mock).mockResolvedValue(undefined);
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    errorSpy.mockRestore();
});

// A verified login resets authenticationAttempts before navigating away, so
// the refresh flag that write may arm lands before the Wallet screen regains
// focus. The reset must never keep the user on the Lockscreen, though.
describe('Lockscreen login', () => {
    it('navigates only once the attempt reset has resolved', async () => {
        const reset = deferred();
        const updateSettings = makeUpdateSettings({ pinVerifier }, (patch) =>
            isReset(patch) ? reset.promise : Promise.resolve()
        );
        const { navigation } = await renderLockscreen(updateSettings);
        await submitPin();
        await untilCalled(updateSettings);

        expect(updateSettings).toHaveBeenCalledWith({
            authenticationAttempts: 0
        });
        expect(navigation.pop).not.toHaveBeenCalled();

        await act(async () => reset.resolve());

        expect(navigation.pop).toHaveBeenCalledTimes(1);
    });

    it('still unlocks when the attempt reset fails', async () => {
        const error = new Error('keychain unavailable');
        const updateSettings = makeUpdateSettings({ pinVerifier }, (patch) =>
            isReset(patch) ? Promise.reject(error) : Promise.resolve()
        );
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings
        );
        await submitPin();
        await untilCalled(navigation.pop);

        expect(SettingsStore.setLoginStatus).toHaveBeenCalledWith(true);
        expect(navigation.pop).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalledWith(
            'Failed to reset authentication attempts',
            error
        );
    });

    it('navigates once when a second submit arrives while the reset is pending', async () => {
        const reset = deferred();
        const updateSettings = makeUpdateSettings({ pinVerifier }, (patch) =>
            isReset(patch) ? reset.promise : Promise.resolve()
        );
        const { navigation } = await renderLockscreen(updateSettings);
        const verify = jest.spyOn(LockVerifierUtils, 'verifySecret');
        await submitPin();
        await untilCalled(updateSettings);
        const verificationsPerAttempt = verify.mock.calls.length;

        // the second submit must not start another verification; checking
        // the count is what makes this deterministic, since a second
        // derivation would otherwise finish after the assertions below
        await submitPin();
        await act(async () => {});
        expect(verify).toHaveBeenCalledTimes(verificationsPerAttempt);

        await act(async () => reset.resolve());
        await untilCalled(navigation.pop);
        verify.mockRestore();

        // the first entry's attempt and its reset; the second entry is
        // dropped
        expect(updateSettings).toHaveBeenCalledTimes(2);
        expect(navigation.pop).toHaveBeenCalledTimes(1);
    });

    it('still unlocks through biometrics when the attempt reset fails', async () => {
        const error = new Error('keychain unavailable');
        const updateSettings = jest.fn(() => Promise.reject(error));

        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings,
            { biometry: true }
        );

        expect(SettingsStore.setLoginStatus).toHaveBeenCalledWith(true);
        expect(navigation.pop).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalledWith(
            'Failed to reset authentication attempts',
            error
        );
    });
});

// Each attempt runs two derivations, the second against the duress verifier
// or a dummy with the same KDF, so the time an attempt takes does not show
// whether a duress credential exists.
describe('Lockscreen verification cost', () => {
    it('starts the primary and dummy duress derivations together', async () => {
        const realDerive = LockKdf.pbkdf2Sha256;
        const pending: Array<() => void> = [];
        const derive = jest
            .spyOn(LockKdf, 'pbkdf2Sha256')
            .mockImplementation(
                (...args) =>
                    new Promise((resolve, reject) =>
                        pending.push(() =>
                            realDerive(...args).then(resolve, reject)
                        )
                    )
            );
        const updateSettings = makeUpdateSettings({ pinVerifier });
        const { navigation } = await renderLockscreen(updateSettings);

        await submitPin();
        await waitFor(() => expect(derive).toHaveBeenCalledTimes(2));
        // neither derivation has finished, so they run in parallel
        expect(navigation.pop).not.toHaveBeenCalled();
        expect(
            derive.mock.calls.map((call) => call[1].toString('hex'))
        ).toEqual([pinVerifier.salt, LockVerifierUtils.DUMMY_VERIFIER.salt]);

        await act(async () => pending.forEach((run) => run()));
        await untilCalled(navigation.pop);
        expect(derive).toHaveBeenCalledTimes(2);
        derive.mockRestore();
    });

    // A lock set up by an earlier build of this change still has a scrypt
    // record (hash of '1234' under a 0x01 salt)
    it('unlocks with a scrypt verifier and pairs it with a scrypt dummy', async () => {
        const scryptVerifier = {
            v: 1,
            kdf: 'scrypt',
            n: 32768,
            r: 8,
            p: 1,
            salt: '01'.repeat(16),
            hash: 'e46bd81f58f1f7b373c222b44cf978520a563205869f540681b6bcf460c7032d'
        } as VerifierRecord;
        const derive = jest.spyOn(LockKdf, 'pbkdf2Sha256');
        const verify = jest.spyOn(LockVerifierUtils, 'verifySecret');
        const updateSettings = makeUpdateSettings({
            pinVerifier: scryptVerifier
        });
        const { navigation } = await renderLockscreen(updateSettings, {
            settings: { pinVerifier: scryptVerifier }
        });

        await submitPin();
        await untilCalled(navigation.pop);

        expect(verify.mock.calls.map((call) => call[1]?.kdf)).toEqual([
            'scrypt',
            'scrypt'
        ]);
        expect(derive).not.toHaveBeenCalled();
        derive.mockRestore();
        verify.mockRestore();
    });
});

// A key derivation that fails is not a wrong entry: counting it would let a
// broken native module turn five correct entries into a wipe
describe('Lockscreen with a failed key derivation', () => {
    const failDerivation = () =>
        jest
            .spyOn(LockKdf, 'pbkdf2Sha256')
            .mockRejectedValue(new Error('LockKdf native module unavailable'));

    it('shows an error without counting the attempt, and the next attempt still works', async () => {
        const derive = failDerivation();
        const saved: any = { pinVerifier };
        const updateSettings = makeUpdateSettings(saved);
        const { navigation } = await renderLockscreen(updateSettings, {
            settings: saved
        });

        await submitPin();
        await screen.findByText('views.Lockscreen.verificationFailed');

        expect(errorSpy).toHaveBeenCalledWith(
            'Failed to verify the lock credential',
            expect.any(Error)
        );
        expect(updateSettings).not.toHaveBeenCalled();
        expect(saved.authenticationAttempts).toBeUndefined();
        expect(navigation.pop).not.toHaveBeenCalled();

        // the verifying guard was released, so a retry goes through
        derive.mockRestore();
        await submitPin();
        await untilCalled(navigation.pop);
        expect(
            screen.queryByText('views.Lockscreen.verificationFailed')
        ).toBeNull();
    });

    it('does not wipe after five entries that could not be checked', async () => {
        const derive = failDerivation();
        const saved: any = { pinVerifier };
        const updateSettings = makeUpdateSettings(saved);
        await renderLockscreen(updateSettings, { settings: saved });

        for (let i = 1; i <= 5; i++) {
            await submitPin();
            await waitFor(() => expect(derive).toHaveBeenCalledTimes(2 * i));
            await screen.findByText('views.Lockscreen.verificationFailed');
        }

        expect(updateSettings).not.toHaveBeenCalled();
        expect(markWipePending).not.toHaveBeenCalled();
        expect(clearAllData).not.toHaveBeenCalled();
        derive.mockRestore();
    });
});

// A credential the verifier migration has not hashed: it threw on this boot
// (the blob in memory is the loaded one), or v13.2.4 wrote a new PIN after a
// downgrade. The Lockscreen hashes it in memory and checks against that.
describe('Lockscreen with a credential still in plaintext', () => {
    // The migration can land while the screen is up: the attempt-count
    // write retries it. The records must be read at attempt time, or the
    // correct PIN is checked against the empty record from mount.
    it('unlocks with the correct PIN after the attempt write hashed the plaintext', async () => {
        const saved: any = { pin: PIN };
        // the attempt write retries the verifier migration, which now
        // succeeds
        const updateSettings = makeUpdateSettings(saved, async () => {
            if (saved.pin) {
                saved.pinVerifier = pinVerifier;
                delete saved.pin;
            }
        });
        const { navigation } = await renderLockscreen(updateSettings, {
            settings: saved
        });

        await submitWrongPin();
        await waitFor(() => expect(saved.authenticationAttempts).toBe(1), {
            timeout: 5000
        });

        await submitPin();
        await untilCalled(navigation.pop);
        expect(saved.authenticationAttempts).toBe(0);
    });

    it('wipes for the duress PIN after the migration hashed it while the screen was up', async () => {
        const saved: any = { pin: PIN, duressPin: DURESS_PIN };
        const updateSettings = makeUpdateSettings(saved);
        const { SettingsStore } = await renderLockscreen(updateSettings, {
            settings: saved
        });
        // a queued write elsewhere lands the migration
        saved.pinVerifier = pinVerifier;
        saved.duressPinVerifier = await deriveVerifier(DURESS_PIN);
        delete saved.pin;
        delete saved.duressPin;

        await submitWrongPin();
        await untilCalled(clearAllData as jest.Mock);

        expect(markWipePending).toHaveBeenCalledTimes(1);
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
    });

    // '' beside a verifier: deleted on v13.2.4 after a downgrade
    it('does not ask for a PIN an older build deleted', async () => {
        const saved: any = { pinVerifier, pin: '', nodes: [{}] };
        const { navigation } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        expect(navigation.pop).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('button', { name: 'Submit PIN' })).toBeNull();
    });

    it('counts a duress PIN an older build deleted as a wrong entry', async () => {
        const saved: any = {
            pinVerifier,
            duressPinVerifier: await deriveVerifier(DURESS_PIN),
            duressPin: ''
        };
        const updateSettings = makeUpdateSettings(saved);
        const { navigation } = await renderLockscreen(updateSettings, {
            settings: saved
        });

        await submitWrongPin();
        await waitFor(() => expect(saved.authenticationAttempts).toBe(1), {
            timeout: 5000
        });

        expect(clearAllData).not.toHaveBeenCalled();
        expect(navigation.pop).not.toHaveBeenCalled();
    });

    it('unlocks with the plaintext PIN when no verifier exists', async () => {
        const derive = jest.spyOn(LockKdf, 'pbkdf2Sha256');
        const saved: any = { pin: PIN };
        const updateSettings = makeUpdateSettings(saved);
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings,
            { settings: saved }
        );

        await submitPin();
        await untilCalled(navigation.pop);

        expect(SettingsStore.setLoginStatus).toHaveBeenCalledWith(true);
        // the primary and a throwaway duress record are hashed, then both
        // are checked: twice the two derivations of a stored PIN, the same
        // for every state with plaintext, so it does not reveal a duress
        // credential
        expect(derive).toHaveBeenCalledTimes(4);
        derive.mockRestore();
    });

    it('counts a wrong entry against the plaintext PIN', async () => {
        const saved: any = { pin: PIN };
        const updateSettings = makeUpdateSettings(saved);
        const { navigation } = await renderLockscreen(updateSettings, {
            settings: saved
        });

        await submitWrongPin();
        await waitFor(() => expect(saved.authenticationAttempts).toBe(1), {
            timeout: 5000
        });

        expect(navigation.pop).not.toHaveBeenCalled();
        expect(clearAllData).not.toHaveBeenCalled();
    });

    it('takes the plaintext PIN over a stale verifier', async () => {
        const saved: any = {
            pinVerifier: await deriveVerifier('5555'),
            pin: PIN
        };
        const updateSettings = makeUpdateSettings(saved);
        const { navigation } = await renderLockscreen(updateSettings, {
            settings: saved
        });

        await submitPin();
        await untilCalled(navigation.pop);
    });

    it('runs the duress wipe for a plaintext duress PIN', async () => {
        const saved: any = { pin: PIN, duressPin: DURESS_PIN };
        const updateSettings = makeUpdateSettings(saved);
        const { SettingsStore } = await renderLockscreen(updateSettings, {
            settings: saved
        });

        await submitWrongPin();
        await untilCalled(clearAllData as jest.Mock);

        expect(markWipePending).toHaveBeenCalledTimes(1);
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
    });

    it('shows an error without counting the attempt when the PIN cannot be hashed', async () => {
        const derive = jest
            .spyOn(LockKdf, 'pbkdf2Sha256')
            .mockRejectedValue(new Error('LockKdf native module unavailable'));
        const saved: any = { pin: PIN };
        const updateSettings = makeUpdateSettings(saved);
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings,
            { settings: saved }
        );

        await submitPin();
        await screen.findByText('views.Lockscreen.verificationFailed');

        expect(updateSettings).not.toHaveBeenCalled();
        expect(saved.authenticationAttempts).toBeUndefined();
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
        expect(navigation.pop).not.toHaveBeenCalled();
        derive.mockRestore();
    });
});

// A PIN or passphrase set on v13.2.4 after a downgrade can change the
// method: that build offers both when neither is set in plaintext
describe('Lockscreen after a downgrade changed the lock method', () => {
    it('asks for the PIN set on an older build, not the passphrase from before the downgrade', async () => {
        const saved: any = {
            passphraseVerifier: await deriveVerifier('old passphrase'),
            pin: PIN
        };
        const { navigation } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        await submitPin();
        await untilCalled(navigation.pop);
    });

    it('asks for the passphrase set on an older build, not the PIN from before the downgrade', async () => {
        const saved: any = {
            pinVerifier,
            duressPinVerifier: await deriveVerifier(DURESS_PIN),
            passphrase: 'new passphrase'
        };
        const { navigation, lockscreen } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        expect(screen.queryByRole('button', { name: 'Submit PIN' })).toBeNull();
        await submitPassphrase(lockscreen, 'new passphrase');
        expect(navigation.pop).toHaveBeenCalledTimes(1);
    });
});

describe('Lockscreen with a passphrase', () => {
    const PASSPHRASE = 'open sesame';
    const DURESS_PASSPHRASE = 'burn';

    it.each([
        ['in plaintext', async () => ({ passphrase: PASSPHRASE })],
        [
            'stored as a verifier',
            async () => ({
                passphraseVerifier: await deriveVerifier(PASSPHRASE)
            })
        ]
    ])('unlocks with the passphrase %s', async (_, makeSettings) => {
        const saved: any = await makeSettings();
        const { navigation, lockscreen } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        await submitPassphrase(lockscreen, PASSPHRASE);

        expect(navigation.pop).toHaveBeenCalledTimes(1);
        expect(saved.authenticationAttempts).toBe(0);
    });

    it.each([
        ['in plaintext', async () => ({ passphrase: PASSPHRASE })],
        [
            'stored as a verifier',
            async () => ({
                passphraseVerifier: await deriveVerifier(PASSPHRASE)
            })
        ]
    ])('counts a wrong passphrase %s', async (_, makeSettings) => {
        const saved: any = await makeSettings();
        const { navigation, lockscreen } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        await submitPassphrase(lockscreen, 'wrong');

        expect(saved.authenticationAttempts).toBe(1);
        expect(navigation.pop).not.toHaveBeenCalled();
        expect(clearAllData).not.toHaveBeenCalled();
    });

    // An empty submit, from the button or the keyboard, would otherwise use
    // up one of the attempts before the wipe
    it.each([
        ['in plaintext', async () => ({ passphrase: PASSPHRASE })],
        [
            'stored as a verifier',
            async () => ({
                passphraseVerifier: await deriveVerifier(PASSPHRASE)
            })
        ]
    ])('does not count an empty passphrase %s', async (_, makeSettings) => {
        const saved: any = await makeSettings();
        const updateSettings = makeUpdateSettings(saved);
        const verify = jest.spyOn(LockVerifierUtils, 'verifySecret');
        const { navigation, lockscreen } = await renderLockscreen(
            updateSettings,
            { settings: saved }
        );

        await submitPassphrase(lockscreen, '');

        expect(verify).not.toHaveBeenCalled();
        expect(updateSettings).not.toHaveBeenCalled();
        expect(saved.authenticationAttempts).toBeUndefined();
        expect(
            screen.queryByText(/views\.Lockscreen\.incorrectPassword/)
        ).toBeNull();
        expect(navigation.pop).not.toHaveBeenCalled();
        verify.mockRestore();
    });

    it('does not count an empty passphrase when deleting the password', async () => {
        const saved: any = {
            passphraseVerifier: await deriveVerifier(PASSPHRASE)
        };
        const updateSettings = makeUpdateSettings(saved);
        const { navigation, lockscreen } = await renderLockscreen(
            updateSettings,
            { settings: saved, params: { deletePassword: true } }
        );

        await submitPassphrase(lockscreen, '');

        expect(updateSettings).not.toHaveBeenCalled();
        expect(saved.passphraseVerifier).toBeDefined();
        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('counts the next wrong passphrase as the first attempt', async () => {
        const saved: any = {
            passphraseVerifier: await deriveVerifier(PASSPHRASE)
        };
        const { lockscreen } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        await submitPassphrase(lockscreen, '');
        await submitPassphrase(lockscreen, 'wrong');

        expect(saved.authenticationAttempts).toBe(1);
    });

    it.each([
        [
            'in plaintext',
            async () => ({
                passphrase: PASSPHRASE,
                duressPassphrase: DURESS_PASSPHRASE
            })
        ],
        [
            'stored as verifiers',
            async () => ({
                passphraseVerifier: await deriveVerifier(PASSPHRASE),
                duressPassphraseVerifier: await deriveVerifier(
                    DURESS_PASSPHRASE
                )
            })
        ]
    ])('wipes for the duress passphrase %s', async (_, makeSettings) => {
        const saved: any = await makeSettings();
        const { SettingsStore, lockscreen } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        await submitPassphrase(lockscreen, DURESS_PASSPHRASE);

        expect(markWipePending).toHaveBeenCalledTimes(1);
        expect(clearAllData).toHaveBeenCalledTimes(1);
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
    });

    it('does not ask for a passphrase an older build deleted', async () => {
        const saved: any = {
            passphraseVerifier: await deriveVerifier(PASSPHRASE),
            passphrase: '',
            nodes: [{}]
        };
        const { navigation } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        expect(navigation.pop).toHaveBeenCalledTimes(1);
    });
});

describe('Lockscreen header', () => {
    const headers = () =>
        screen.queryAllByTestId('header').map((h) => h.props.children);

    it('shows one Back that dismisses a POS share intent that also has a pending screen', async () => {
        await renderLockscreen(jest.fn(), {
            posStatus: 'active',
            params: {
                shareIntentData: { qrData: 'lnbc1' },
                pendingNavigation: { screen: 'LSPS1' }
            }
        });

        expect(headers()).toEqual(['dismiss']);
    });

    it('shows the regular Back for a pending screen', async () => {
        await renderLockscreen(jest.fn(), {
            params: { pendingNavigation: { screen: 'Menu' } }
        });

        expect(headers()).toEqual(['back']);
    });

    it('shows no Back on a plain unlock', async () => {
        await renderLockscreen(jest.fn());

        expect(headers()).toEqual([]);
    });
});

// The failed-attempt tests below make many entries in a row. Rather than run
// two PBKDF2 derivations per entry, these records are checked by
// a stand-in verifySecret that still resolves asynchronously, as the real one
// does.
const DURESS_PIN = '0000';
const testVerifier = (secret: string): VerifierRecord => ({
    ...LockVerifierUtils.DUMMY_VERIFIER,
    salt: 'aa',
    hash: Buffer.from(secret, 'utf8').toString('hex')
});
const useTestVerifiers = () => {
    let verify: jest.SpyInstance;
    beforeEach(() => {
        verify = jest
            .spyOn(LockVerifierUtils, 'verifySecret')
            .mockImplementation(
                async (secret: string, record?: VerifierRecord | null) =>
                    !!secret &&
                    record?.salt === 'aa' &&
                    record.hash === Buffer.from(secret, 'utf8').toString('hex')
            );
    });
    afterEach(() => verify.mockRestore());
};

describe('Lockscreen biometrics', () => {
    it('stays locked and explains why when enrollment changed', async () => {
        const updateSettings = jest.fn(() => Promise.resolve());
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings,
            { biometry: true, biometryResult: 'invalidated' }
        );

        expect(SettingsStore.authenticateWithBiometry).toHaveBeenCalled();
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
        expect(navigation.pop).not.toHaveBeenCalled();
        expect(
            screen.getByText('views.Lockscreen.biometricsChanged')
        ).toBeOnTheScreen();
    });

    it.each(['cancelled', 'failed'])(
        'falls back to the PIN without a message when the prompt is %s',
        async (biometryResult) => {
            const updateSettings = jest.fn(() => Promise.resolve());
            const { SettingsStore, navigation } = await renderLockscreen(
                updateSettings,
                { biometry: true, biometryResult }
            );

            expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
            expect(navigation.pop).not.toHaveBeenCalled();
            expect(
                screen.queryByText('views.Lockscreen.biometricsChanged')
            ).not.toBeOnTheScreen();
            expect(
                screen.getByRole('button', { name: 'Submit PIN' })
            ).toBeOnTheScreen();
        }
    );

    it('does not prompt when biometrics are not configured', async () => {
        const updateSettings = jest.fn(() => Promise.resolve());
        const { SettingsStore } = await renderLockscreen(updateSettings);

        expect(SettingsStore.authenticateWithBiometry).not.toHaveBeenCalled();
    });

    it('binds a legacy biometric key after a PIN login', async () => {
        const updateSettings = makeUpdateSettings({ pinVerifier });
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings
        );
        await submitPin();
        await untilCalled(navigation.pop);

        expect(SettingsStore.bindLegacyBiometryKey).toHaveBeenCalledTimes(1);
    });

    it('does not bind a biometric key after a wrong PIN', async () => {
        const updateSettings = makeUpdateSettings({ pinVerifier });
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings
        );
        mockPinEntry = '0000';
        await submitPin();
        await untilCalled(updateSettings);
        await waitFor(() =>
            expect(
                screen.getByRole('button', { name: 'Submit PIN' })
            ).toBeOnTheScreen()
        );

        expect(SettingsStore.bindLegacyBiometryKey).not.toHaveBeenCalled();
        expect(navigation.pop).not.toHaveBeenCalled();
    });

    it.each([
        [
            'PIN',
            () => ({ pinVerifier }),
            { deletePin: true },
            () => submitPin(),
            ['pinVerifier', 'duressPinVerifier']
        ],
        [
            'password',
            () => ({ passphraseVerifier }),
            { deletePassword: true },
            () => submitPassword('views.Settings.SetPassword.deletePassword'),
            ['passphraseVerifier', 'duressPassphraseVerifier']
        ]
    ] as const)(
        'disables biometrics before deleting the %s',
        async (_label, makeSettings, params, submit, cleared) => {
            const settings = makeSettings();
            const updateSettings = makeUpdateSettings({ ...settings });
            const { SettingsStore, navigation } = await renderLockscreen(
                updateSettings,
                { settings, params }
            );
            await submit();
            await untilCalled(navigation.popTo);

            expect(SettingsStore.disableBiometry).toHaveBeenCalledTimes(1);
            const clearIndex = updateSettings.mock.calls.findIndex(
                ([update]: any) =>
                    cleared.every(
                        (key) => key in update && update[key] === undefined
                    )
            );
            expect(clearIndex).toBeGreaterThan(-1);
            expect(
                SettingsStore.disableBiometry.mock.invocationCallOrder[0]
            ).toBeLessThan(updateSettings.mock.invocationCallOrder[clearIndex]);
            expect(navigation.popTo).toHaveBeenCalledWith('Security');
        }
    );

    it('does not clear the PIN when disabling biometrics fails', async () => {
        const updateSettings = makeUpdateSettings({ pinVerifier });
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings,
            { params: { deletePin: true } }
        );
        SettingsStore.disableBiometry.mockRejectedValueOnce(
            new Error('write failed')
        );
        await submitPin();

        await waitFor(
            () =>
                expect(
                    screen.getByText('views.Settings.Security.deleteFailed')
                ).toBeOnTheScreen(),
            { timeout: 5000 }
        );
        expect(
            updateSettings.mock.calls.some(
                ([update]: any) =>
                    typeof update === 'object' && 'pinVerifier' in update
            )
        ).toBe(false);
        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('does not clear the PIN when disabling biometrics is refused', async () => {
        const updateSettings = makeUpdateSettings({ pinVerifier });
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings,
            { params: { deletePin: true } }
        );
        SettingsStore.disableBiometry.mockResolvedValueOnce(false);
        await submitPin();

        await waitFor(
            () =>
                expect(
                    screen.getByText('views.Settings.Security.deleteFailed')
                ).toBeOnTheScreen(),
            { timeout: 5000 }
        );
        expect(
            updateSettings.mock.calls.some(
                ([update]: any) =>
                    typeof update === 'object' && 'pinVerifier' in update
            )
        ).toBe(false);
        expect(navigation.popTo).not.toHaveBeenCalled();
    });
});

// The attempt count is saved before the entry is checked, so only the write
// that clears a credential fails here
const isCredentialWrite = (patch: any) =>
    Object.keys(patch).some((key) => key !== 'authenticationAttempts');

// A failed settings write while deleting a credential must not escape
// onAttemptLogIn as an unhandled rejection. The credential stays in place,
// the user stays on the Lockscreen and is told to try again.
describe('Lockscreen credential deletion failure', () => {
    it.each([
        ['deletePin', () => ({ pinVerifier }), () => submitPin()],
        ['deleteDuressPin', () => ({ pinVerifier }), () => submitPin()],
        [
            'deletePassword',
            () => ({ passphraseVerifier }),
            () => submitPassword('views.Settings.SetPassword.deletePassword')
        ],
        [
            'deleteDuressPassword',
            () => ({ passphraseVerifier }),
            () =>
                submitPassword(
                    'views.Settings.SetDuressPassword.deletePassword'
                )
        ]
    ] as const)(
        'shows a message and stays when %s fails',
        async (flag, makeSettings, submit) => {
            const settings = makeSettings();
            const updateSettings = makeUpdateSettings(
                { ...settings },
                async (patch) => {
                    if (isCredentialWrite(patch)) {
                        throw new Error('write failed');
                    }
                }
            );
            const { navigation } = await renderLockscreen(updateSettings, {
                settings,
                params: { [flag]: true }
            });
            await submit();

            await waitFor(
                () =>
                    expect(
                        screen.getByText('views.Settings.Security.deleteFailed')
                    ).toBeOnTheScreen(),
                { timeout: 5000 }
            );
            expect(navigation.popTo).not.toHaveBeenCalled();
            expect(errorSpy).toHaveBeenCalled();
        }
    );

    it('clears the message on the next attempt', async () => {
        let failWrite = true;
        const updateSettings = makeUpdateSettings(
            { pinVerifier },
            async (patch) => {
                if (isCredentialWrite(patch) && failWrite) {
                    failWrite = false;
                    throw new Error('write failed');
                }
            }
        );
        const { navigation } = await renderLockscreen(updateSettings, {
            params: { deletePin: true }
        });
        await submitPin();
        await waitFor(
            () =>
                expect(
                    screen.getByText('views.Settings.Security.deleteFailed')
                ).toBeOnTheScreen(),
            { timeout: 5000 }
        );

        await submitPin();
        await untilCalled(navigation.popTo);

        expect(
            screen.queryByText('views.Settings.Security.deleteFailed')
        ).not.toBeOnTheScreen();
        expect(navigation.popTo).toHaveBeenCalledWith('Security');
    });
});

// Each entry is counted in storage before it is checked, so the wipe after
// five wrong entries cannot be avoided by a failed write or by closing the
// app before the count is saved.
describe('Lockscreen failed attempts', () => {
    useTestVerifiers();

    it('saves the fifth wrong attempt before starting the wipe', async () => {
        const saved: any = { pinVerifier: testVerifier(PIN) };
        const updateSettings = makeUpdateSettings(saved, async () => {
            // the wipe must not have started before the write lands
            expect(clearAllData).not.toHaveBeenCalled();
        });
        await renderLockscreen(updateSettings, { settings: saved });

        for (let i = 1; i <= 4; i++) {
            await submitWrongPin();
            expect(saved.authenticationAttempts).toBe(i);
        }
        expect(clearAllData).not.toHaveBeenCalled();

        await submitWrongPin();

        expect(saved.authenticationAttempts).toBe(5);
        expect(clearAllData).toHaveBeenCalledTimes(1);
        expect(restartApp).toHaveBeenCalledTimes(1);
    });

    it('does not check entries while attempts cannot be saved', async () => {
        const saved: any = { pinVerifier: testVerifier(PIN) };
        const updateSettings = makeUpdateSettings(saved, async (patch) => {
            if (!isReset(patch)) throw new Error('no space left on device');
        });
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings,
            { settings: saved }
        );

        for (let i = 0; i < 6; i++) await submitWrongPin();
        await submitPin();

        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
        expect(navigation.pop).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
            'Failed to save authentication attempt',
            expect.any(Error)
        );
    });

    it('runs the duress wipe while attempts cannot be saved', async () => {
        const saved: any = {
            pinVerifier: testVerifier(PIN),
            duressPinVerifier: testVerifier(DURESS_PIN)
        };
        const updateSettings = makeUpdateSettings(saved, async () => {
            throw new Error('no space left on device');
        });
        const { SettingsStore } = await renderLockscreen(updateSettings, {
            settings: saved
        });

        await submitWrongPin();

        expect(updateSettings).not.toHaveBeenCalled();
        expect(markWipePending).toHaveBeenCalledTimes(1);
        expect(clearAllData).toHaveBeenCalledTimes(1);
        expect(restartApp).toHaveBeenCalledTimes(1);
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
    });

    it('treats the duress PIN as a wrong entry in a security flow while attempts cannot be saved', async () => {
        const saved: any = {
            pinVerifier: testVerifier(PIN),
            duressPinVerifier: testVerifier(DURESS_PIN)
        };
        const updateSettings = makeUpdateSettings(saved, async () => {
            throw new Error('no space left on device');
        });
        await renderLockscreen(updateSettings, {
            settings: saved,
            params: { deletePin: true }
        });

        await submitWrongPin();

        expect(updateSettings).toHaveBeenCalledTimes(1);
        expect(markWipePending).not.toHaveBeenCalled();
        expect(clearAllData).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
            'Failed to save authentication attempt',
            expect.any(Error)
        );
    });

    it.each([
        [
            'the fifth wrong entry',
            { pinVerifier: testVerifier(PIN), authenticationAttempts: 4 }
        ],
        [
            'the duress PIN',
            {
                pinVerifier: testVerifier(PIN),
                duressPinVerifier: testVerifier(DURESS_PIN)
            }
        ]
    ])(
        'starts one wipe when an entry arrives while the pending wipe for %s is saved',
        async (_case, settings) => {
            const saved: any = { ...settings };
            const record = deferred();
            (markWipePending as jest.Mock).mockReturnValue(record.promise);
            const updateSettings = makeUpdateSettings(saved);
            await renderLockscreen(updateSettings, { settings: saved });

            await submitWrongPin();
            const writes = updateSettings.mock.calls.length;
            await submitWrongPin();
            await act(async () => record.resolve());

            expect(updateSettings).toHaveBeenCalledTimes(writes);
            expect(markWipePending).toHaveBeenCalledTimes(1);
            expect(clearAllData).toHaveBeenCalledTimes(1);
        }
    );

    it('drops an entry made while the previous attempt is being saved', async () => {
        const saved: any = { pinVerifier: testVerifier(PIN) };
        const write = deferred();
        const updateSettings = makeUpdateSettings(saved, () => write.promise);
        const { SettingsStore } = await renderLockscreen(updateSettings, {
            settings: saved
        });

        await submitWrongPin();
        // dropped: not checked, so it cannot unlock without being counted
        await submitPin();
        await act(async () => write.resolve());

        expect(updateSettings).toHaveBeenCalledTimes(1);
        expect(saved.authenticationAttempts).toBe(1);
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
    });

    it('saves the pending wipe before the wiping screen shows', async () => {
        const saved: any = {
            pinVerifier: testVerifier(PIN),
            authenticationAttempts: 4
        };
        const record = deferred();
        (markWipePending as jest.Mock).mockReturnValue(record.promise);
        await renderLockscreen(makeUpdateSettings(saved), { settings: saved });

        await submitWrongPin();

        expect(markWipePending).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('button', { name: 'Submit PIN' })).toBeTruthy();
        expect(clearAllData).not.toHaveBeenCalled();

        await act(async () => record.resolve());

        expect(screen.queryByRole('button', { name: 'Submit PIN' })).toBeNull();
        expect(clearAllData).toHaveBeenCalledTimes(1);
    });

    it('saves the pending wipe before the wiping screen shows for the duress PIN', async () => {
        const saved: any = {
            pinVerifier: testVerifier(PIN),
            duressPinVerifier: testVerifier(DURESS_PIN)
        };
        const record = deferred();
        (markWipePending as jest.Mock).mockReturnValue(record.promise);
        await renderLockscreen(makeUpdateSettings(saved), { settings: saved });

        await submitWrongPin();

        expect(markWipePending).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('button', { name: 'Submit PIN' })).toBeTruthy();
        expect(clearAllData).not.toHaveBeenCalled();

        await act(async () => record.resolve());

        expect(screen.queryByRole('button', { name: 'Submit PIN' })).toBeNull();
        expect(clearAllData).toHaveBeenCalledTimes(1);
    });
});

// The attempt is saved before the entry is checked, and a correct entry's
// reset can fail or be cut short. A saved count at the limit therefore does
// not show that the last entry was wrong, and must not wipe by itself.
describe('Lockscreen with a saved count at the limit', () => {
    useTestVerifiers();

    it('does not wipe on the next launch when a correct entry could not reset the count', async () => {
        const saved: any = {
            pinVerifier: testVerifier(PIN),
            authenticationAttempts: 4
        };
        let resetFails = true;
        const updateSettings = makeUpdateSettings(saved, async (patch) => {
            if (isReset(patch) && resetFails) {
                throw new Error('keychain unavailable');
            }
        });
        const first = await renderLockscreen(updateSettings, {
            settings: saved
        });
        await submitPin();

        expect(first.navigation.pop).toHaveBeenCalledTimes(1);
        expect(saved.authenticationAttempts).toBe(5);

        // the next launch
        await first.unmount();
        resetFails = false;
        const { SettingsStore, navigation } = await renderLockscreen(
            updateSettings,
            { settings: saved }
        );

        expect(clearAllData).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Submit PIN' })).toBeTruthy();

        await submitPin();

        expect(clearAllData).not.toHaveBeenCalled();
        expect(SettingsStore.setLoginStatus).toHaveBeenCalledWith(true);
        expect(navigation.pop).toHaveBeenCalledTimes(1);
        expect(saved.authenticationAttempts).toBe(0);
    });

    it('does not wipe on launch after a correct entry ended before its reset, and still offers biometrics', async () => {
        // the app ended between saving the fifth attempt and the reset
        const saved: any = {
            pinVerifier: testVerifier(PIN),
            authenticationAttempts: 5
        };
        const { SettingsStore } = await renderLockscreen(
            makeUpdateSettings(saved),
            { biometry: true, settings: saved }
        );

        expect(clearAllData).not.toHaveBeenCalled();
        expect(SettingsStore.authenticateWithBiometry).toHaveBeenCalledTimes(1);
        expect(SettingsStore.setLoginStatus).toHaveBeenCalledWith(true);
        expect(saved.authenticationAttempts).toBe(0);
    });

    it('wipes on the next wrong entry', async () => {
        const saved: any = {
            pinVerifier: testVerifier(PIN),
            authenticationAttempts: 5
        };
        const { SettingsStore, navigation } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        expect(clearAllData).not.toHaveBeenCalled();

        await submitWrongPin();

        expect(saved.authenticationAttempts).toBe(6);
        expect(markWipePending).toHaveBeenCalledTimes(1);
        expect(clearAllData).toHaveBeenCalledTimes(1);
        expect(restartApp).toHaveBeenCalledTimes(1);
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
        expect(navigation.pop).not.toHaveBeenCalled();
    });
});

// A wipe cut short by the end of the process (app killed, crash) is
// finished on the next launch before a credential can be entered
describe('Lockscreen with a wipe that did not finish', () => {
    it('finishes the wipe and restarts instead of asking for a credential', async () => {
        (isWipePending as jest.Mock).mockResolvedValue(true);
        const updateSettings = makeUpdateSettings({ pinVerifier });
        const { SettingsStore } = await renderLockscreen(updateSettings, {
            biometry: true
        });

        expect(clearAllData).toHaveBeenCalledTimes(1);
        expect(restartApp).toHaveBeenCalledTimes(1);
        expect(SettingsStore.authenticateWithBiometry).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Submit PIN' })).toBeNull();
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
    });

    it('finishes the wipe before the POS waiver applies', async () => {
        (isWipePending as jest.Mock).mockResolvedValue(true);
        const updateSettings = makeUpdateSettings({ pinVerifier });
        const SettingsStore = {
            settings: { pinVerifier },
            posStatus: 'active',
            isBiometryConfigured: jest.fn(() => false),
            isPosEnabled: jest.fn(() => true),
            loginRequired: jest.fn(() => true),
            setLoginStatus: jest.fn(),
            setPosStatus: jest.fn(),
            updateSettings
        };
        const navigation = { pop: jest.fn(), popTo: jest.fn() };
        await render(
            <Lockscreen
                SettingsStore={SettingsStore as any}
                navigation={navigation as any}
                route={{ params: {} } as any}
            />
        );

        expect(clearAllData).toHaveBeenCalledTimes(1);
        expect(SettingsStore.setLoginStatus).not.toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
    });
});

// Deleting a PIN or password has to clear the stored verifier, since that is
// the only thing the lock checks now. A delete that leaves it in place keeps
// the lock on.
describe('Lockscreen delete handlers', () => {
    const renderForDelete = async () => {
        const ref = React.createRef<any>();
        const updateSettings = jest.fn(() => Promise.resolve());
        const SettingsStore = {
            settings: { pinVerifier },
            posStatus: 'inactive',
            triggerSettingsRefresh: false,
            isBiometryConfigured: jest.fn(() => false),
            isPosEnabled: jest.fn(() => false),
            loginRequired: jest.fn(() => true),
            setLoginStatus: jest.fn(),
            setPosStatus: jest.fn(),
            getSettings: jest.fn(),
            disableBiometry: jest.fn(() => Promise.resolve(true)),
            updateSettings
        };
        const navigation = {
            pop: jest.fn(),
            popTo: jest.fn(),
            replace: jest.fn()
        };
        await render(
            <Lockscreen
                ref={ref}
                SettingsStore={SettingsStore as any}
                navigation={navigation as any}
                route={{ params: {} } as any}
            />
        );
        return { lockscreen: ref.current, updateSettings, navigation };
    };

    it.each([
        // with the plaintext fields: a delete that left them while the
        // verifier migration has not landed would keep the app locked
        // and the other method's records from before a downgrade
        [
            'deletePin',
            [
                'pinVerifier',
                'duressPinVerifier',
                'pin',
                'duressPin',
                'passphraseVerifier',
                'duressPassphraseVerifier'
            ]
        ],
        ['deleteDuressPin', ['duressPinVerifier', 'duressPin']],
        [
            'deletePassword',
            [
                'passphraseVerifier',
                'duressPassphraseVerifier',
                'passphrase',
                'duressPassphrase',
                'pinVerifier',
                'duressPinVerifier'
            ]
        ],
        [
            'deleteDuressPassword',
            ['duressPassphraseVerifier', 'duressPassphrase']
        ]
    ])('%s clears %j', async (handler, verifierKeys) => {
        const { lockscreen, updateSettings, navigation } =
            await renderForDelete();

        await act(async () => {
            await lockscreen[handler]();
        });

        expect(navigation.popTo).toHaveBeenCalledWith('Security');
        const writes = updateSettings.mock.calls.map((call: any[]) => call[0]);
        for (const key of verifierKeys) {
            expect(
                writes.some(
                    (patch: any) => key in patch && patch[key] === undefined
                )
            ).toBe(true);
        }
    });
});

describe('Lockscreen passphrase form', () => {
    const settings = { passphraseVerifier: testVerifier('open sesame') };

    it.each([
        [{}, 'views.Lockscreen.enterPassword', 'views.Lockscreen.login'],
        [
            { modifySecurityScreen: 'SetDuressPassword' },
            'views.Lockscreen.enterExistingPassword',
            'views.Lockscreen.login'
        ],
        [
            { deletePassword: true },
            'views.Lockscreen.enterPassword',
            'views.Settings.SetPassword.deletePassword (warning)'
        ],
        [
            { deleteDuressPassword: true },
            'views.Lockscreen.enterLoginPassword',
            'views.Settings.SetDuressPassword.deletePassword (warning)'
        ]
    ])('with %j asks %s and offers %s', async (params, prompt, button) => {
        await renderLockscreen(jest.fn(), { settings, params });

        expect(await screen.findByText(prompt)).toBeTruthy();
        expect(screen.getByText(button)).toBeTruthy();
    });

    // the nearest ancestor of the prompt that carries a bottom padding: the
    // wrapper that moves the form above the keyboard
    const keyboardWrapper = async () => {
        let node = (await screen.findByText('views.Lockscreen.enterPassword'))
            .parent;
        while (node) {
            const style = StyleSheet.flatten(node.props.style);
            if (style && 'paddingBottom' in style) return node;
            node = node.parent;
        }
        return null;
    };

    it('moves the form above a keyboard that covers it on iOS', async () => {
        await renderLockscreen(jest.fn(), {
            settings,
            params: { deletePassword: true }
        });
        const wrapper = (await keyboardWrapper())!;
        expect(wrapper).not.toBeNull();

        // below a 110pt Back header, ending at the window's bottom
        await act(async () => {
            fireEvent(wrapper, 'layout', {
                persist: () => {},
                nativeEvent: {
                    layout: { x: 0, y: 110, width: 402, height: 764 }
                }
            });
        });
        await act(async () => {
            DeviceEventEmitter.emit('keyboardWillShow', {
                duration: 0,
                easing: 'keyboard',
                endCoordinates: {
                    screenX: 0,
                    screenY: 538,
                    width: 402,
                    height: 336
                }
            });
        });

        expect(StyleSheet.flatten(wrapper.props.style).paddingBottom).toBe(336);
    });

    it('leaves the keyboard to the window on Android', async () => {
        const os = jest.replaceProperty(Platform, 'OS', 'android');
        try {
            await renderLockscreen(jest.fn(), {
                settings,
                params: { deletePassword: true }
            });

            expect(await keyboardWrapper()).toBeNull();
        } finally {
            os.restore();
        }
    });
});

describe('Lockscreen passphrase form controls', () => {
    const PASSPHRASE = 'open sesame';
    const field = () => screen.getByTestId('passphrase');

    it('unlocks from the button', async () => {
        const saved: any = {
            passphraseVerifier: await deriveVerifier(PASSPHRASE)
        };
        const { navigation } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        await fireEvent.changeText(field(), PASSPHRASE);
        await fireEvent.press(screen.getByText('views.Lockscreen.login'));

        await waitFor(() => expect(navigation.pop).toHaveBeenCalledTimes(1));
    });

    it('unlocks from the keyboard return key', async () => {
        const saved: any = {
            passphraseVerifier: await deriveVerifier(PASSPHRASE)
        };
        const { navigation } = await renderLockscreen(
            makeUpdateSettings(saved),
            { settings: saved }
        );

        await fireEvent.changeText(field(), PASSPHRASE);
        await fireEvent(field(), 'submitEditing');

        await waitFor(() => expect(navigation.pop).toHaveBeenCalledTimes(1));
    });

    it('clears the error when the password is edited', async () => {
        const saved: any = {
            passphraseVerifier: await deriveVerifier(PASSPHRASE)
        };
        await renderLockscreen(makeUpdateSettings(saved), { settings: saved });

        await fireEvent.changeText(field(), 'wrong');
        await fireEvent(field(), 'submitEditing');
        expect(
            await screen.findByText(/views\.Lockscreen\.incorrectPassword/)
        ).toBeTruthy();

        await fireEvent.changeText(field(), 'wrong!');
        expect(
            screen.queryByText(/views\.Lockscreen\.incorrectPassword/)
        ).toBeNull();
    });

    it('shows and hides the password', async () => {
        const saved: any = {
            passphraseVerifier: await deriveVerifier(PASSPHRASE)
        };
        await renderLockscreen(makeUpdateSettings(saved), { settings: saved });

        expect(field().props.secureTextEntry).toBe(true);
        await fireEvent.press(screen.getByText('show/hide'));
        expect(field().props.secureTextEntry).toBe(false);
        await fireEvent.press(screen.getByText('show/hide'));
        expect(field().props.secureTextEntry).toBe(true);
    });
});
