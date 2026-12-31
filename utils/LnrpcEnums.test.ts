import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { lnrpc, walletrpc } from '../proto/lightning';
import {
    ClosureType,
    CommitmentType,
    FailureCode,
    HTLCStatus,
    Initiator,
    PaymentFailureReason,
    PaymentStatus,
    WalletAddressType,
    WalletState
} from './LnrpcEnums';

const REPO_ROOT = path.resolve(__dirname, '..');

// Non-lndmobile production entry points and source directories. Runtime
// imports of proto/lightning are allowed only under lndmobile/ (and tests).
const NON_LNDMOBILE_ENTRIES = [
    'App.tsx',
    'NavigationService.ts',
    'PushNotificationManager.tsx',
    'index.js',
    'backends',
    'cashu-cdk',
    'components',
    'hooks',
    'ldknode',
    'models',
    'storage',
    'stores',
    'utils',
    'views'
];

const listSourceFiles = (entry: string): string[] => {
    const absEntry = path.resolve(REPO_ROOT, entry);
    if (!fs.existsSync(absEntry)) return [];
    if (!fs.statSync(absEntry).isDirectory()) return [absEntry];
    const results: string[] = [];
    for (const item of fs.readdirSync(absEntry, { withFileTypes: true })) {
        const full = path.join(absEntry, item.name);
        if (item.isDirectory()) {
            if (item.name === 'node_modules') continue;
            results.push(...listSourceFiles(full));
        } else if (
            /\.(t|j)sx?$/.test(item.name) &&
            !item.name.endsWith('.d.ts') &&
            !/\.test\.(t|j)sx?$/.test(item.name)
        ) {
            results.push(full);
        }
    }
    return results;
};

const isProtoLightningSpecifier = (
    absFile: string,
    specifier: string
): boolean => {
    if (/(^|\/)proto\/lightning(\.(js|ts|d\.ts))?$/.test(specifier)) {
        return true;
    }
    if (!specifier.startsWith('.')) return false;
    const resolved = path.resolve(path.dirname(absFile), specifier);
    const rel = path.relative(REPO_ROOT, resolved).replace(/\\/g, '/');
    return (
        rel === 'proto/lightning' ||
        rel === 'proto/lightning.js' ||
        rel === 'proto/lightning.d.ts'
    );
};

const getScriptKind = (file: string): ts.ScriptKind => {
    if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
    if (file.endsWith('.jsx')) return ts.ScriptKind.JSX;
    if (file.endsWith('.js')) return ts.ScriptKind.JS;
    return ts.ScriptKind.TS;
};

const findRuntimeProtoLightningImports = (
    absFile: string,
    sourceText: string
): string[] => {
    if (!sourceText.includes('lightning')) return [];
    const sf = ts.createSourceFile(
        absFile,
        sourceText,
        ts.ScriptTarget.Latest,
        true,
        getScriptKind(absFile)
    );
    const relFile = path.relative(REPO_ROOT, absFile).replace(/\\/g, '/');
    const offenders: string[] = [];

    const record = (node: ts.Node) => {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        const snippet = node.getText(sf).replace(/\s+/g, ' ').trim();
        offenders.push(`${relFile}:${line + 1}: ${snippet}`);
    };

    const visit = (node: ts.Node) => {
        if (
            ts.isImportDeclaration(node) &&
            ts.isStringLiteral(node.moduleSpecifier) &&
            isProtoLightningSpecifier(absFile, node.moduleSpecifier.text)
        ) {
            const clause = node.importClause;
            if (!clause) {
                record(node);
            } else if (!clause.isTypeOnly) {
                const bindings = clause.namedBindings;
                const allNamedTypeOnly =
                    !clause.name &&
                    !!bindings &&
                    ts.isNamedImports(bindings) &&
                    bindings.elements.length > 0 &&
                    bindings.elements.every((el) => el.isTypeOnly);
                if (!allNamedTypeOnly) {
                    record(node);
                }
            }
        } else if (
            ts.isExportDeclaration(node) &&
            node.moduleSpecifier &&
            ts.isStringLiteral(node.moduleSpecifier) &&
            isProtoLightningSpecifier(absFile, node.moduleSpecifier.text)
        ) {
            if (!node.isTypeOnly) {
                const clause = node.exportClause;
                const allNamedTypeOnly =
                    !!clause &&
                    ts.isNamedExports(clause) &&
                    clause.elements.length > 0 &&
                    clause.elements.every((el) => el.isTypeOnly);
                if (!allNamedTypeOnly) {
                    record(node);
                }
            }
        } else if (
            ts.isImportEqualsDeclaration(node) &&
            !node.isTypeOnly &&
            ts.isExternalModuleReference(node.moduleReference) &&
            ts.isStringLiteral(node.moduleReference.expression) &&
            isProtoLightningSpecifier(
                absFile,
                node.moduleReference.expression.text
            )
        ) {
            record(node);
        } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
            const isRequire =
                ts.isIdentifier(node.expression) &&
                node.expression.text === 'require';
            const isDynamicImport =
                node.expression.kind === ts.SyntaxKind.ImportKeyword;
            const firstArg = node.arguments[0];
            if (
                (isRequire || isDynamicImport) &&
                ts.isStringLiteralLike(firstArg) &&
                isProtoLightningSpecifier(absFile, firstArg.text)
            ) {
                record(node);
            }
        }

        ts.forEachChild(node, visit);
    };

    visit(sf);
    return offenders;
};

const PAIRS: Array<
    [string, Record<string | number, any>, Record<string | number, any>]
> = [
    ['WalletAddressType', WalletAddressType, walletrpc.AddressType],
    ['PaymentStatus', PaymentStatus, lnrpc.Payment.PaymentStatus],
    ['HTLCStatus', HTLCStatus, lnrpc.HTLCAttempt.HTLCStatus],
    ['PaymentFailureReason', PaymentFailureReason, lnrpc.PaymentFailureReason],
    ['FailureCode', FailureCode, lnrpc.Failure.FailureCode],
    ['Initiator', Initiator, lnrpc.Initiator],
    ['CommitmentType', CommitmentType, lnrpc.CommitmentType],
    ['ClosureType', ClosureType, lnrpc.ChannelCloseSummary.ClosureType],
    ['WalletState', WalletState, lnrpc.WalletState]
];

describe('LnrpcEnums parity with proto/lightning', () => {
    it.each(PAIRS)(
        '%s matches proto/lightning forward and reverse mappings exactly',
        (_name, localEnum, protoEnum) => {
            const protoNames = Object.keys(protoEnum).filter((k) =>
                Number.isNaN(Number(k))
            );
            const localNames = Object.keys(localEnum).filter((k) =>
                Number.isNaN(Number(k))
            );

            expect(localNames.sort()).toEqual(protoNames.sort());

            for (const key of protoNames) {
                const value = protoEnum[key];
                expect(localEnum[key]).toBe(value);
                // Reverse numeric lookup (e.g. CommitmentType[7] -> 'TAPROOT')
                expect(localEnum[value]).toBe(protoEnum[value]);
            }
        }
    );
});

describe('proto/lightning runtime import boundary', () => {
    it('disallows runtime imports of proto/lightning outside lndmobile/', () => {
        const offenders = NON_LNDMOBILE_ENTRIES.flatMap(
            listSourceFiles
        ).flatMap((absFile) =>
            findRuntimeProtoLightningImports(
                absFile,
                fs.readFileSync(absFile, 'utf8')
            )
        );

        if (offenders.length > 0) {
            throw new Error(
                'Runtime imports of proto/lightning are only allowed under lndmobile/. ' +
                    'Import enums from utils/LnrpcEnums or use `import type` instead:\n' +
                    offenders.join('\n')
            );
        }
    });

    it('detects runtime import forms while allowing type-only imports', () => {
        const sampleFile = path.join(REPO_ROOT, 'utils', 'Sample.ts');

        expect(
            findRuntimeProtoLightningImports(
                sampleFile,
                [
                    "import type { lnrpc } from '../proto/lightning';",
                    "import { type lnrpc, type walletrpc } from '../proto/lightning';",
                    "export type { lnrpc } from '../proto/lightning';",
                    "export { type walletrpc } from '../proto/lightning';",
                    "// import { lnrpc } from '../proto/lightning';"
                ].join('\n')
            )
        ).toEqual([]);

        const runtimeSamples = [
            "import { lnrpc } from '../proto/lightning';",
            "import {\n    lnrpc\n} from '../proto/lightning';",
            "import { type walletrpc, lnrpc } from '../proto/lightning';",
            "import * as proto from '../proto/lightning.js';",
            "import '../proto/lightning';",
            "export { lnrpc } from '../proto/lightning';",
            "const proto = require('../proto/lightning');",
            "const load = () => import('../proto/lightning');"
        ];

        for (const snippet of runtimeSamples) {
            expect(
                findRuntimeProtoLightningImports(sampleFile, snippet)
            ).toHaveLength(1);
        }
    });
});
