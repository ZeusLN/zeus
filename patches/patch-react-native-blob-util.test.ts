import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

// The patches are plain ESM run by node at postinstall, so drive them through
// a node child process instead of Jest's transform. Each run works on a copy
// of the react-native-blob-util target files laid out under node_modules.

const PKG = path.join('node_modules', 'react-native-blob-util');
const MARKER = 'ZEUS-PIN-PATCH';

const FILES = {
    config: path.join(
        PKG,
        'android/src/main/java/com/ReactNativeBlobUtil/ReactNativeBlobUtilConfig.java'
    ),
    req: path.join(
        PKG,
        'android/src/main/java/com/ReactNativeBlobUtil/ReactNativeBlobUtilReq.java'
    ),
    utils: path.join(
        PKG,
        'android/src/main/java/com/ReactNativeBlobUtil/ReactNativeBlobUtilUtils.java'
    ),
    ios: path.join(PKG, 'ios/ReactNativeBlobUtilRequest.mm'),
    types: path.join(PKG, 'index.d.ts')
} as const;

type FileKey = keyof typeof FILES;

const FIXTURES: Record<FileKey, string> = {
    config: [
        'package com.ReactNativeBlobUtil;',
        'public class ReactNativeBlobUtilConfig {',
        '    public ReadableArray binaryContentTypes = null;',
        '    ReactNativeBlobUtilConfig(ReadableMap options) {',
        '        if (options.hasKey("binaryContentTypes"))',
        '            this.binaryContentTypes = options.getArray("binaryContentTypes");',
        '    }',
        '}',
        ''
    ].join('\r\n'),
    req: [
        'package com.ReactNativeBlobUtil;',
        'public class ReactNativeBlobUtilReq {',
        '    public void run() {',
        '        try {',
        '            // use trusty SSL socket',
        '            if (this.options.trusty) {',
        '                clientBuilder = ReactNativeBlobUtilUtils.getUnsafeOkHttpClient(client);',
        '            }',
        '        } catch (Exception e) {}',
        '    }',
        '}',
        ''
    ].join('\r\n'),
    utils: [
        'package com.ReactNativeBlobUtil;',
        'public class ReactNativeBlobUtilUtils {',
        '    public static OkHttpClient.Builder getUnsafeOkHttpClient(OkHttpClient client) {',
        '        return client.newBuilder();',
        '    }',
        '}',
        ''
    ].join('\r\n'),
    ios: [
        '@implementation ReactNativeBlobUtilRequest',
        '- (void) URLSession:(NSURLSession *)session didReceiveChallenge:(NSURLAuthenticationChallenge *)challenge completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential * _Nullable credantial))completionHandler',
        '{',
        '    if ([[options valueForKey:CONFIG_TRUSTY] boolValue]) {',
        '        completionHandler(NSURLSessionAuthChallengeUseCredential, nil);',
        '        return;',
        '    }',
        '}',
        '@end',
        ''
    ].join('\r\n'),
    types: [
        'export interface ReactNativeBlobUtilConfig {',
        '    /**',
        '     * Set this property to true will allow the request create connection with server have self-signed SSL',
        '     * certification. This is not recommended to use in production.',
        '     */',
        '    trusty?: boolean;',
        '}',
        ''
    ].join('\r\n')
};

const patchUrl = pathToFileURL(
    path.join(__dirname, 'patch-react-native-blob-util.mjs')
).href;

const roots: string[] = [];

const makeTree = (overrides: Partial<Record<FileKey, string | null>> = {}) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blob-util-pin-patch-'));
    roots.push(root);
    (Object.keys(FILES) as FileKey[]).forEach((key) => {
        const content = key in overrides ? overrides[key] : FIXTURES[key];
        if (content === null || content === undefined) return;
        const target = path.join(root, FILES[key]);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, 'utf8');
    });
    return root;
};

const readRaw = (root: string, key: FileKey) =>
    fs.readFileSync(path.join(root, FILES[key]), 'utf8');

const read = (root: string, key: FileKey) =>
    readRaw(root, key).replace(/\r\n/g, '\n');

const run = (root: string) =>
    execFileSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            `const m = await import(${JSON.stringify(
                patchUrl
            )}); m.patchReactNativeBlobUtil();`
        ],
        { cwd: root, encoding: 'utf8', stdio: 'pipe' }
    );

describe('patch-react-native-blob-util', () => {
    afterAll(() => {
        roots.forEach((root) =>
            fs.rmSync(root, { recursive: true, force: true })
        );
    });

    it('patches Android, iOS, and TypeScript targets with pinnedCerts support', () => {
        const root = makeTree();
        run(root);

        const config = read(root, 'config');
        expect(config).toContain(MARKER);
        expect(config).toContain('public ReadableArray pinnedCerts = null;');
        expect(config).toContain('if (options.hasKey("pinnedCerts"))');

        const req = read(root, 'req');
        expect(req).toContain(MARKER);
        expect(req).toContain(
            'clientBuilder = ReactNativeBlobUtilUtils.getPinnedOkHttpClient(client, this.options.pinnedCerts);'
        );

        const utils = read(root, 'utils');
        expect(utils).toContain(MARKER);
        expect(utils).toContain(
            'public static OkHttpClient.Builder getPinnedOkHttpClient('
        );

        const ios = read(root, 'ios');
        expect(ios).toContain(MARKER);
        expect(ios).toContain('SecTrustSetAnchorCertificatesOnly');
        expect(ios).toContain('SecPolicyCreateBasicX509()');

        const types = read(root, 'types');
        expect(types).toContain(MARKER);
        expect(types).toContain('pinnedCerts?: string[];');
    });

    it('preserves CRLF line endings and also patches LF files', () => {
        const crlfRoot = makeTree();
        run(crlfRoot);
        (Object.keys(FILES) as FileKey[]).forEach((key) => {
            expect(readRaw(crlfRoot, key)).not.toMatch(/[^\r]\n/);
        });

        const lfOverrides = Object.fromEntries(
            (Object.keys(FILES) as FileKey[]).map((key) => [
                key,
                FIXTURES[key].replace(/\r\n/g, '\n')
            ])
        ) as Record<FileKey, string>;
        const lfRoot = makeTree(lfOverrides);
        run(lfRoot);
        (Object.keys(FILES) as FileKey[]).forEach((key) => {
            expect(readRaw(lfRoot, key)).not.toContain('\r');
            expect(readRaw(lfRoot, key)).toContain(MARKER);
        });
    });

    it('is idempotent on repeated application', () => {
        const root = makeTree();
        run(root);
        const once = Object.fromEntries(
            (Object.keys(FILES) as FileKey[]).map((key) => [
                key,
                readRaw(root, key)
            ])
        ) as Record<FileKey, string>;

        const output = run(root);

        (Object.keys(FILES) as FileKey[]).forEach((key) => {
            expect(readRaw(root, key)).toBe(once[key]);
            expect(once[key].split(MARKER)).toHaveLength(2);
            expect(output).toContain(`Already patched ${FILES[key]}`);
        });
    });

    it.each(Object.keys(FILES) as FileKey[])(
        'throws naming the missing %s target file and leaves other files untouched',
        (missingKey) => {
            const root = makeTree({ [missingKey]: null });

            expect(() => run(root)).toThrow(FILES[missingKey]);

            (Object.keys(FILES) as FileKey[]).forEach((key) => {
                if (key === missingKey) return;
                expect(readRaw(root, key)).toBe(FIXTURES[key]);
            });
        }
    );

    it.each([
        [
            'config field anchor',
            'config' as FileKey,
            'public ReadableArray binaryContentTypes = null;',
            'public ReadableArray contentTypes = null;'
        ],
        [
            'config constructor anchor',
            'config' as FileKey,
            'if (options.hasKey("binaryContentTypes"))',
            'if (options.hasKey("contentTypes"))'
        ],
        [
            'req trusty anchor',
            'req' as FileKey,
            'if (this.options.trusty) {',
            'if (options.trusty) {'
        ],
        [
            'utils unsafe client anchor',
            'utils' as FileKey,
            'getUnsafeOkHttpClient(OkHttpClient client)',
            'buildUnsafeOkHttpClient(OkHttpClient client)'
        ],
        [
            'ios challenge anchor',
            'ios' as FileKey,
            'if ([[options valueForKey:CONFIG_TRUSTY] boolValue]) {',
            'if (options[CONFIG_TRUSTY].boolValue) {'
        ],
        [
            'types trusty anchor',
            'types' as FileKey,
            'trusty?: boolean;',
            'allowUntrusted?: boolean;'
        ]
    ])(
        'throws naming the file when the %s has changed and leaves all files untouched',
        (_, key, original, changed) => {
            const modified = FIXTURES[key].replace(original, changed);
            const root = makeTree({ [key]: modified });

            expect(() => run(root)).toThrow(
                new RegExp(
                    `patch anchor not found in .*${path.basename(FILES[key])}`
                )
            );

            (Object.keys(FILES) as FileKey[]).forEach((k) => {
                const expected = k === key ? modified : FIXTURES[k];
                expect(readRaw(root, k)).toBe(expected);
            });
        }
    );
});
