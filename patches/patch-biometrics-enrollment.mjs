// Bind react-native-biometrics keys to the biometrics enrolled when they were
// created, so a fingerprint or face added later cannot unlock Zeus
//
// Zeus unlocks with createSignature(), which only succeeds if the biometric
// prompt releases the private key made by createKeys(). That check is only
// as strict as the key's access control:
//
// - iOS: createKeys() uses kSecAccessControlBiometryAny, which accepts any
//   enrolled finger or face, including one added after the key was made.
//   kSecAccessControlBiometryCurrentSet makes the key unusable once the
//   enrolled set changes. Because iOS 15+ can return errSecAuthFailed rather
//   than errSecItemNotFound for an invalidated item (and doesBiometricKeyExist
//   may still report it), we also record LAContext.evaluatedPolicyDomainState
//   when creating a biometric-only key and reject createSignature() with
//   'key_invalidated' if the enrolled domain state changed (or biometrics
//   were unenrolled) before invoking SecItemCopyMatching.
// - Android: setUserAuthenticationRequired(true) already defaults to
//   invalidating the key on new enrollment; this patch sets
//   setInvalidatedByBiometricEnrollment(true) explicitly, and makes
//   createSignature() reject with the code 'key_invalidated' when the key
//   was invalidated, so Zeus can tell that apart from other failures.
// - iOS: the Face ID / Touch ID prompt runs during the createSignature()
//   key lookup, so cancelling it fails the lookup with errSecUserCanceled
//   and upstream rejects that as a missing key. This patch resolves it as
//   { success: false }, the same result as a cancel on Android.
//
// Upstream: react-native-biometrics 3.0.1 (latest at time of writing).
//
// This patch is security-load-bearing: if an expected pattern is missing
// (e.g. after a dependency bump), it THROWS so postinstall fails loudly
// instead of shipping keys that accept newly enrolled biometrics.

import fs from 'fs';

const IOS_PATH =
    './node_modules/react-native-biometrics/ios/ReactNativeBiometrics.m';
const ANDROID_PATH =
    './node_modules/react-native-biometrics/android/src/main/java/com/rnbiometrics/ReactNativeBiometrics.java';

const PATCHES = [
    {
        path: IOS_PATH,
        name: 'createKeys access control',
        buggy: `SecAccessControlCreateFlags secCreateFlag = kSecAccessControlBiometryAny;`,
        fixed: `SecAccessControlCreateFlags secCreateFlag = kSecAccessControlBiometryCurrentSet;`
    },
    {
        path: IOS_PATH,
        name: 'createKeys save domain state',
        buggy: `    if(privateKey != nil) {
      id publicKey = CFBridgingRelease(SecKeyCopyPublicKey((SecKeyRef)privateKey));`,
        fixed: `    if(privateKey != nil) {
      if (allowDeviceCredentials != TRUE) {
        [self saveBiometricDomainState];
      }
      id publicKey = CFBridgingRelease(SecKeyCopyPublicKey((SecKeyRef)privateKey));`
    },
    {
        path: IOS_PATH,
        name: 'deleteKeys clean up domain state',
        buggy: `    } else {
        NSDictionary *result = @{
          @"keysDeleted": @(NO),
        };
        resolve(result);
    }`,
        fixed: `    } else {
        [self deleteBiometricDomainState];
        NSDictionary *result = @{
          @"keysDeleted": @(NO),
        };
        resolve(result);
    }`
    },
    {
        path: IOS_PATH,
        name: 'createSignature check domain state',
        buggy: `RCT_EXPORT_METHOD(createSignature: (NSDictionary *)params resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
    NSString *promptMessage = [RCTConvert NSString:params[@"promptMessage"]];`,
        fixed: `RCT_EXPORT_METHOD(createSignature: (NSDictionary *)params resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
    if ([self isBiometricDomainStateChanged]) {
      reject(@"key_invalidated", @"Biometric key permanently invalidated", nil);
      return;
    }
    NSString *promptMessage = [RCTConvert NSString:params[@"promptMessage"]];`
    },
    {
        path: IOS_PATH,
        name: 'createSignature cancel during key lookup',
        buggy: `    } else {
      NSString *message = [NSString stringWithFormat:@"Key not found: %@",[self keychainErrorToString:status]];
      reject(@"storage_error", message, nil);
    }`,
        fixed: `    } else if (status == errSecUserCanceled) {
      NSDictionary *result = @{
        @"success": @(NO),
        @"error": @"User cancellation"
      };
      resolve(result);
    } else {
      NSString *message = [NSString stringWithFormat:@"Key not found: %@",[self keychainErrorToString:status]];
      reject(@"storage_error", message, nil);
    }`
    },
    {
        path: IOS_PATH,
        name: 'deleteBiometricKey clean up domain state',
        buggy: `  OSStatus status = SecItemDelete((__bridge CFDictionaryRef)deleteQuery);
  return status;
}`,
        fixed: `  OSStatus status = SecItemDelete((__bridge CFDictionaryRef)deleteQuery);
  [self deleteBiometricDomainState];
  return status;
}`
    },
    {
        path: IOS_PATH,
        name: 'domain state helpers',
        buggy: `- (NSData *) getBiometricKeyTag {`,
        fixed: `// ZEUS PATCH: biometric-domain-state
- (NSDictionary *)getBiometricDomainStateQuery {
  NSString *service = @"com.rnbiometrics.biometricKey.domainState";
  return @{
    (id)kSecClass: (id)kSecClassGenericPassword,
    (id)kSecAttrService: service,
    (id)kSecAttrAccount: service
  };
}

- (void)deleteBiometricDomainState {
  SecItemDelete((__bridge CFDictionaryRef)[self getBiometricDomainStateQuery]);
}

- (void)saveBiometricDomainState {
  [self deleteBiometricDomainState];
  LAContext *context = [[LAContext alloc] init];
  NSError *laError = nil;
  [context canEvaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics error:&laError];
  NSData *domainState = context.evaluatedPolicyDomainState;
  if (domainState == nil) {
    return;
  }
  NSMutableDictionary *addQuery = [[self getBiometricDomainStateQuery] mutableCopy];
  addQuery[(id)kSecValueData] = domainState;
  addQuery[(id)kSecAttrAccessible] = (id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
  SecItemAdd((__bridge CFDictionaryRef)addQuery, nil);
}

- (NSData *)loadBiometricDomainState {
  NSMutableDictionary *query = [[self getBiometricDomainStateQuery] mutableCopy];
  query[(id)kSecReturnData] = @YES;
  query[(id)kSecMatchLimit] = (id)kSecMatchLimitOne;
  CFTypeRef result = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
  if (status == errSecSuccess && result != NULL) {
    NSData *data = CFBridgingRelease(result);
    return [data isKindOfClass:[NSData class]] ? data : nil;
  }
  if (result != NULL) {
    CFRelease(result);
  }
  return nil;
}

- (BOOL)isBiometricDomainStateChanged {
  NSData *savedState = [self loadBiometricDomainState];
  if (savedState == nil) {
    return NO;
  }

  LAContext *context = [[LAContext alloc] init];
  NSError *laError = nil;
  [context canEvaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics error:&laError];
  NSData *currentState = context.evaluatedPolicyDomainState;

  if (currentState != nil) {
    return ![currentState isEqualToData:savedState];
  }
  return laError != nil && laError.code == LAErrorBiometryNotEnrolled;
}

- (NSData *) getBiometricKeyTag {`
    },
    {
        path: ANDROID_PATH,
        name: 'createKeys enrollment invalidation',
        buggy: `                        .setUserAuthenticationRequired(true)
                        .build();`,
        fixed: `                        .setUserAuthenticationRequired(true)
                        .setInvalidatedByBiometricEnrollment(true)
                        .build();`
    },
    {
        path: ANDROID_PATH,
        name: 'createSignature invalidated key error code',
        buggy: `                                biometricPrompt.authenticate(getPromptInfo(promptMessage, cancelButtonText, allowDeviceCredentials), cryptoObject);
                            } catch (Exception e) {`,
        fixed: `                                biometricPrompt.authenticate(getPromptInfo(promptMessage, cancelButtonText, allowDeviceCredentials), cryptoObject);
                            } catch (android.security.keystore.KeyPermanentlyInvalidatedException e) {
                                promise.reject("key_invalidated", "Biometric key permanently invalidated");
                            } catch (Exception e) {`
    }
];

export function patchBiometricsEnrollment() {
    console.log('Patching react-native-biometrics enrollment binding');

    for (const { path, name, buggy, fixed } of PATCHES) {
        if (!fs.existsSync(path)) {
            throw new Error(
                `patch-biometrics-enrollment: ${path} not found; ` +
                    'the biometric enrollment fix cannot be applied'
            );
        }

        const content = fs.readFileSync(path, 'utf8');

        if (content.includes(fixed)) {
            console.log(`  - ${name}: already patched, skipping`);
            continue;
        }

        if (!content.includes(buggy)) {
            throw new Error(
                `patch-biometrics-enrollment: ${name} does not match the ` +
                    'expected pattern. react-native-biometrics may have ' +
                    'changed; verify whether biometric keys are still bound ' +
                    'to the enrolled set and update this patch before building.'
            );
        }

        fs.writeFileSync(path, content.replace(buggy, fixed));
        console.log(`  - ${name}: patched`);
    }
}
