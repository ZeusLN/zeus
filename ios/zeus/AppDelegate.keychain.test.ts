import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Compiles the first-run keychain check out of AppDelegate.mm against a fake
// SecItemDelete and runs it in each launch state. Needs clang and the macOS
// SDK, so it is skipped on the Linux CI runners.
const hasClang = (() => {
    if (process.platform !== 'darwin') return false;
    try {
        execFileSync('xcrun', ['--find', 'clang'], { stdio: 'pipe' });
        return true;
    } catch {
        return false;
    }
})();

const APP_DELEGATE = path.join(__dirname, 'AppDelegate.mm');

const extractCheck = () => {
    const source = fs.readFileSync(APP_DELEGATE, 'utf8');
    const start = source.indexOf('static NSString *const kHasRunBeforeKey');
    const end = source.indexOf('@interface AppDelegate ()');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end);
};

// Replays a sequence of launch events the way AppDelegate wires them:
//   launch:<0|1>  didFinishLaunching with protected data unavailable/available
//   unlock        applicationProtectedDataDidBecomeAvailable:
//   active:<0|1>  UIApplicationDidBecomeActiveNotification, with protected data
//                 unavailable/available at that moment
//   fail:<status>:<n>  the next n internet-password deletes return this OSStatus
//   save          the app saves an internet password, as after onboarding
//   check-saved   exit 3 if that saved item was deleted since
//   write         JS of this install writes a device-local keychain item
//   ask           ZeusSecureStorage asks whether the reinstall flag is still
//                 pending; the answers are reported as "asked"
//   read          ZeusSecureStorage reads the reinstall flag; the answers are
//                 reported as "read"
// LOCAL_ITEMS=1 starts with device-local items an earlier install left, and
// FIRST_UNLOCK_PENDING=1 makes keychain reads fail until unlock or active:1,
// as before the first unlock after a reboot
const HARNESS = (check: string) => `#import <Foundation/Foundation.h>
#import <Security/Security.h>

static NSMutableArray *gDeleted;
static OSStatus gFailStatus;
static int gFailCount;
static BOOL gSaved;
static BOOL gLocalItems;
static BOOL gKeychainLocked;
static OSStatus FakeSecItemDelete(CFDictionaryRef query) {
  id itemClass = ((__bridge NSDictionary *)query)[(__bridge id)kSecClass];
  [gDeleted addObject:itemClass];
  if ([itemClass isEqual:(__bridge id)kSecClassInternetPassword]) {
    if (gFailCount > 0) {
      gFailCount--;
      return gFailStatus;
    }
    gSaved = NO;
  }
  gLocalItems = NO;
  return errSecSuccess;
}
#define SecItemDelete FakeSecItemDelete
#define NSLog(...)

static OSStatus FakeSecItemCopyMatching(CFDictionaryRef query, CFTypeRef *result) {
  if (gKeychainLocked) return errSecInteractionNotAllowed;
  return gLocalItems ? errSecSuccess : errSecItemNotFound;
}
#define SecItemCopyMatching FakeSecItemCopyMatching

static BOOL EnvFlag(const char *name) {
  const char *value = getenv(name);
  return value && atoi(value);
}

// In-memory stand-in for standardUserDefaults, so runs share no state and
// write nothing to the developer's ~/Library/Preferences
@interface FakeDefaults : NSObject
+ (instancetype)standardUserDefaults;
- (BOOL)boolForKey:(NSString *)key;
- (void)setBool:(BOOL)value forKey:(NSString *)key;
@end
@implementation FakeDefaults {
  NSMutableDictionary *_values;
}
+ (instancetype)standardUserDefaults {
  static FakeDefaults *shared;
  if (!shared) {
    shared = [FakeDefaults new];
    shared->_values = [NSMutableDictionary dictionary];
  }
  return shared;
}
- (BOOL)boolForKey:(NSString *)key { return [_values[key] boolValue]; }
- (void)setBool:(BOOL)value forKey:(NSString *)key { _values[key] = @(value); }
@end
#define NSUserDefaults FakeDefaults

${check}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    // argv: <defaults flag 0|1> <defaults file path> <event>...
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    if (atoi(argv[1])) [defaults setBool:YES forKey:kHasRunBeforeKey];
    NSString *path = @(argv[2]);
    gDeleted = [NSMutableArray array];
    gLocalItems = EnvFlag("LOCAL_ITEMS");
    gKeychainLocked = EnvFlag("FIRST_UNLOCK_PENDING");

    BOOL pending = NO;
    LocalKeychainItems itemsAtLaunch = LocalKeychainItemsUnknown;
    int checks = 0;
    NSMutableArray *asked = [NSMutableArray array];
    NSMutableArray *read = [NSMutableArray array];
    for (int i = 3; i < argc; i++) {
      NSString *event = @(argv[i]);
      if ([event hasPrefix:@"launch:"]) {
        itemsAtLaunch = ReadLocalKeychainItems();
        pending = !ClearKeychainIfNecessary([event hasSuffix:@"1"], path, itemsAtLaunch);
        if (!pending) checks++;
      } else if ([event isEqualToString:@"unlock"]) {
        gKeychainLocked = NO;
        if (RunPendingKeychainCheck(&pending, YES, path, itemsAtLaunch)) checks++;
      } else if ([event hasPrefix:@"active:"]) {
        if ([event hasSuffix:@"1"]) gKeychainLocked = NO;
        if (RunPendingKeychainCheck(&pending, [event hasSuffix:@"1"], path, itemsAtLaunch)) checks++;
      } else if ([event hasPrefix:@"fail:"]) {
        NSArray *parts = [event componentsSeparatedByString:@":"];
        gFailStatus = [parts[1] intValue];
        gFailCount = [parts[2] intValue];
      } else if ([event isEqualToString:@"save"]) {
        gSaved = YES;
      } else if ([event isEqualToString:@"check-saved"]) {
        if (!gSaved) {
          fprintf(stderr, "item saved after the first-run clear was deleted\\n");
          return 3;
        }
      } else if ([event isEqualToString:@"write"]) {
        if (!gKeychainLocked) gLocalItems = YES;
      } else if ([event isEqualToString:@"ask"]) {
        [asked addObject:@(ReinstallFlagPending(pending, path))];
      } else if ([event isEqualToString:@"read"]) {
        [read addObject:@(KeychainSurvivedReinstall(path))];
      } else {
        fprintf(stderr, "unknown event %s\\n", argv[i]);
        return 1;
      }
    }

    NSMutableDictionary *report = [@{
      @"checks": @(checks),
      @"pending": @(pending),
      @"deleted": @(gDeleted.count),
      @"flag": @([defaults boolForKey:kHasRunBeforeKey]),
      @"reinstalled": @([defaults boolForKey:kKeychainSurvivedReinstallKey])
    } mutableCopy];
    if (asked.count) report[@"asked"] = asked;
    if (read.count) report[@"read"] = read;
    NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
    printf("%s\\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
  }
  return 0;
}
`;

(hasClang ? describe : describe.skip)(
    'AppDelegate first-run keychain clear (compiled, macOS only)',
    () => {
        let dir: string;
        let binary: string;
        let withFlag: string;
        let withoutFlag: string;
        let missing: string;
        let withReinstallFlag: string;

        beforeAll(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keychain-first-run-'));
            const source = path.join(dir, 'harness.m');
            binary = path.join(dir, 'harness');
            fs.writeFileSync(source, HARNESS(extractCheck()));
            execFileSync(
                'xcrun',
                [
                    'clang',
                    '-fobjc-arc',
                    '-framework',
                    'Foundation',
                    '-framework',
                    'Security',
                    source,
                    '-o',
                    binary
                ],
                { stdio: 'pipe' }
            );

            // Stand-ins for the defaults file on disk
            const plist = (entries: string) =>
                `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${entries}</dict></plist>`;
            withFlag = path.join(dir, 'with-flag.plist');
            withoutFlag = path.join(dir, 'without-flag.plist');
            missing = path.join(dir, 'missing.plist');
            fs.writeFileSync(
                withFlag,
                plist('<key>HAS_RUN_BEFORE</key><true/>')
            );
            fs.writeFileSync(withoutFlag, plist('<key>other</key><true/>'));
            withReinstallFlag = path.join(dir, 'with-reinstall-flag.plist');
            fs.writeFileSync(
                withReinstallFlag,
                plist(
                    '<key>HAS_RUN_BEFORE</key><true/><key>KEYCHAIN_SURVIVED_REINSTALL</key><true/>'
                )
            );
        }, 60000);

        afterAll(() => {
            if (dir) fs.rmSync(dir, { recursive: true, force: true });
        });

        const runIn = (
            env: { localItems: boolean; firstUnlockPending?: boolean },
            defaultsFlag: boolean,
            defaultsFile: string,
            ...events: string[]
        ) =>
            JSON.parse(
                execFileSync(
                    binary,
                    [defaultsFlag ? '1' : '0', defaultsFile, ...events],
                    {
                        encoding: 'utf8',
                        env: {
                            ...process.env,
                            LOCAL_ITEMS: env.localItems ? '1' : '0',
                            FIRST_UNLOCK_PENDING: env.firstUnlockPending
                                ? '1'
                                : '0'
                        }
                    }
                )
            );
        const runWith = (
            localItems: boolean,
            defaultsFlag: boolean,
            defaultsFile: string,
            ...events: string[]
        ) => runIn({ localItems }, defaultsFlag, defaultsFile, ...events);
        const run = (
            defaultsFlag: boolean,
            defaultsFile: string,
            ...events: string[]
        ) => runWith(false, defaultsFlag, defaultsFile, ...events);

        // Before the first unlock after a reboot, a background launch on an
        // install that has run before reads empty defaults
        it('does nothing at launch while protected data is unavailable', () => {
            for (const file of [withFlag, missing]) {
                expect(run(false, file, 'launch:0')).toEqual({
                    checks: 0,
                    pending: true,
                    deleted: 0,
                    flag: false,
                    reinstalled: false
                });
            }
        });

        it('clears every keychain class on a fresh install', () => {
            for (const file of [missing, withoutFlag]) {
                expect(run(false, file, 'launch:1')).toEqual({
                    checks: 1,
                    pending: false,
                    deleted: 5,
                    flag: true,
                    reinstalled: false
                });
            }
        });

        it('keeps the keychain once the app has run', () => {
            expect(run(true, withFlag, 'launch:1')).toEqual({
                checks: 1,
                pending: false,
                deleted: 0,
                flag: true,
                reinstalled: false
            });
        });

        it('keeps the keychain and leaves defaults alone when defaults read empty but the file has the flag', () => {
            expect(run(false, withFlag, 'launch:1')).toEqual({
                checks: 1,
                pending: false,
                deleted: 0,
                flag: false,
                reinstalled: false
            });
        });

        describe('reinstall on the same device', () => {
            it('marks a fresh install that finds device-local items as a reinstall', () => {
                expect(runWith(true, false, missing, 'launch:1')).toEqual({
                    checks: 1,
                    pending: false,
                    deleted: 5,
                    flag: true,
                    reinstalled: true
                });
            });

            it('does not mark a first install on a new device', () => {
                expect(
                    runWith(false, false, missing, 'launch:1')
                ).toMatchObject({ deleted: 5, reinstalled: false });
            });

            it('does not mark an install that has run before', () => {
                expect(runWith(true, true, withFlag, 'launch:1')).toMatchObject(
                    { deleted: 0, reinstalled: false }
                );
                expect(
                    runWith(true, false, withFlag, 'launch:1')
                ).toMatchObject({ deleted: 0, reinstalled: false });
            });

            it('marks the reinstall when the check was deferred to unlock', () => {
                expect(
                    runWith(true, false, missing, 'launch:0', 'unlock')
                ).toMatchObject({ checks: 1, deleted: 5, reinstalled: true });
            });

            // Locked after the first unlock: the keychain is readable, so
            // JS can write items before the deferred check runs
            it('does not count items this install wrote before a deferred check as a reinstall', () => {
                expect(
                    runWith(
                        false,
                        false,
                        missing,
                        'launch:0',
                        'write',
                        'unlock'
                    )
                ).toMatchObject({ checks: 1, reinstalled: false });
                expect(
                    runWith(
                        false,
                        false,
                        missing,
                        'launch:0',
                        'write',
                        'active:1'
                    )
                ).toMatchObject({ checks: 1, reinstalled: false });
            });

            it('still marks a reinstall when this install also wrote items before a deferred check', () => {
                expect(
                    runWith(true, false, missing, 'launch:0', 'write', 'unlock')
                ).toMatchObject({ checks: 1, deleted: 5, reinstalled: true });
            });

            // Before the first unlock after a reboot launch cannot read the
            // keychain, and JS cannot write to it either
            it('reads the keychain at the deferred check when launch could not', () => {
                expect(
                    runIn(
                        { localItems: true, firstUnlockPending: true },
                        false,
                        missing,
                        'launch:0',
                        'write',
                        'unlock'
                    )
                ).toMatchObject({ checks: 1, deleted: 5, reinstalled: true });
                expect(
                    runIn(
                        { localItems: false, firstUnlockPending: true },
                        false,
                        missing,
                        'launch:0',
                        'write',
                        'unlock'
                    )
                ).toMatchObject({ checks: 1, reinstalled: false });
            });

            it('does not mark an install that has run before when launch could not read the keychain', () => {
                expect(
                    runIn(
                        { localItems: true, firstUnlockPending: true },
                        false,
                        withFlag,
                        'launch:0',
                        'unlock'
                    )
                ).toMatchObject({ deleted: 0, reinstalled: false });
            });
        });

        describe('failed delete', () => {
            // The next n internet-password deletes fail with this status
            const notAvailable = (n: number) => `fail:-25291:${n}`;
            const notFound = (n: number) => `fail:-25300:${n}`;

            it('retries a failed class in place until it clears', () => {
                expect(
                    run(false, missing, notAvailable(1), 'launch:1')
                ).toMatchObject({
                    checks: 1,
                    pending: false,
                    deleted: 6,
                    flag: true
                });
                expect(
                    run(false, missing, notAvailable(2), 'launch:1')
                ).toMatchObject({
                    checks: 1,
                    pending: false,
                    deleted: 7,
                    flag: true
                });
            });

            it('gives up after three attempts and never clears again', () => {
                expect(
                    run(
                        false,
                        missing,
                        notAvailable(3),
                        'launch:1',
                        'save',
                        'active:1',
                        'unlock',
                        'launch:1',
                        'active:1',
                        'check-saved'
                    )
                ).toMatchObject({
                    checks: 2,
                    pending: false,
                    deleted: 7,
                    flag: true
                });
            });

            it('retries a failed deferred check in place until it clears', () => {
                expect(
                    run(false, missing, 'launch:0', notAvailable(2), 'unlock')
                ).toMatchObject({
                    checks: 1,
                    pending: false,
                    deleted: 7,
                    flag: true
                });
            });

            it('gives up on a deferred check after three attempts and never clears again', () => {
                expect(
                    run(
                        false,
                        missing,
                        'launch:0',
                        notAvailable(3),
                        'active:1',
                        'save',
                        'unlock',
                        'active:1',
                        'launch:1',
                        'check-saved'
                    )
                ).toMatchObject({
                    checks: 2,
                    pending: false,
                    deleted: 7,
                    flag: true
                });
            });

            it('treats item-not-found as cleared', () => {
                expect(
                    run(false, missing, notFound(1), 'launch:1')
                ).toMatchObject({
                    checks: 1,
                    pending: false,
                    deleted: 5,
                    flag: true
                });
            });

            // The reinstall flag comes from the read before the deletes, so
            // a class left behind does not change it
            it('still marks a reinstall when it gives up on a class', () => {
                expect(
                    runWith(true, false, missing, notAvailable(3), 'launch:1')
                ).toMatchObject({
                    checks: 1,
                    deleted: 7,
                    flag: true,
                    reinstalled: true
                });
                expect(
                    runWith(
                        true,
                        false,
                        missing,
                        'launch:0',
                        notAvailable(3),
                        'unlock'
                    )
                ).toMatchObject({
                    checks: 1,
                    deleted: 7,
                    flag: true,
                    reinstalled: true
                });
            });
        });

        describe('deferred check', () => {
            it('runs once when protected data becomes available after a locked launch', () => {
                expect(run(false, missing, 'launch:0', 'unlock')).toEqual({
                    checks: 1,
                    pending: false,
                    deleted: 5,
                    flag: true,
                    reinstalled: false
                });
                expect(run(false, withFlag, 'launch:0', 'unlock')).toEqual({
                    checks: 1,
                    pending: false,
                    deleted: 0,
                    flag: false,
                    reinstalled: false
                });
            });

            it('runs on becoming active when the unlock callback was missed', () => {
                expect(run(false, missing, 'launch:0', 'active:1')).toEqual({
                    checks: 1,
                    pending: false,
                    deleted: 5,
                    flag: true,
                    reinstalled: false
                });
            });

            it('stays pending while becoming active without protected data', () => {
                expect(run(false, missing, 'launch:0', 'active:0')).toEqual({
                    checks: 0,
                    pending: true,
                    deleted: 0,
                    flag: false,
                    reinstalled: false
                });
                expect(
                    run(false, missing, 'launch:0', 'active:0', 'active:1')
                ).toEqual({
                    checks: 1,
                    pending: false,
                    deleted: 5,
                    flag: true,
                    reinstalled: false
                });
            });

            it('does not run again on repeated callbacks', () => {
                expect(
                    run(
                        false,
                        missing,
                        'launch:0',
                        'unlock',
                        'active:1',
                        'unlock',
                        'active:1'
                    )
                ).toEqual({
                    checks: 1,
                    pending: false,
                    deleted: 5,
                    flag: true,
                    reinstalled: false
                });
                expect(
                    run(
                        false,
                        missing,
                        'launch:0',
                        'active:1',
                        'unlock',
                        'active:1'
                    )
                ).toEqual({
                    checks: 1,
                    pending: false,
                    deleted: 5,
                    flag: true,
                    reinstalled: false
                });
            });

            describe('pending reinstall flag', () => {
                it('is pending on a fresh install until the deferred check runs', () => {
                    expect(
                        run(false, missing, 'launch:0', 'ask', 'unlock', 'ask')
                    ).toMatchObject({ asked: [true, false], flag: true });
                    expect(
                        runWith(
                            true,
                            false,
                            missing,
                            'launch:0',
                            'ask',
                            'unlock',
                            'ask'
                        )
                    ).toMatchObject({
                        asked: [true, false],
                        reinstalled: true
                    });
                });

                it('is not pending for an install that has run before', () => {
                    expect(
                        run(true, withFlag, 'launch:0', 'ask', 'unlock', 'ask')
                    ).toMatchObject({ asked: [false, false], pending: false });
                    // defaults alone are enough, before the file is written
                    expect(run(true, missing, 'launch:0', 'ask')).toMatchObject(
                        {
                            asked: [false],
                            pending: true
                        }
                    );
                });

                it('is not pending when defaults read empty but the file has the flag', () => {
                    expect(
                        run(false, withFlag, 'launch:0', 'ask')
                    ).toMatchObject({ asked: [false], pending: true });
                });

                it('is not pending after a launch with protected data', () => {
                    expect(
                        run(false, missing, 'launch:1', 'ask')
                    ).toMatchObject({ asked: [false] });
                });
            });

            describe('reinstall flag read', () => {
                it('reads the flag the check just set, before the file has it', () => {
                    expect(
                        runWith(true, false, missing, 'launch:1', 'read')
                    ).toMatchObject({ reinstalled: true, read: [true] });
                });

                it('reads the flag from the file when defaults read empty', () => {
                    expect(
                        run(false, withReinstallFlag, 'launch:1', 'read')
                    ).toMatchObject({ reinstalled: false, read: [true] });
                });

                it('reads no flag when neither has it', () => {
                    expect(
                        run(true, withFlag, 'launch:1', 'read')
                    ).toMatchObject({ read: [false] });
                    expect(
                        run(false, missing, 'launch:1', 'read')
                    ).toMatchObject({ read: [false] });
                });
            });

            it('never runs after a launch with protected data', () => {
                expect(
                    run(false, missing, 'launch:1', 'unlock', 'active:1')
                ).toEqual({
                    checks: 1,
                    pending: false,
                    deleted: 5,
                    flag: true,
                    reinstalled: false
                });
            });
        });
    }
);

// The harness runs the deferred logic but not its UIKit wiring, so pin
// that in the source. These need no compiler and run everywhere.
describe('AppDelegate deferred keychain check wiring', () => {
    const source = fs.readFileSync(APP_DELEGATE, 'utf8');
    const method = (signature: string) => {
        const start = source.indexOf(signature);
        expect(start).toBeGreaterThanOrEqual(0);
        return source.slice(start, source.indexOf('\n}\n', start));
    };

    it('passes the launch protected-data state and defers when it is missing', () => {
        const launch = method(
            '- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:'
        );

        // Local items are read at launch, before the check that may defer
        expect(launch).toContain(
            '_localKeychainItemsAtLaunch = ReadLocalKeychainItems();'
        );
        expect(launch).toContain(
            '_keychainCheckPending = !ClearKeychainIfNecessary(application.isProtectedDataAvailable, StandardDefaultsPath(), _localKeychainItemsAtLaunch);'
        );
        // Retried on becoming active, not only on the protected-data callback
        const pending = launch.slice(
            launch.indexOf('if (_keychainCheckPending)')
        );
        expect(pending).toContain('UIApplicationDidBecomeActiveNotification');
        expect(pending).toContain('@selector(runPendingKeychainCheck)');
    });

    it('hands the pending state and current protected-data state to the helper', () => {
        const run = method('- (void)runPendingKeychainCheck');

        expect(run).toContain(
            'RunPendingKeychainCheck(&_keychainCheckPending,'
        );
        expect(run).toContain(
            '[UIApplication sharedApplication].isProtectedDataAvailable'
        );
        expect(run).toContain('_localKeychainItemsAtLaunch');
        expect(run).toContain('removeObserver:self');
        // Releases keychainSurvivedReinstall calls waiting in ZeusSecureStorage.m
        expect(run).toContain(
            'postNotificationName:kFirstRunKeychainCheckDidRunNotification'
        );
    });

    it('exposes the pending state and notification name ZeusSecureStorage.m waits on', () => {
        expect(source).toContain(
            'kFirstRunKeychainCheckDidRunNotification = @"ZeusFirstRunKeychainCheckDidRun"'
        );
        // Pending only while the deferred check can still set the flag
        expect(method('- (BOOL)firstRunKeychainCheckPending')).toContain(
            'return ReinstallFlagPending(_keychainCheckPending, StandardDefaultsPath());'
        );

        const audit = fs.readFileSync(
            path.join(__dirname, '..', 'ZeusSecureStorage.m'),
            'utf8'
        );
        const survived = audit.slice(
            audit.indexOf('RCT_EXPORT_METHOD(keychainSurvivedReinstall:')
        );
        expect(survived).toContain('@"firstRunKeychainCheckPending"');
        // The answer comes from AppDelegate, which also reads the file
        expect(method('- (BOOL)keychainSurvivedReinstallFlag')).toContain(
            'return KeychainSurvivedReinstall(StandardDefaultsPath());'
        );
        expect(audit).toContain('@"keychainSurvivedReinstallFlag"');
        expect(
            survived.match(/resolve\(SurvivedReinstall\(delegate\)\)/g)
        ).toHaveLength(2);
        expect(survived).toContain('@"ZeusFirstRunKeychainCheckDidRun"');
    });

    it('also runs the pending check when protected data becomes available', () => {
        expect(
            method('- (void)applicationProtectedDataDidBecomeAvailable:')
        ).toContain('[self runPendingKeychainCheck];');
    });
});
