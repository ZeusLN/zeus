import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Compiles decryptFile out of ZipUtils.m against stand-ins for the React
// Native macros, links it with the real CryptoHelper.swift, and runs it on
// files written here. Needs clang, swiftc and the macOS SDK, so it is
// skipped on the Linux CI runners.
const hasToolchain = (() => {
    if (process.platform !== 'darwin') return false;
    try {
        execFileSync('xcrun', ['--find', 'clang'], { stdio: 'pipe' });
        execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'pipe' });
        return true;
    } catch {
        return false;
    }
})();

const ZIP_UTILS = path.join(__dirname, 'ZipUtils.m');
const CRYPTO_HELPER = path.join(__dirname, 'CryptoHelper.swift');

const MAX_DECRYPT_INPUT_BYTES = 64 * 1024 * 1024;

const decryptSource = () => {
    const source = fs.readFileSync(ZIP_UTILS, 'utf8');
    const start = source.indexOf('RCT_EXPORT_METHOD(decryptFile:');
    const end = source.indexOf('#pragma mark - Encrypt (string)');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const defines = source.match(/^#define ZIP_\w+ .*$/gm) || [];
    return `${defines.join('\n')}\n\n@implementation ZipUtils\n${source.slice(
        start,
        end
    )}@end`;
};

// argv: <input path> <output path> <passphrase>. Runs decryptFile and
// prints how the promise settled and each read decryptFile made of the
// input: a bounded read through NSFileHandle with the length it asked for,
// or a whole-file read through NSData (size -1 when the file did not
// exist), with the bytes it returned. Reads that would return more than
// 64 MiB + 1 bytes are not made: they return nil, as a failed read would,
// so code that reads past the limit fails the test without allocating the
// file.
const HARNESS = (decrypt: string) => `#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#import <sys/stat.h>
#import "zeus-Swift.h"

typedef void (^RCTPromiseResolveBlock)(id result);
typedef void (^RCTPromiseRejectBlock)(NSString *code, NSString *message, NSError *error);
#define RCT_EXPORT_METHOD(method) - (void)method

#define HARNESS_READ_LIMIT (${MAX_DECRYPT_INPUT_BYTES}ULL + 1)

static NSString *gInputPath;
static NSMutableArray<NSDictionary *> *gReads;

static void RecordRead(NSDictionary *read) {
  @synchronized (gReads) {
    [gReads addObject:read];
  }
}

@implementation NSData (TrackedRead)
+ (instancetype)tracked_dataWithContentsOfFile:(NSString *)path {
  if (![path isEqualToString:gInputPath]) {
    return [self tracked_dataWithContentsOfFile:path];
  }
  struct stat st;
  long long size = stat(path.fileSystemRepresentation, &st) == 0 ? st.st_size : -1;
  RecordRead(@{ @"whole": @YES, @"size": @(size) });
  if (size > (long long)HARNESS_READ_LIMIT) return nil;
  return [self tracked_dataWithContentsOfFile:path];
}
@end

@implementation NSFileHandle (TrackedRead)
- (NSData *)tracked_readDataUpToLength:(NSUInteger)length error:(NSError **)error {
  if (length > HARNESS_READ_LIMIT) {
    RecordRead(@{ @"requested": @(length), @"returned": [NSNull null] });
    return nil;
  }
  NSData *data = [self tracked_readDataUpToLength:length error:error];
  RecordRead(@{ @"requested": @(length), @"returned": data ? @(data.length) : [NSNull null] });
  return data;
}
@end

@interface ZipUtils : NSObject
@end

${decrypt}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    gInputPath = @(argv[1]);
    gReads = [NSMutableArray array];
    method_exchangeImplementations(
        class_getClassMethod([NSData class], @selector(dataWithContentsOfFile:)),
        class_getClassMethod([NSData class], @selector(tracked_dataWithContentsOfFile:)));
    // NSFileHandle is a class cluster: wrap the read of the class a file
    // handle actually is
    Class handleClass = [[NSFileHandle fileHandleForReadingAtPath:@"/dev/null"] class];
    method_exchangeImplementations(
        class_getInstanceMethod(handleClass, @selector(readDataUpToLength:error:)),
        class_getInstanceMethod([NSFileHandle class], @selector(tracked_readDataUpToLength:error:)));

    dispatch_semaphore_t settled = dispatch_semaphore_create(0);
    __block NSDictionary *outcome = @{ @"settled": @NO };
    [[ZipUtils new] decryptFile:gInputPath
        outputPath:@(argv[2])
        passphrase:@(argv[3])
        resolver:^(id result) {
          outcome = @{ @"settled": @"resolved" };
          dispatch_semaphore_signal(settled);
        }
        rejecter:^(NSString *code, NSString *message, NSError *error) {
          outcome = @{
            @"settled": @"rejected",
            @"code": code ?: [NSNull null],
            @"message": message ?: [NSNull null]
          };
          dispatch_semaphore_signal(settled);
        }];
    dispatch_semaphore_wait(settled, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC));

    NSArray *reads;
    @synchronized (gReads) {
      reads = [gReads copy];
    }
    NSMutableDictionary *report = [outcome mutableCopy];
    report[@"reads"] = reads;
    NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
    printf("%s\\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
  }
  return 0;
}
`;

// The wire format CryptoHelper and the Android ZipUtils share:
// [0x01][16-byte salt][12-byte IV][ciphertext][16-byte GCM tag], with the
// key from PBKDF2-HMAC-SHA256 (100,000 iterations)
const encrypt = (plaintext: Buffer, passphrase: string) => {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.pbkdf2Sync(passphrase, salt, 100000, 32, 'sha256');
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([
        cipher.update(plaintext),
        cipher.final()
    ]);
    return Buffer.concat([
        Buffer.from([1]),
        salt,
        iv,
        ciphertext,
        cipher.getAuthTag()
    ]);
};

(hasToolchain ? describe : describe.skip)(
    'ZipUtils decryptFile (compiled, macOS only)',
    () => {
        let dir: string;
        let binary: string;

        beforeAll(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-decrypt-'));
            const source = path.join(dir, 'harness.m');
            const harnessObject = path.join(dir, 'harness.o');
            const cryptoObject = path.join(dir, 'CryptoHelper.o');
            binary = path.join(dir, 'harness');
            // The app target's generated header includes internal @objc
            // classes, so the same is asked for here
            execFileSync(
                'xcrun',
                [
                    'swiftc',
                    '-parse-as-library',
                    '-module-name',
                    'zeus',
                    '-emit-objc-header-path',
                    path.join(dir, 'zeus-Swift.h'),
                    '-emit-clang-header-min-access',
                    'internal',
                    '-c',
                    CRYPTO_HELPER,
                    '-o',
                    cryptoObject
                ],
                { stdio: 'pipe' }
            );
            fs.writeFileSync(source, HARNESS(decryptSource()));
            execFileSync(
                'xcrun',
                [
                    'clang',
                    '-fobjc-arc',
                    '-fmodules',
                    '-c',
                    source,
                    '-o',
                    harnessObject
                ],
                { stdio: 'pipe' }
            );
            execFileSync(
                'xcrun',
                ['swiftc', harnessObject, cryptoObject, '-o', binary],
                { stdio: 'pipe' }
            );
        }, 120000);

        afterAll(() => {
            if (dir) fs.rmSync(dir, { recursive: true, force: true });
        });

        let runs = 0;
        const paths = () => {
            const run = runs++;
            return {
                input: path.join(dir, `input-${run}.enc`),
                output: path.join(dir, `output-${run}`)
            };
        };

        // A file of the given size that starts with the supported version
        // byte, with the rest left as a hole, so it takes no disk space
        const writeSparse = (file: string, size: number) => {
            const fd = fs.openSync(file, 'w');
            try {
                fs.writeSync(fd, Buffer.from([1]));
                fs.ftruncateSync(fd, size);
            } finally {
                fs.closeSync(fd);
            }
        };

        const run = (input: string, output: string, passphrase: string) => {
            const report = JSON.parse(
                execFileSync(binary, [input, output, passphrase], {
                    encoding: 'utf8'
                })
            );
            return { ...report, wroteOutput: fs.existsSync(output) };
        };

        // One read that asks for one byte over the limit, whatever the size
        const boundedRead = (returned: number) => ({
            requested: MAX_DECRYPT_INPUT_BYTES + 1,
            returned
        });

        // Rejected after reading no more than one byte over the limit
        const tooLarge = {
            settled: 'rejected',
            code: 'ERR_DECRYPT',
            message: 'File too large to be a valid encrypted backup',
            reads: [boundedRead(MAX_DECRYPT_INPUT_BYTES + 1)],
            wroteOutput: false
        };

        it('decrypts a backup', () => {
            const { input, output } = paths();
            const plaintext = Buffer.from(
                JSON.stringify({ nodes: [{ implementation: 'lndhub' }] })
            );
            const encrypted = encrypt(plaintext, 'seed words');
            fs.writeFileSync(input, encrypted);

            const result = run(input, output, 'seed words');

            expect(result.settled).toBe('resolved');
            expect(result.reads).toEqual([boundedRead(encrypted.length)]);
            expect(fs.readFileSync(output).equals(plaintext)).toBe(true);
        });

        it('rejects a wrong passphrase without writing the output', () => {
            const { input, output } = paths();
            fs.writeFileSync(
                input,
                encrypt(Buffer.from('channel backup'), 'seed words')
            );

            expect(run(input, output, 'other words')).toMatchObject({
                settled: 'rejected',
                code: 'ERR_DECRYPT',
                message: 'Decryption failed. Incorrect seed or corrupted file.',
                wroteOutput: false
            });
        });

        it('rejects a missing file with the same message as before', () => {
            const { input, output } = paths();

            expect(run(input, output, 'seed words')).toMatchObject({
                settled: 'rejected',
                code: 'ERR_DECRYPT',
                message: `Input file does not exist: ${input}`,
                wroteOutput: false
            });
        });

        it('rejects a directory with the same message as before', () => {
            const { input, output } = paths();
            fs.mkdirSync(input);

            expect(run(input, output, 'seed words')).toMatchObject({
                settled: 'rejected',
                code: 'ERR_DECRYPT',
                message: `Input file does not exist: ${input}`,
                wroteOutput: false
            });
        });

        // Android rejects only files over the limit, so 64 MiB itself is
        // read. It is not a valid backup, so GCM rejects it.
        it('reads a file of exactly 64 MiB', () => {
            const { input, output } = paths();
            writeSparse(input, MAX_DECRYPT_INPUT_BYTES);

            expect(run(input, output, 'seed words')).toEqual({
                settled: 'rejected',
                code: 'ERR_DECRYPT',
                message: 'Decryption failed. Incorrect seed or corrupted file.',
                reads: [boundedRead(MAX_DECRYPT_INPUT_BYTES)],
                wroteOutput: false
            });
        });

        it('rejects a file one byte over 64 MiB after a bounded read', () => {
            const { input, output } = paths();
            writeSparse(input, MAX_DECRYPT_INPUT_BYTES + 1);

            expect(run(input, output, 'seed words')).toEqual(tooLarge);
        });

        // The size of the Loupe LUP-34275 fixture
        it('rejects an 8 GiB file after a bounded read', () => {
            const { input, output } = paths();
            writeSparse(input, 8 * 1024 * 1024 * 1024);

            expect(run(input, output, 'seed words')).toEqual(tooLarge);
        });

        // The open follows the link, so the bound applies to the target
        it('rejects a symlink to a file over 64 MiB after a bounded read', () => {
            const { input, output } = paths();
            const target = `${input}.target`;
            writeSparse(target, MAX_DECRYPT_INPUT_BYTES + 1);
            fs.symlinkSync(target, input);

            expect(run(input, output, 'seed words')).toEqual(tooLarge);
        });
    }
);
