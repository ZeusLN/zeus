import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

// Compiles extractZipAtPath:toDirectory: out of ZipUtils.m with malloc
// swapped for a wrapper that records every buffer size requested, and runs
// it on zip archives built here. Needs clang and the macOS SDK, so it is
// skipped on the Linux CI runners.
const hasClang = (() => {
    if (process.platform !== 'darwin') return false;
    try {
        execFileSync('xcrun', ['--find', 'clang'], { stdio: 'pipe' });
        return true;
    } catch {
        return false;
    }
})();

const ZIP_UTILS = path.join(__dirname, 'ZipUtils.m');

const extractSource = () => {
    const source = fs.readFileSync(ZIP_UTILS, 'utf8');
    const readersStart = source.indexOf('static uint16_t ZipRead16');
    const readersEnd = source.indexOf('RCT_EXPORT_METHOD(unzipFile:');
    const start = source.indexOf('+ (NSString *)extractZipAtPath:');
    const end = source.indexOf('#pragma mark - Encrypt');
    expect(readersStart).toBeGreaterThanOrEqual(0);
    expect(readersEnd).toBeGreaterThan(readersStart);
    expect(start).toBeGreaterThan(readersEnd);
    expect(end).toBeGreaterThan(start);
    const defines = source.match(/^#define ZIP_\w+ .*$/gm) || [];
    return {
        readers: `${defines.join('\n')}\n\n${source.slice(
            readersStart,
            readersEnd
        )}`,
        extract: source.slice(start, end)
    };
};

// Buffers past this size are not allocated: the harness reports the request
// and exits, so code that trusts the declared size fails the test instead of
// asking for gigabytes
const HARNESS_ALLOCATION_LIMIT = 256 * 1024 * 1024;

const HARNESS = ({
    readers,
    extract
}: {
    readers: string;
    extract: string;
}) => `#import <Foundation/Foundation.h>
#import <zlib.h>

static size_t gMaxMalloc;

static void *TrackedMalloc(size_t size) {
  if (size > gMaxMalloc) gMaxMalloc = size;
  if (size > ${HARNESS_ALLOCATION_LIMIT}) {
    printf("{\\"tooLarge\\":%zu}\\n", size);
    exit(0);
  }
  return malloc(size);
}

#define malloc(size) TrackedMalloc(size)

${readers}

@interface Extractor : NSObject
+ (NSString *)extractZipAtPath:(NSString *)zipPath toDirectory:(NSString *)destDirPath;
@end
@implementation Extractor
${extract}
@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    // argv: <zip path> <destination directory>
    NSString *error = [Extractor extractZipAtPath:@(argv[1]) toDirectory:@(argv[2])];
    NSDictionary *report = @{
      @"error": error ?: [NSNull null],
      @"maxMalloc": @(gMaxMalloc)
    };
    NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
    printf("%s\\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
  }
  return 0;
}
`;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

const crc32 = (data: Buffer) => {
    let crc = 0xffffffff;
    for (const byte of data) {
        crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
};

interface Entry {
    name: string;
    // Bytes stored in the archive, already deflated
    data: Buffer;
    crc: number;
    uncompressedSize: number;
}

// One deflated entry per file, no data descriptors, sizes in both headers
const buildZip = (entries: Entry[]) => {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(entry.crc, 14);
        local.writeUInt32LE(entry.data.length, 18);
        local.writeUInt32LE(entry.uncompressedSize, 22);
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, entry.data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(entry.crc, 16);
        central.writeUInt32LE(entry.data.length, 20);
        central.writeUInt32LE(entry.uncompressedSize, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, name);

        offset += local.length + name.length + entry.data.length;
    }
    const centralDirectory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralDirectory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, centralDirectory, end]);
};

(hasClang ? describe : describe.skip)(
    'ZipUtils extractZipAtPath (compiled, macOS only)',
    () => {
        let dir: string;
        let binary: string;

        beforeAll(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-extract-'));
            const source = path.join(dir, 'harness.m');
            binary = path.join(dir, 'harness');
            fs.writeFileSync(source, HARNESS(extractSource()));
            execFileSync(
                'xcrun',
                [
                    'clang',
                    '-fobjc-arc',
                    '-framework',
                    'Foundation',
                    '-lz',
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

        let runs = 0;
        const run = (entry: Entry) => {
            const zipPath = path.join(dir, `input-${runs}.zip`);
            const destDir = path.join(dir, `output-${runs}`);
            runs++;
            fs.writeFileSync(zipPath, buildZip([entry]));
            const report = JSON.parse(
                execFileSync(binary, [zipPath, destDir], { encoding: 'utf8' })
            );
            const files = fs.existsSync(destDir) ? fs.readdirSync(destDir) : [];
            const output = files.includes(entry.name)
                ? fs.readFileSync(path.join(destDir, entry.name))
                : null;
            return { ...report, files, output };
        };

        // Compressible text with some random bytes mixed in
        const sample = Buffer.concat(
            Array.from({ length: 64 }, (_, i) =>
                Buffer.concat([
                    Buffer.from(`channel ${i} `.repeat(1000)),
                    Buffer.from(
                        Array.from({ length: 512 }, (_, j) => (i * j) % 251)
                    )
                ])
            )
        );
        const deflated = zlib.deflateRawSync(sample);
        const empty = zlib.deflateRawSync(Buffer.alloc(0));
        const sampleEntry = (overrides: Partial<Entry>): Entry => ({
            name: 'channel.db',
            data: deflated,
            crc: crc32(sample),
            uncompressedSize: sample.length,
            ...overrides
        });

        it('extracts an entry to its declared size', () => {
            const result = run(sampleEntry({}));
            expect(result.error).toBeNull();
            expect(result.output.equals(sample)).toBe(true);
            expect(result.maxMalloc).toBeLessThanOrEqual(65536);
        });

        it('extracts an empty entry', () => {
            const result = run(
                sampleEntry({ data: empty, crc: 0, uncompressedSize: 0 })
            );
            expect(result.error).toBeNull();
            expect(result.output.length).toBe(0);
        });

        it('extracts multiple disjoint entries', () => {
            const second = Buffer.from('second backup file contents');
            const zipPath = path.join(dir, `multi-${runs}.zip`);
            const destDir = path.join(dir, `multi-${runs++}`);
            fs.writeFileSync(
                zipPath,
                buildZip([
                    sampleEntry({ name: 'channel.db' }),
                    {
                        name: 'sphinxreplay.db',
                        data: zlib.deflateRawSync(second),
                        crc: crc32(second),
                        uncompressedSize: second.length
                    }
                ])
            );
            const report = JSON.parse(
                execFileSync(binary, [zipPath, destDir], { encoding: 'utf8' })
            );
            expect(report.error).toBeNull();
            expect(
                fs.readFileSync(path.join(destDir, 'channel.db')).equals(sample)
            ).toBe(true);
            expect(
                fs
                    .readFileSync(path.join(destDir, 'sphinxreplay.db'))
                    .equals(second)
            ).toBe(true);
        });

        it('rejects overlapping entries below the entry-count cap', () => {
            // Empty DEFLATE stored blocks: about 1 MB of input, zero output.
            const data = Buffer.alloc(1000005);
            const block = Buffer.from([0, 0, 0, 0xff, 0xff]);
            for (let offset = 0; offset < data.length; offset += block.length) {
                block.copy(data, offset);
            }
            data[data.length - block.length] = 1;
            expect(zlib.inflateRawSync(data).length).toBe(0);

            const original = buildZip([
                sampleEntry({ data, crc: 0, uncompressedSize: 0 })
            ]);
            const end = Buffer.from(original.subarray(-22));
            const cdOffset = end.readUInt32LE(16);
            const central = original.subarray(cdOffset, original.length - 22);
            // Two central entries pointing to the same local header at 0:
            // stays well under the 64-entry cap, so compressedTotal must catch it.
            const count = 2;
            end.writeUInt16LE(count, 8);
            end.writeUInt16LE(count, 10);
            end.writeUInt32LE(count * central.length, 12);
            const archive = Buffer.concat([
                original.subarray(0, cdOffset),
                ...Array.from({ length: count }, () => central),
                end
            ]);
            const zipPath = path.join(dir, `overlap-two-${runs}.zip`);
            const destDir = path.join(dir, `overlap-two-${runs++}`);
            fs.writeFileSync(zipPath, archive);
            const report = JSON.parse(
                execFileSync(binary, [zipPath, destDir], {
                    encoding: 'utf8',
                    timeout: 10000
                })
            );

            expect(report.error).toMatch(
                /compressed data exceeds archive size/
            );
            expect(
                fs.existsSync(destDir) ? fs.readdirSync(destDir) : []
            ).toEqual([]);
        });

        it('rejects entries that repeatedly inflate the same compressed range', () => {
            // 200,001 empty DEFLATE stored blocks: about 1 MB of input,
            // zero output. Only the last block has BFINAL set.
            const data = Buffer.alloc(1000005);
            const block = Buffer.from([0, 0, 0, 0xff, 0xff]);
            for (let offset = 0; offset < data.length; offset += block.length) {
                block.copy(data, offset);
            }
            data[data.length - block.length] = 1;
            expect(zlib.inflateRawSync(data).length).toBe(0);

            const original = buildZip([
                sampleEntry({ data, crc: 0, uncompressedSize: 0 })
            ]);
            const end = Buffer.from(original.subarray(-22));
            const cdOffset = end.readUInt32LE(16);
            const central = original.subarray(cdOffset, original.length - 22);
            const count = 65;
            end.writeUInt16LE(count, 8);
            end.writeUInt16LE(count, 10);
            end.writeUInt32LE(count * central.length, 12);
            const archive = Buffer.concat([
                original.subarray(0, cdOffset),
                ...Array.from({ length: count }, () => central),
                end
            ]);
            const zipPath = path.join(dir, `overlap-${runs}.zip`);
            const destDir = path.join(dir, `overlap-${runs++}`);
            fs.writeFileSync(zipPath, archive);
            const report = JSON.parse(
                execFileSync(binary, [zipPath, destDir], {
                    encoding: 'utf8',
                    timeout: 10000
                })
            );

            expect(report.error).toEqual(expect.any(String));
            expect(
                fs.existsSync(destDir) ? fs.readdirSync(destDir) : []
            ).toEqual([]);
        });

        it('rejects archives with more than 64 zero-byte entries', () => {
            const entries = Array.from({ length: 65 }, (_, i) =>
                sampleEntry({
                    name: `empty-${i}.db`,
                    data: empty,
                    crc: 0,
                    uncompressedSize: 0
                })
            );
            const zipPath = path.join(dir, `many-${runs}.zip`);
            const destDir = path.join(dir, `many-${runs++}`);
            fs.writeFileSync(zipPath, buildZip(entries));
            const report = JSON.parse(
                execFileSync(binary, [zipPath, destDir], {
                    encoding: 'utf8',
                    timeout: 10000
                })
            );

            expect(report.error).toMatch(/more than 64 entries/);
            expect(
                fs.existsSync(destDir) ? fs.readdirSync(destDir) : []
            ).toEqual([]);
        });

        // The Loupe LUP-31171 fixture's entry: a two-byte empty stream
        // declaring 0xfffffffe bytes
        it('rejects a forged size without allocating it', () => {
            const result = run(
                sampleEntry({ data: empty, uncompressedSize: 0xfffffffe })
            );
            expect(result.tooLarge).toBeUndefined();
            expect(result.error).toMatch(/Size mismatch/);
            expect(result.maxMalloc).toBeLessThanOrEqual(65536);
            expect(result.files).toEqual([]);
        });

        it('rejects a smaller forged size without allocating it', () => {
            const result = run(
                sampleEntry({ data: empty, uncompressedSize: 0x7fffffff })
            );
            expect(result.tooLarge).toBeUndefined();
            expect(result.error).toMatch(/Size mismatch/);
            expect(result.maxMalloc).toBeLessThanOrEqual(65536);
            expect(result.files).toEqual([]);
        });

        it('stops an entry that inflates past its declared size', () => {
            const result = run(sampleEntry({ uncompressedSize: 100000 }));
            expect(result.error).toMatch(/Size mismatch/);
            expect(result.maxMalloc).toBeLessThanOrEqual(65536);
            expect(result.files).toEqual([]);
        });

        it('rejects an entry that inflates to less than its declared size', () => {
            const result = run(
                sampleEntry({ uncompressedSize: sample.length + 1 })
            );
            expect(result.error).toMatch(/Size mismatch/);
            expect(result.files).toEqual([]);
        });

        it('rejects a truncated stream', () => {
            const result = run(
                sampleEntry({
                    data: deflated.subarray(0, deflated.length >> 1)
                })
            );
            expect(result.error).toMatch(/Failed to decompress/);
            expect(result.files).toEqual([]);
        });

        it('rejects a non-empty declared size with no data', () => {
            const result = run(
                sampleEntry({ data: Buffer.alloc(0), uncompressedSize: 10 })
            );
            expect(result.error).not.toBeNull();
            expect(result.files).toEqual([]);
        });
    }
);

describe('ZipUtils extractZipAtPath bounds (source scan)', () => {
    const source = fs.readFileSync(ZIP_UTILS, 'utf8');

    it('caps the entry count at 64 before looping', () => {
        expect(source).toContain('#define ZIP_MAX_UNZIP_ENTRIES 64');
        const check = source.indexOf('if (entryCount > ZIP_MAX_UNZIP_ENTRIES)');
        const loop = source.indexOf('for (uint16_t index = 0;');
        expect(check).toBeGreaterThan(-1);
        expect(check).toBeLessThan(loop);
    });

    it('bounds aggregate compressed input to cdOffset before inflating', () => {
        const check = source.indexOf(
            'if (compSize > cdOffset - compressedTotal)'
        );
        const inflate = source.indexOf('inflateInit2(&stream, -MAX_WBITS)');
        expect(check).toBeGreaterThan(-1);
        expect(check).toBeLessThan(inflate);
        expect(source).toContain('compressedTotal += compSize;');
    });
});
