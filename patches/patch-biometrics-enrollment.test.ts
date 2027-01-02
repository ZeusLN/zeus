import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

// The patches are plain ESM run by node at postinstall, so drive them through
// a node child process instead of Jest's transform. Each run works on copies
// of the 3.0.1 excerpts laid out where the patch expects node_modules.

const IOS_FIXTURE = path.join(
    __dirname,
    'fixtures',
    'ReactNativeBiometrics-3.0.1-excerpt.m'
);
const ANDROID_FIXTURE = path.join(
    __dirname,
    'fixtures',
    'ReactNativeBiometrics-3.0.1-excerpt.java'
);
const IOS_REL = 'node_modules/react-native-biometrics/ios';
const ANDROID_REL =
    'node_modules/react-native-biometrics/android/src/main/java/com/rnbiometrics';
const DOMAIN_MARKER = '// ZEUS PATCH: biometric-domain-state';

const patchUrl = pathToFileURL(
    path.join(__dirname, 'patch-biometrics-enrollment.mjs')
).href;

const roots: string[] = [];

const makeTree = (
    iosSource = fs.readFileSync(IOS_FIXTURE, 'utf8'),
    androidSource = fs.readFileSync(ANDROID_FIXTURE, 'utf8')
) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'biometrics-patch-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, IOS_REL), { recursive: true });
    fs.mkdirSync(path.join(root, ANDROID_REL), { recursive: true });
    fs.writeFileSync(
        path.join(root, IOS_REL, 'ReactNativeBiometrics.m'),
        iosSource
    );
    fs.writeFileSync(
        path.join(root, ANDROID_REL, 'ReactNativeBiometrics.java'),
        androidSource
    );
    return root;
};

const readIos = (root: string) =>
    fs.readFileSync(
        path.join(root, IOS_REL, 'ReactNativeBiometrics.m'),
        'utf8'
    );

const readAndroid = (root: string) =>
    fs.readFileSync(
        path.join(root, ANDROID_REL, 'ReactNativeBiometrics.java'),
        'utf8'
    );

const run = (root: string) =>
    execFileSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            `const m = await import(${JSON.stringify(
                patchUrl
            )}); m.patchBiometricsEnrollment();`
        ],
        { cwd: root, encoding: 'utf8', stdio: 'pipe' }
    );

describe('patch-biometrics-enrollment', () => {
    afterAll(() => {
        roots.forEach((root) =>
            fs.rmSync(root, { recursive: true, force: true })
        );
    });

    it('patches iOS and Android enrollment binding, cancel handling, and domain state', () => {
        const root = makeTree();
        run(root);

        const ios = readIos(root);
        expect(ios).toContain('kSecAccessControlBiometryCurrentSet');
        expect(ios).not.toContain('kSecAccessControlBiometryAny');
        expect(ios).toContain(DOMAIN_MARKER);
        expect(ios).toContain('[self saveBiometricDomainState];');
        expect(ios).toContain('[self deleteBiometricDomainState];');
        expect(ios).toContain('if ([self isBiometricDomainStateChanged])');
        expect(ios).toContain(
            'reject(@"key_invalidated", @"Biometric key permanently invalidated", nil);'
        );
        expect(ios).toContain('} else if (status == errSecUserCanceled) {');

        const android = readAndroid(root);
        expect(android).toContain('.setInvalidatedByBiometricEnrollment(true)');
        expect(android).toContain(
            'catch (android.security.keystore.KeyPermanentlyInvalidatedException e)'
        );
        expect(android).toContain(
            'promise.reject("key_invalidated", "Biometric key permanently invalidated")'
        );
    });

    it('is idempotent', () => {
        const root = makeTree();
        run(root);
        const iosOnce = readIos(root);
        const androidOnce = readAndroid(root);

        const output = run(root);
        expect(readIos(root)).toBe(iosOnce);
        expect(readAndroid(root)).toBe(androidOnce);
        expect(output).toContain('already patched, skipping');
        expect(iosOnce.split(DOMAIN_MARKER)).toHaveLength(2);
    });

    it('fails postinstall when ReactNativeBiometrics.m is missing', () => {
        const root = makeTree();
        fs.unlinkSync(path.join(root, IOS_REL, 'ReactNativeBiometrics.m'));

        expect(() => run(root)).toThrow(/ReactNativeBiometrics\.m not found/);
    });

    it('fails postinstall when an expected anchor no longer matches', () => {
        const root = makeTree(
            fs
                .readFileSync(IOS_FIXTURE, 'utf8')
                .replace(
                    'kSecAccessControlBiometryAny',
                    'kSecAccessControlDevicePasscode'
                )
        );

        expect(() => run(root)).toThrow(
            /createKeys access control does not match/
        );
    });
});

// Compiles the patched iOS domain-state helpers and createSignature/deleteKeys
// against fake LAContext and Security calls so every iOS 15+ enrollment-change,
// lockout, backgrounding, and cancel path is executed, not just regex-matched.
// Needs clang and the macOS SDK, so it is skipped on Linux CI runners.
const hasClang = (() => {
    if (process.platform !== 'darwin') return false;
    try {
        execFileSync('xcrun', ['--find', 'clang'], { stdio: 'pipe' });
        return true;
    } catch {
        return false;
    }
})();

const HARNESS = (
    helpers: string,
    createSigBlock: string
) => `#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>

typedef void (^RCTPromiseResolveBlock)(id result);
typedef void (^RCTPromiseRejectBlock)(NSString *code, NSString *message, NSError *error);

static NSData *gStoredDomainState = nil;
static NSData *gCurrentDomainState = nil;
static NSInteger gLaErrorCode = 0;
static OSStatus gKeyLookupStatus = errSecSuccess;
static BOOL gKeyLookupCalled = NO;
static BOOL gDomainStateDeleted = NO;
static NSString *gStoredAccessible = nil;

@interface FakeLAContext : NSObject
@property (nonatomic, strong, nullable) NSData *evaluatedPolicyDomainState;
- (BOOL)canEvaluatePolicy:(LAPolicy)policy error:(NSError * _Nullable * _Nullable)error;
@end

@implementation FakeLAContext
- (BOOL)canEvaluatePolicy:(LAPolicy)policy error:(NSError * _Nullable * _Nullable)error {
  self.evaluatedPolicyDomainState = gCurrentDomainState;
  if (gLaErrorCode != 0) {
    if (error) {
      *error = [NSError errorWithDomain:LAErrorDomain code:gLaErrorCode userInfo:nil];
    }
    return NO;
  }
  return YES;
}
@end

#define LAContext FakeLAContext

static OSStatus FakeSecItemDelete(CFDictionaryRef query) {
  NSDictionary *d = (__bridge NSDictionary *)query;
  if ([d[(id)kSecClass] isEqual:(id)kSecClassGenericPassword]) {
    gStoredDomainState = nil;
    gDomainStateDeleted = YES;
  }
  return errSecSuccess;
}

static OSStatus FakeSecItemAdd(CFDictionaryRef attrs, CFTypeRef *result) {
  NSDictionary *d = (__bridge NSDictionary *)attrs;
  if ([d[(id)kSecClass] isEqual:(id)kSecClassGenericPassword]) {
    gStoredDomainState = d[(id)kSecValueData];
    gStoredAccessible = d[(id)kSecAttrAccessible];
  }
  return errSecSuccess;
}

static OSStatus FakeSecItemCopyMatching(CFDictionaryRef query, CFTypeRef *result) {
  NSDictionary *d = (__bridge NSDictionary *)query;
  if ([d[(id)kSecClass] isEqual:(id)kSecClassGenericPassword]) {
    if (gStoredDomainState != nil) {
      if (result) *result = CFBridgingRetain(gStoredDomainState);
      return errSecSuccess;
    }
    return errSecItemNotFound;
  }
  gKeyLookupCalled = YES;
  if (result) *result = NULL;
  return gKeyLookupStatus;
}

CF_IMPLICIT_BRIDGING_ENABLED
static CFDataRef FakeSecKeyCreateSignature(SecKeyRef key, SecKeyAlgorithm alg, CFDataRef data, CFErrorRef *error) {
  NSData *sig = [@"fake-sig" dataUsingEncoding:NSUTF8StringEncoding];
  return CFBridgingRetain(sig);
}
CF_IMPLICIT_BRIDGING_DISABLED

#define SecItemDelete FakeSecItemDelete
#define SecItemAdd FakeSecItemAdd
#define SecItemCopyMatching FakeSecItemCopyMatching
#define SecKeyCreateSignature FakeSecKeyCreateSignature

@interface RCTConvert : NSObject
+ (NSString *)NSString:(id)json;
@end
@implementation RCTConvert
+ (NSString *)NSString:(id)json { return (NSString *)json; }
@end

@interface Harness : NSObject
@end

@implementation Harness

- (NSString *)keychainErrorToString:(OSStatus)error {
  if (error == errSecAuthFailed) return @"error item authentication failed";
  if (error == errSecItemNotFound) return @"error item not found";
  return [NSString stringWithFormat:@"%ld", (long)error];
}

${helpers}

- (void)runCreateSignature:(NSDictionary *)params
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject {
${createSigBlock}
}

@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    // argv: <savedState or -> <currentState or -> <laErrorCode> <keyLookupStatus>
    gStoredDomainState = strcmp(argv[1], "-") == 0 ? nil : [@(argv[1]) dataUsingEncoding:NSUTF8StringEncoding];
    gCurrentDomainState = strcmp(argv[2], "-") == 0 ? nil : [@(argv[2]) dataUsingEncoding:NSUTF8StringEncoding];
    gLaErrorCode = atoi(argv[3]);
    gKeyLookupStatus = (OSStatus)atoi(argv[4]);

    Harness *h = [Harness new];
    if (argc > 5 && strcmp(argv[5], "save_first") == 0) {
      [h saveBiometricDomainState];
      if (argc > 6) {
        gCurrentDomainState = strcmp(argv[6], "-") == 0 ? nil : [@(argv[6]) dataUsingEncoding:NSUTF8StringEncoding];
      }
    } else if (argc > 5 && strcmp(argv[5], "delete_key") == 0) {
      [h deleteBiometricKey];
    }

    __block NSString *outcome = @"none";
    __block NSString *rejectCode = @"";
    __block BOOL resolvedSuccess = NO;

    [h runCreateSignature:@{@"promptMessage": @"Unlock", @"payload": @"zeus"}
                 resolver:^(id res) {
                   outcome = @"resolved";
                   resolvedSuccess = [res[@"success"] boolValue];
                 }
                 rejecter:^(NSString *code, NSString *message, NSError *error) {
                   outcome = @"rejected";
                   rejectCode = code;
                 }];

    NSDictionary *report = @{
      @"outcome": outcome,
      @"rejectCode": rejectCode,
      @"resolvedSuccess": @(resolvedSuccess),
      @"keyLookupCalled": @(gKeyLookupCalled),
      @"domainStateDeleted": @(gDomainStateDeleted),
      @"storedAccessible": gStoredAccessible ?: [NSNull null]
    };
    NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
    printf("%s\\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
  }
  return 0;
}
`;

(hasClang ? describe : describe.skip)(
    'generated iOS domain-state check (compiled, macOS only)',
    () => {
        let dir: string;
        let binary: string;

        beforeAll(() => {
            const root = makeTree();
            run(root);
            const patched = readIos(root);

            const helperStart = patched.indexOf(DOMAIN_MARKER);
            expect(helperStart).toBeGreaterThanOrEqual(0);
            const helpers = patched.slice(helperStart);

            // Extract the body inside dispatch_async(...) of createSignature
            const sigStart = patched.indexOf(
                'RCT_EXPORT_METHOD(createSignature:'
            );
            const asyncStart = patched.indexOf('^{', sigStart) + 2;
            const asyncEnd = patched.indexOf('  });', asyncStart);
            expect(sigStart).toBeGreaterThanOrEqual(0);
            expect(asyncEnd).toBeGreaterThan(asyncStart);
            const createSigBlock = patched.slice(asyncStart, asyncEnd);

            dir = fs.mkdtempSync(
                path.join(os.tmpdir(), 'biometrics-domain-state-')
            );
            const source = path.join(dir, 'harness.m');
            binary = path.join(dir, 'harness');
            fs.writeFileSync(source, HARNESS(helpers, createSigBlock));
            execFileSync(
                'xcrun',
                [
                    'clang',
                    '-fobjc-arc',
                    '-framework',
                    'Foundation',
                    '-framework',
                    'LocalAuthentication',
                    '-framework',
                    'Security',
                    source,
                    '-o',
                    binary
                ],
                { stdio: 'pipe' }
            );
        }, 60000);

        afterAll(() => {
            if (dir) fs.rmSync(dir, { recursive: true, force: true });
        });

        const runCase = (
            saved: string | null,
            current: string | null,
            laErrorCode: number,
            keyLookupStatus: number,
            extra: string[] = []
        ) =>
            JSON.parse(
                execFileSync(
                    binary,
                    [
                        saved ?? '-',
                        current ?? '-',
                        String(laErrorCode),
                        String(keyLookupStatus),
                        ...extra
                    ],
                    { encoding: 'utf8' }
                )
            );

        const errSecSuccess = 0;
        const errSecAuthFailed = -25293;
        const errSecUserCanceled = -128;
        const LAErrorBiometryNotEnrolled = -7;
        const LAErrorBiometryLockout = -8;

        it('rejects with key_invalidated when enrollment changed (even if keychain returns errSecAuthFailed)', () => {
            const r = runCase('state-v1', 'state-v2', 0, errSecAuthFailed);

            expect(r.outcome).toBe('rejected');
            expect(r.rejectCode).toBe('key_invalidated');
            expect(r.keyLookupCalled).toBe(false);
        });

        it('saves domain state with device-local accessibility and detects a later change', () => {
            const r = runCase('-', 'state-v1', 0, errSecAuthFailed, [
                'save_first',
                'state-v2'
            ]);

            expect(r.storedAccessible).toBe('cku');
            expect(r.outcome).toBe('rejected');
            expect(r.rejectCode).toBe('key_invalidated');
            expect(r.keyLookupCalled).toBe(false);
        });

        it('rejects with key_invalidated when all biometrics are removed (LAErrorBiometryNotEnrolled)', () => {
            const r = runCase(
                'state-v1',
                null,
                LAErrorBiometryNotEnrolled,
                errSecAuthFailed
            );

            expect(r.outcome).toBe('rejected');
            expect(r.rejectCode).toBe('key_invalidated');
            expect(r.keyLookupCalled).toBe(false);
        });

        it('does not falsely invalidate on LAErrorBiometryLockout when current state is nil', () => {
            const r = runCase(
                'state-v1',
                null,
                LAErrorBiometryLockout,
                errSecAuthFailed
            );

            expect(r.outcome).toBe('rejected');
            expect(r.rejectCode).toBe('storage_error');
            expect(r.keyLookupCalled).toBe(true);
        });

        it('does not falsely invalidate on errSecAuthFailed (e.g. backgrounding) when domain state is unchanged', () => {
            const r = runCase('state-v1', 'state-v1', 0, errSecAuthFailed);

            expect(r.outcome).toBe('rejected');
            expect(r.rejectCode).toBe('storage_error');
            expect(r.keyLookupCalled).toBe(true);
        });

        it('resolves success=false on errSecUserCanceled during key lookup', () => {
            const r = runCase('state-v1', 'state-v1', 0, errSecUserCanceled);

            expect(r.outcome).toBe('resolved');
            expect(r.resolvedSuccess).toBe(false);
            expect(r.keyLookupCalled).toBe(true);
        });

        it('succeeds when domain state matches and key lookup succeeds', () => {
            const r = runCase('state-v1', 'state-v1', 0, errSecSuccess);

            expect(r.outcome).toBe('resolved');
            expect(r.resolvedSuccess).toBe(true);
            expect(r.keyLookupCalled).toBe(true);
        });

        it('falls through to keychain lookup when no saved domain state exists (legacy key)', () => {
            const r = runCase(null, 'state-v2', 0, errSecSuccess);

            expect(r.outcome).toBe('resolved');
            expect(r.resolvedSuccess).toBe(true);
            expect(r.keyLookupCalled).toBe(true);
        });

        it('deletes saved domain state when deleteBiometricKey runs', () => {
            const r = runCase('state-v1', 'state-v2', 0, errSecSuccess, [
                'delete_key'
            ]);

            expect(r.domainStateDeleted).toBe(true);
            expect(r.keyLookupCalled).toBe(true);
        });
    }
);
