import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import * as CryptoJS from 'crypto-js';

import {
    saveNodeConfigs,
    exportNodeConfigs,
    decryptExportData,
    decryptExportDataV2,
    getImportableNodes,
    isWalletPresent,
    isValidExportPassword,
    isLegacyNodeConfigExport,
    purgeLegacyNodeConfigExports,
    EXPORT_FORMAT_VERSION,
    MIN_EXPORT_PASSWORD_LENGTH
} from './NodeConfigUtils';
import { NODE_CONFIG_EXPORT_SUFFIX } from './NodeConfigStagingUtils';
import SettingsStore, { Settings } from '../stores/SettingsStore';

// In-memory filesystem keyed by absolute path. Honors 'utf8' vs 'base64'
// encodings so the export -> decrypt round trip exercises the real plumbing.
const mockFiles: Record<string, Buffer> = {};

jest.mock('react-native-fs', () => ({
    CachesDirectoryPath: '/cache',
    DownloadDirectoryPath: '/downloads',
    DocumentDirectoryPath: '/documents',
    // A path "exists" if it is a file or a directory containing files.
    exists: (p: string) =>
        Promise.resolve(
            Object.prototype.hasOwnProperty.call(mockFiles, p) ||
                Object.keys(mockFiles).some((f) => f.startsWith(`${p}/`))
        ),
    mkdir: () => Promise.resolve(),
    // Like RNFS, unlink on a directory removes its contents recursively.
    unlink: jest.fn((p: string) => {
        delete mockFiles[p];
        for (const f of Object.keys(mockFiles)) {
            if (f.startsWith(`${p}/`)) delete mockFiles[f];
        }
        return Promise.resolve();
    }),
    // Lists the immediate children of a directory, deriving entries from the
    // flat mockFiles map (a child containing a further '/' is a directory).
    readDir: jest.fn((dir: string) => {
        const prefix = `${dir}/`;
        const seen = new Set<string>();
        const entries: any[] = [];
        for (const f of Object.keys(mockFiles)) {
            if (!f.startsWith(prefix)) continue;
            const rest = f.slice(prefix.length);
            const name = rest.split('/')[0];
            if (seen.has(name)) continue;
            seen.add(name);
            const isFile = !rest.includes('/');
            entries.push({
                name,
                path: `${prefix}${name}`,
                isFile: () => isFile
            });
        }
        return Promise.resolve(entries);
    }),
    writeFile: (p: string, data: string, enc: string) => {
        mockFiles[p] = Buffer.from(data, enc === 'base64' ? 'base64' : 'utf8');
        return Promise.resolve();
    },
    readFile: (p: string, enc: string) => {
        const buf = mockFiles[p];
        if (!buf) return Promise.reject(new Error(`ENOENT: ${p}`));
        return Promise.resolve(
            buf.toString(enc === 'base64' ? 'base64' : 'utf8')
        );
    }
}));

// Fake native AEAD standing in for the real ZipUtils AES-256-GCM primitive.
// Not real crypto, but it holds the properties the callers depend on: the
// output leaks neither the plaintext nor the password, and a wrong password is
// rejected the way a GCM tag mismatch is.
// Wire format: [0x01][tag(8)][keystream-XOR ciphertext].
jest.mock('./ZipUtils', () => {
    const { createHash } = require('crypto');
    const keystream = (pass: string, len: number) => {
        const key = createHash('sha256').update(pass).digest();
        const blocks = [];
        for (let i = 0; i * 32 < len; i++) {
            blocks.push(
                createHash('sha256')
                    .update(key)
                    .update(Buffer.from([i]))
                    .digest()
            );
        }
        return Buffer.concat(blocks).slice(0, len);
    };
    const tagFor = (pass: string) =>
        createHash('sha256').update(`tag:${pass}`).digest().slice(0, 8);
    const xor = (a: Buffer, b: Buffer) =>
        Buffer.from(a.map((byte, i) => byte ^ b[i]));

    return {
        encryptFile: (input: string, output: string, pass: string) => {
            const plain = mockFiles[input];
            if (!plain) return Promise.reject(new Error('no input'));
            mockFiles[output] = Buffer.concat([
                Buffer.from([0x01]),
                tagFor(pass),
                xor(plain, keystream(pass, plain.length))
            ]);
            return Promise.resolve();
        },
        decryptFile: (input: string, output: string, pass: string) => {
            const blob = mockFiles[input];
            if (!blob) return Promise.reject(new Error('no input'));
            if (!blob.slice(1, 9).equals(tagFor(pass))) {
                return Promise.reject(new Error('AEADBadTagException'));
            }
            const ct = blob.slice(9);
            mockFiles[output] = xor(ct, keystream(pass, ct.length));
            return Promise.resolve();
        }
    };
});

let capturedEnvelope: string | undefined;
const mockSaveDocuments = jest
    .fn()
    .mockImplementation(async ({ sourceUris }: any) => {
        // Capture the file exactly as the save dialog copies it into the
        // user-chosen destination.
        capturedEnvelope =
            mockFiles[sourceUris[0].replace('file://', '')]?.toString('utf8');
        return [{ uri: 'content://saved', name: null, error: null }];
    });
jest.mock('@react-native-documents/picker', () => ({
    saveDocuments: (...args: any[]) => mockSaveDocuments(...args)
}));

const mockUpdateSettings = jest.fn().mockResolvedValue(undefined);
const createMockSettingsStore = (nodes?: any[]): Partial<SettingsStore> => {
    mockStoreSettings = { nodes };
    return {
        settings: mockStoreSettings as Settings,
        updateSettings: mockUpdateSettings
    };
};

// saveNodeConfigs passes a functional update; apply it to the settings
// as they are inside the queue (by default, the mock store's own)
let mockStoreSettings: any;
const appliedUpdate = (current: any = mockStoreSettings) => {
    const update = mockUpdateSettings.mock.calls[0][0];
    return typeof update === 'function' ? update(current) : update;
};

// Long enough to clear MIN_EXPORT_PASSWORD_LENGTH.
const testPassword = 'hunter2!';

const testNodes = [
    {
        implementation: 'lnd',
        host: 'mynode.example.com',
        macaroonHex: 'deadbeefcafe',
        dismissCustodialWarning: true
    } as any
];

describe('NodeConfigUtils', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        for (const key of Object.keys(mockFiles)) delete mockFiles[key];
        capturedEnvelope = undefined;
    });

    describe('saveNodeConfigs', () => {
        it('appends new nodes to existing nodes', async () => {
            const store = createMockSettingsStore([
                { implementation: 'lnd', dismissCustodialWarning: true } as any
            ]);
            const newNodes = [
                {
                    implementation: 'cln-rest',
                    dismissCustodialWarning: true
                } as any
            ];

            await saveNodeConfigs(newNodes, store as SettingsStore);

            expect(appliedUpdate()).toEqual({
                nodes: [
                    { implementation: 'lnd', dismissCustodialWarning: true },
                    {
                        implementation: 'cln-rest',
                        dismissCustodialWarning: true
                    }
                ]
            });
        });

        it('appends when no existing nodes are present', async () => {
            const store = createMockSettingsStore();
            const newNodes = [
                { implementation: 'lnd', dismissCustodialWarning: true } as any
            ];

            await saveNodeConfigs(newNodes, store as SettingsStore);

            expect(appliedUpdate()).toEqual({
                nodes: [
                    { implementation: 'lnd', dismissCustodialWarning: true }
                ]
            });
        });

        it('appends to the nodes as they are inside the queue', async () => {
            // A wallet added by a write still in the queue is not in the
            // store's settings yet; copying those would drop it.
            const store = createMockSettingsStore([
                { implementation: 'lnd' } as any
            ]);
            await saveNodeConfigs(
                [{ implementation: 'cln-rest' } as any],
                store as SettingsStore
            );

            expect(
                appliedUpdate({
                    nodes: [
                        { implementation: 'lnd' },
                        { implementation: 'ldk-node' }
                    ]
                })
            ).toEqual({
                nodes: [
                    { implementation: 'lnd' },
                    { implementation: 'ldk-node' },
                    { implementation: 'cln-rest' }
                ]
            });
        });

        it.each(['preset://lnd', 'rnfs://photo_1700000000000.png', ''])(
            'keeps the local wallet picture "%s"',
            async (photo) => {
                const store = createMockSettingsStore([]);

                await saveNodeConfigs(
                    [{ implementation: 'lnd', photo } as any],
                    store as SettingsStore
                );

                expect(appliedUpdate().nodes[0].photo).toBe(photo);
            }
        );

        it.each([
            'https://tracker.example/zeus.png?recipient=42',
            'http://192.168.1.1/logo.png',
            'file:///data/local/tmp/x.png',
            'https://tracker.example/rnfs://x.png',
            'rnfs://../../x.png',
            { uri: 'https://tracker.example/zeus.png' }
        ])('drops the wallet picture %j', async (photo) => {
            const store = createMockSettingsStore([]);

            await saveNodeConfigs(
                [{ implementation: 'lnd', nickname: 'a', photo } as any],
                store as SettingsStore
            );

            expect(appliedUpdate().nodes).toStrictEqual([
                { implementation: 'lnd', nickname: 'a', photo: undefined }
            ]);
        });
    });

    describe('exportNodeConfigs', () => {
        it('produces a v2 encrypted envelope and saves it via the system save dialog', async () => {
            await exportNodeConfigs(testNodes, testPassword);

            expect(mockSaveDocuments).toHaveBeenCalledTimes(1);
            const saveArg = mockSaveDocuments.mock.calls[0][0];
            expect(saveArg.mimeType).toBe('application/json');
            expect(saveArg.copy).toBe(true);
            expect(saveArg.sourceUris).toHaveLength(1);
            expect(saveArg.sourceUris[0]).toContain('file:///cache/');
            expect(saveArg.sourceUris[0]).toContain(
                '.zeus-wallet-config-backup'
            );
            expect(saveArg.fileName).toMatch(/\.zeus-wallet-config-backup$/);

            const envelope = JSON.parse(capturedEnvelope as string);
            expect(envelope.version).toBe(EXPORT_FORMAT_VERSION);
            expect(envelope.encrypted).toBe(true);
            expect(typeof envelope.data).toBe('string');
        });

        it('names the export after the local time it was made', async () => {
            const nowSpy = jest
                .spyOn(Date, 'now')
                .mockReturnValue(new Date(2026, 8, 4, 7, 3, 9).getTime());
            try {
                await exportNodeConfigs(testNodes, testPassword);
            } finally {
                nowSpy.mockRestore();
            }

            const saveArg = mockSaveDocuments.mock.calls[0][0];
            expect(saveArg.fileName).toBe(
                '20260904-070309.zeus-wallet-config-backup'
            );
            expect(saveArg.sourceUris[0]).toBe(
                'file:///cache/20260904-070309.zeus-wallet-config-backup'
            );
        });

        it('never writes the export to shared Downloads', async () => {
            await exportNodeConfigs(testNodes, testPassword);
            const wroteToDownloads = Object.keys(mockFiles).some((p) =>
                p.startsWith('/downloads')
            );
            expect(wroteToDownloads).toBe(false);
        });

        it('cleans up all staged files after a successful export', async () => {
            await exportNodeConfigs(testNodes, testPassword);

            // saveDocuments copies the envelope to the destination before
            // resolving, so nothing needs to survive in cache.
            expect(Object.keys(mockFiles)).toHaveLength(0);
        });

        it('cleans up staged files when the user cancels the save dialog', async () => {
            mockSaveDocuments.mockRejectedValueOnce(
                Object.assign(new Error('user canceled'), {
                    code: 'OPERATION_CANCELED'
                })
            );

            await expect(
                exportNodeConfigs(testNodes, testPassword)
            ).rejects.toThrow();

            expect(Object.keys(mockFiles)).toHaveLength(0);
        });

        it('surfaces a write error reported by the save dialog', async () => {
            mockSaveDocuments.mockResolvedValueOnce([
                { uri: 'content://saved', name: null, error: 'write failed' }
            ]);

            await expect(
                exportNodeConfigs(testNodes, testPassword)
            ).rejects.toThrow('write failed');

            expect(Object.keys(mockFiles)).toHaveLength(0);
        });

        it('sweeps envelopes left by earlier share-sheet builds', async () => {
            const stale =
                '/cache/nodeconfig-exports/20200101-000000.zeus-wallet-config-backup';
            mockFiles[stale] = Buffer.from('old export', 'utf8');

            await exportNodeConfigs(testNodes, testPassword);

            expect(mockFiles[stale]).toBeUndefined();
            expect(Object.keys(mockFiles)).toHaveLength(0);
        });

        it.each([
            ['an empty password', ''],
            ['a single space', ' '],
            ['whitespace only', '        '],
            ['whitespace padding a short password', '  abc   '],
            ['a password below the minimum length', 'hunter2']
        ])('refuses to export with %s', async (_label, password) => {
            await expect(
                exportNodeConfigs(testNodes, password)
            ).rejects.toThrow();

            expect(mockSaveDocuments).not.toHaveBeenCalled();
            expect(Object.keys(mockFiles)).toHaveLength(0);
        });

        it('does not emit any node credential in cleartext', async () => {
            await exportNodeConfigs(testNodes, testPassword);
            const envelope = JSON.parse(capturedEnvelope as string);
            expect(JSON.stringify(envelope)).not.toContain('deadbeefcafe');
            expect(
                Buffer.from(envelope.data, 'base64').toString('latin1')
            ).not.toContain('deadbeefcafe');
        });
    });

    describe('decryptExportDataV2', () => {
        it('round-trips an exported v2 backup with the correct password', async () => {
            await exportNodeConfigs(testNodes, testPassword);
            const envelope = JSON.parse(capturedEnvelope as string);

            const nodes = await decryptExportDataV2(
                envelope.data,
                testPassword
            );
            expect(nodes).toEqual(testNodes);
        });

        it('rejects a wrong password', async () => {
            await exportNodeConfigs(testNodes, testPassword);
            const envelope = JSON.parse(capturedEnvelope as string);

            await expect(
                decryptExportDataV2(envelope.data, 'wrong')
            ).rejects.toBeDefined();
        });
    });

    describe('decryptExportData (legacy v1)', () => {
        it('still decrypts a CryptoJS passphrase-mode backup', () => {
            // Known-answer for backward compatibility with pre-v2 exports
            // created via CryptoJS 4.2.0 passphrase mode.
            const v1Blob =
                'U2FsdGVkX19NlQ0tFzDOF42jXq6tf6pAvFFR5Jq/75EQIetRfIf3/8bLQIW7JIU7agsWSpkseUrAXLaDW3un279/O51Z6ubZtRbaU5XXvYUfI+yNE6fO2bYfcnBT+EcZBH381TamDQEbfIJbdx+/RX4OQuvGjqY3jv9uB6NM1ZBeD4q3C34xpqGp9OpzJTA1';

            const nodes = decryptExportData(v1Blob, 'legacy-pass');
            expect(nodes).toEqual(testNodes);
        });

        it('throws on a wrong password', () => {
            const v1Blob = CryptoJS.AES.encrypt(
                JSON.stringify({ nodes: testNodes }),
                'legacy-pass'
            ).toString();

            expect(() => decryptExportData(v1Blob, 'nope')).toThrow();
        });
    });

    describe('isLegacyNodeConfigExport', () => {
        it.each([
            [{ version: 1, encrypted: true }],
            [{ version: 1, encrypted: false }],
            [{ version: 2, encrypted: false }],
            [{ encrypted: true }]
        ])('flags %j', (importData) => {
            expect(isLegacyNodeConfigExport(importData)).toBe(true);
        });

        it('does not flag a v2 encrypted file', () => {
            expect(
                isLegacyNodeConfigExport({
                    version: EXPORT_FORMAT_VERSION,
                    encrypted: true
                })
            ).toBe(false);
        });

        it('does not flag a missing file', () => {
            expect(isLegacyNodeConfigExport(undefined)).toBe(false);
        });
    });

    describe('isValidExportPassword', () => {
        it.each(['', ' ', '   ', '\t\n', '  abc   ', 'hunter2'])(
            'rejects %j',
            (password) => {
                expect(isValidExportPassword(password)).toBe(false);
            }
        );

        it.each([
            'hunter2!',
            'a'.repeat(MIN_EXPORT_PASSWORD_LENGTH),
            // interior whitespace counts toward the length
            'a b c d e',
            // padding is ignored, but the core clears the bar on its own
            `  ${'a'.repeat(MIN_EXPORT_PASSWORD_LENGTH)}  `
        ])('accepts %j', (password) => {
            expect(isValidExportPassword(password)).toBe(true);
        });

        it('does not trim the password it validates', async () => {
            // Export and import must agree on the exact bytes fed to the KDF -
            // if validation trimmed, a backup written with a padded password
            // would no longer open with that same password.
            const padded = ` ${testPassword} `;

            await exportNodeConfigs(testNodes, padded);
            const envelope = JSON.parse(capturedEnvelope as string);

            await expect(
                decryptExportDataV2(envelope.data, testPassword)
            ).rejects.toBeDefined();
            await expect(
                decryptExportDataV2(envelope.data, padded)
            ).resolves.toEqual(testNodes);
        });
    });

    describe('getImportableNodes', () => {
        it('keeps remote node configs', () => {
            const nodes = [
                { implementation: 'lnd', host: 'a', macaroonHex: 'x' },
                { implementation: 'cln-rest', host: 'b', rune: 'y' },
                { implementation: 'nostr-wallet-connect' }
            ];
            expect(getImportableNodes(nodes)).toEqual(nodes);
        });

        it('drops on-device wallets, which ZEUS never exports', () => {
            const remote = { implementation: 'lnd', host: 'a' };
            expect(
                getImportableNodes([
                    { implementation: 'ldk-node', ldkNodeDir: '../victim' },
                    remote,
                    { implementation: 'embedded-lnd', lndDir: '..' }
                ])
            ).toEqual([remote]);
        });

        it('strips on-device node dirs from remote configs', () => {
            expect(
                getImportableNodes([
                    {
                        implementation: 'lnd',
                        host: 'a',
                        lndDir: 'lnd',
                        ldkNodeDir: 'ldk'
                    }
                ])
            ).toEqual([{ implementation: 'lnd', host: 'a' }]);
        });

        it('drops entries that are not node objects', () => {
            const remote = { implementation: 'lnd', host: 'a' };
            expect(
                getImportableNodes([null, 'lnd', 1, [], remote, undefined])
            ).toEqual([remote]);
        });
    });

    describe('isWalletPresent', () => {
        const SEED = ['Abandon', ' ability ', 'able'];

        it.each([
            [
                'an embedded LND wallet on the same lndDir',
                { implementation: 'embedded-lnd', lndDir: 'a1' },
                { implementation: 'embedded-lnd', lndDir: 'a1' }
            ],
            [
                'the legacy embedded LND wallet without lndDir',
                { implementation: 'embedded-lnd' },
                { implementation: 'embedded-lnd', lndDir: 'lnd' }
            ],
            [
                'an embedded LND wallet with the same seed in another dir',
                {
                    implementation: 'embedded-lnd',
                    lndDir: 'a1',
                    seedPhrase: SEED
                },
                {
                    implementation: 'embedded-lnd',
                    lndDir: 'b2',
                    seedPhrase: ['abandon', 'ability', 'able']
                }
            ],
            [
                'an LDK Node wallet on the same ldkNodeDir',
                { implementation: 'ldk-node', ldkNodeDir: 'c3' },
                { implementation: 'ldk-node', ldkNodeDir: 'c3' }
            ],
            [
                'an LDK Node wallet with the same mnemonic in another dir',
                {
                    implementation: 'ldk-node',
                    ldkNodeDir: 'c3',
                    ldkMnemonic: 'Abandon  ability able'
                },
                {
                    implementation: 'ldk-node',
                    ldkNodeDir: 'd4',
                    ldkMnemonic: 'abandon ability able'
                }
            ],
            [
                'an LND REST config with the same host, port and macaroon',
                {
                    implementation: 'lnd',
                    nickname: 'old name',
                    host: 'x',
                    port: '8080',
                    macaroonHex: 'ab'
                },
                {
                    implementation: 'lnd',
                    nickname: 'new name',
                    host: 'x',
                    port: '8080',
                    macaroonHex: 'ab'
                }
            ],
            [
                'a legacy LND REST config without implementation',
                { host: 'x', macaroonHex: 'ab' },
                { implementation: 'lnd', host: 'x', macaroonHex: 'ab' }
            ],
            [
                'a CLNRest config with the same host and rune',
                { implementation: 'cln-rest', host: 'y', rune: 'r' },
                { implementation: 'cln-rest', host: 'y', rune: 'r' }
            ],
            [
                'an LNDHub account with the same hub and login',
                {
                    implementation: 'lndhub',
                    lndhubUrl: 'https://a',
                    username: 'u',
                    password: 'p'
                },
                {
                    implementation: 'lndhub',
                    lndhubUrl: 'https://a',
                    username: 'u',
                    password: 'p'
                }
            ],
            [
                'an LNC config with the same pairing phrase',
                {
                    implementation: 'lightning-node-connect',
                    pairingPhrase: 'one two'
                },
                {
                    implementation: 'lightning-node-connect',
                    pairingPhrase: 'one two'
                }
            ],
            [
                'an NWC config with the same connection URL',
                {
                    implementation: 'nostr-wallet-connect',
                    nostrWalletConnectUrl: 'nostr+walletconnect://k'
                },
                {
                    implementation: 'nostr-wallet-connect',
                    nostrWalletConnectUrl: 'nostr+walletconnect://k'
                }
            ],
            [
                'an identical config of an implementation with no known identity',
                { implementation: 'eclair', host: 'x', password: 'p' },
                { implementation: 'eclair', host: 'x', password: 'p' }
            ]
        ])('finds %s', (_, node, existing) => {
            expect(isWalletPresent(node, [existing])).toBe(true);
        });

        it.each([
            [
                'an embedded LND wallet in another dir with another seed',
                {
                    implementation: 'embedded-lnd',
                    lndDir: 'a1',
                    seedPhrase: SEED
                },
                {
                    implementation: 'embedded-lnd',
                    lndDir: 'b2',
                    seedPhrase: ['zoo']
                }
            ],
            [
                'LDK Node wallets in different dirs without mnemonics',
                { implementation: 'ldk-node', ldkNodeDir: 'c3' },
                { implementation: 'ldk-node', ldkNodeDir: 'd4' }
            ],
            [
                'an LDK Node config without a dir next to one without a dir',
                { implementation: 'ldk-node' },
                { implementation: 'ldk-node' }
            ],
            [
                'a dir of another implementation',
                { implementation: 'ldk-node', ldkNodeDir: 'same' },
                { implementation: 'embedded-lnd', lndDir: 'same' }
            ],
            [
                'a remote config carrying the dir',
                { implementation: 'embedded-lnd', lndDir: 'lnd' },
                { implementation: 'lnd', host: 'x', lndDir: 'lnd' }
            ],
            [
                'a remote config without secrets',
                { implementation: 'lnd', host: 'x', ldkNodeDir: 'c3' },
                {
                    implementation: 'lnd',
                    host: 'x',
                    ldkNodeDir: 'c3',
                    nickname: 'n'
                }
            ],
            [
                'an LND REST config with another macaroon',
                { implementation: 'lnd', host: 'x', macaroonHex: 'ab' },
                { implementation: 'lnd', host: 'x', macaroonHex: 'cd' }
            ],
            [
                'an LND REST config on another port',
                {
                    implementation: 'lnd',
                    host: 'x',
                    port: '8080',
                    macaroonHex: 'ab'
                },
                {
                    implementation: 'lnd',
                    host: 'x',
                    port: '8081',
                    macaroonHex: 'ab'
                }
            ],
            [
                'an LNDHub account with the same login on another hub',
                {
                    implementation: 'lndhub',
                    lndhubUrl: 'https://a',
                    username: 'u',
                    password: 'p'
                },
                {
                    implementation: 'lndhub',
                    lndhubUrl: 'https://b',
                    username: 'u',
                    password: 'p'
                }
            ],
            [
                'a config of an implementation with no known identity',
                { implementation: 'eclair', host: 'x', password: 'p' },
                {
                    implementation: 'eclair',
                    host: 'x',
                    password: 'p',
                    nickname: 'n'
                }
            ]
        ])('does not match %s', (_, node, existing) => {
            expect(isWalletPresent(node, [existing])).toBe(false);
        });

        it('is false with no existing configs', () => {
            expect(isWalletPresent({ implementation: 'embedded-lnd' })).toBe(
                false
            );
            expect(
                isWalletPresent({ implementation: 'embedded-lnd' }, [null])
            ).toBe(false);
        });
    });

    describe('purgeLegacyNodeConfigExports', () => {
        const platformDescriptor = Object.getOwnPropertyDescriptor(
            Platform,
            'OS'
        )!;
        afterEach(() => {
            Object.defineProperty(Platform, 'OS', platformDescriptor);
        });

        it('deletes only config backups from iOS Documents', async () => {
            const backup = `/documents/20260811-120000${NODE_CONFIG_EXPORT_SUFFIX}`;
            mockFiles[backup] = Buffer.from('{}');
            mockFiles['/documents/zeus_20250212_140719_invoice.csv'] =
                Buffer.from('csv');
            mockFiles['/documents/ldk-node/wallet.db'] = Buffer.from('db');

            await purgeLegacyNodeConfigExports();

            expect(RNFS.readDir).toHaveBeenCalledWith('/documents');
            expect(RNFS.unlink).toHaveBeenCalledTimes(1);
            expect(RNFS.unlink).toHaveBeenCalledWith(backup);
            expect(mockFiles[backup]).toBeUndefined();
            expect(
                mockFiles['/documents/zeus_20250212_140719_invoice.csv']
            ).toBeDefined();
            expect(mockFiles['/documents/ldk-node/wallet.db']).toBeDefined();
        });

        it('leaves Android Downloads alone by default', async () => {
            Object.defineProperty(Platform, 'OS', {
                value: 'android',
                configurable: true
            });
            // Saved there on purpose through the save dialog
            const backup = `/downloads/20260811-120000${NODE_CONFIG_EXPORT_SUFFIX}`;
            mockFiles[backup] = Buffer.from('{}');

            await purgeLegacyNodeConfigExports();

            expect(RNFS.readDir).not.toHaveBeenCalled();
            expect(RNFS.unlink).not.toHaveBeenCalled();
            expect(mockFiles[backup]).toBeDefined();
        });

        it('deletes config backups from Android Downloads when asked', async () => {
            Object.defineProperty(Platform, 'OS', {
                value: 'android',
                configurable: true
            });
            const backup = `/downloads/20260811-120000${NODE_CONFIG_EXPORT_SUFFIX}`;
            mockFiles[backup] = Buffer.from('{}');
            mockFiles['/downloads/unrelated.txt'] = Buffer.from('txt');

            await purgeLegacyNodeConfigExports(true);

            expect(RNFS.readDir).toHaveBeenCalledWith('/downloads');
            expect(RNFS.unlink).toHaveBeenCalledTimes(1);
            expect(RNFS.unlink).toHaveBeenCalledWith(backup);
            expect(mockFiles['/downloads/unrelated.txt']).toBeDefined();
        });

        it('swallows readDir and unlink errors', async () => {
            const consoleWarnSpy = jest
                .spyOn(console, 'warn')
                .mockImplementation(() => {});

            (RNFS.readDir as jest.Mock).mockRejectedValueOnce(
                new Error('no access')
            );
            await expect(
                purgeLegacyNodeConfigExports()
            ).resolves.toBeUndefined();

            mockFiles[
                `/documents/20260811-120000${NODE_CONFIG_EXPORT_SUFFIX}`
            ] = Buffer.from('{}');
            (RNFS.unlink as jest.Mock).mockRejectedValueOnce(
                new Error('unlink denied')
            );
            await expect(
                purgeLegacyNodeConfigExports()
            ).resolves.toBeUndefined();

            consoleWarnSpy.mockRestore();
        });
    });

    it('exports the current format version as 2', () => {
        expect(EXPORT_FORMAT_VERSION).toBe(2);
    });
});
