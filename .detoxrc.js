// Detox configuration for the E2E suite in e2e/.
const { execFileSync } = require('child_process');

// Overrides, all optional:
// - DETOX_IOS_DEVICE: an iOS simulator to run on, by name, in place of the
//   suite's own "ZEUS E2E" simulator
// - DETOX_ANDROID_AVD: the Android emulator to run on
// - DETOX_ANDROID_ABI: the ABI to build for Android, e.g. x86_64 on Intel
// - RCT_METRO_PORT: the Metro port for debug builds
const env = {
    iosDevice: process.env.DETOX_IOS_DEVICE,
    androidAvd: process.env.DETOX_ANDROID_AVD || 'Pixel_8',
    metroPort: process.env.RCT_METRO_PORT || '8081'
};

/* iOS simulator */

const IOS_DEVICE_TYPE = 'iPhone 18 Pro';
const IOS_VERSION = '27.2';

// Each spec uninstalls ZEUS and resets the keychain on the simulator it runs
// on, so by default the suite runs on a simulator of its own, created on the
// first run, and never on one a developer uses.
const E2E_SIMULATOR = 'ZEUS E2E';

// simctl keys device types and runtimes by id, e.g.
// com.apple.CoreSimulator.SimRuntime.iOS-27-2
const IOS_DEVICE_TYPE_ID = `com.apple.CoreSimulator.SimDeviceType.${IOS_DEVICE_TYPE.replace(
    / /g,
    '-'
)}`;
const IOS_RUNTIME_ID = `com.apple.CoreSimulator.SimRuntime.iOS-${IOS_VERSION.replace(
    '.',
    '-'
)}`;

const simctl = (...args) =>
    execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8' });

const findE2eSimulator = () => {
    const { devices } = JSON.parse(
        simctl('list', 'devices', 'available', '--json')
    );
    return Object.values(devices)
        .flat()
        .find(({ name }) => name === E2E_SIMULATOR);
};

// The default iOS version when it is installed, otherwise the newest one.
const pickRuntime = () => {
    const runtimes = JSON.parse(simctl('list', 'runtimes', '--json'))
        .runtimes.filter(
            ({ isAvailable, platform }) => isAvailable && platform === 'iOS'
        )
        .map(({ identifier }) => identifier);
    return runtimes.includes(IOS_RUNTIME_ID)
        ? IOS_RUNTIME_ID
        : runtimes[runtimes.length - 1];
};

// The configuration being run, from the CLI (-c/--configuration) or, in the
// test workers, from Detox's environment.
const selectedConfiguration = () => {
    const args = process.argv;
    const flag = args.findIndex(
        (arg) => arg === '-c' || arg === '--configuration'
    );
    return process.env.DETOX_CONFIGURATION || (flag >= 0 ? args[flag + 1] : '');
};

// The simulator named by DETOX_IOS_DEVICE, or the suite's own simulator. An
// Android run, or a Mac without Xcode's tools, doesn't touch simctl.
const resolveIosDevice = () => {
    if (env.iosDevice) {
        return { name: env.iosDevice };
    }
    const configuration = selectedConfiguration();
    if (
        process.platform !== 'darwin' ||
        (configuration && !configuration.startsWith('ios'))
    ) {
        return { name: E2E_SIMULATOR };
    }
    try {
        const existing = findE2eSimulator();
        const udid = existing
            ? existing.udid
            : simctl(
                  'create',
                  E2E_SIMULATOR,
                  IOS_DEVICE_TYPE_ID,
                  pickRuntime()
              ).trim();
        return { id: udid };
    } catch (error) {
        // simctl is missing or failed; Detox reports a missing simulator by
        // name when an iOS run starts
        return { name: E2E_SIMULATOR };
    }
};

/* Builds */

const iosBuild = (configuration) =>
    [
        'xcodebuild',
        '-workspace ios/zeus.xcworkspace',
        '-scheme zeus',
        `-configuration ${configuration}`,
        '-sdk iphonesimulator',
        '-derivedDataPath ios/build',
        "-destination 'generic/platform=iOS Simulator'",
        'ARCHS=arm64',
        'ONLY_ACTIVE_ARCH=YES'
    ].join(' ');

const iosBinary = (configuration) =>
    `ios/build/Build/Products/${configuration}-iphonesimulator/zeus.app`;

const androidBuild = [
    'cd android &&',
    './gradlew assembleDebug assembleAndroidTest',
    '-DtestBuildType=debug',
    '-PreactNativeDebugArchitectures=${DETOX_ANDROID_ABI:-arm64-v8a}'
].join(' ');

// Detox waits for the app to go idle before every action. ZEUS keeps Nostr
// relay and mint lookups running in the background, so network traffic is
// left out of that check; the tests wait for the elements they need instead.
const iosLaunchArgs = {
    detoxURLBlacklistRegex: '\\(".*"\\)'
};

/** @type {Detox.DetoxConfig} */
module.exports = {
    testRunner: {
        args: {
            $0: 'jest',
            config: 'e2e/jest.config.js'
        },
        jest: {
            setupTimeout: 300000
        }
    },
    artifacts: {
        rootDir: 'e2e/artifacts',
        plugins: {
            log: 'failing',
            screenshot: 'failing'
        }
    },
    apps: {
        'ios.debug': {
            type: 'ios.app',
            binaryPath: iosBinary('Debug'),
            build: iosBuild('Debug'),
            launchArgs: {
                ...iosLaunchArgs,
                RCT_jsLocation: `localhost:${env.metroPort}`
            }
        },
        'ios.release': {
            type: 'ios.app',
            binaryPath: iosBinary('Release'),
            build: iosBuild('Release'),
            launchArgs: iosLaunchArgs
        },
        'android.debug': {
            type: 'android.apk',
            binaryPath:
                'android/app/build/outputs/apk/debug/app-universal-debug.apk',
            testBinaryPath:
                'android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk',
            build: androidBuild,
            reversePorts: [Number(env.metroPort)]
        }
    },
    devices: {
        simulator: {
            type: 'ios.simulator',
            device: resolveIosDevice()
        },
        emulator: {
            type: 'android.emulator',
            device: { avdName: env.androidAvd }
        }
    },
    configurations: {
        'ios.sim.debug': { device: 'simulator', app: 'ios.debug' },
        'ios.sim.release': { device: 'simulator', app: 'ios.release' },
        'android.emu.debug': { device: 'emulator', app: 'android.debug' }
    }
};
