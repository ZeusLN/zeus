import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

// With Lock on background on, presenting a share sheet, photo or document
// picker, save dialog or permission prompt on Android backgrounds the app
// and locks it, though the user never left ZEUS. Each such call must run
// inside one of the wrappers in utils/BackgroundLockUtils.ts, which skip
// that one lock. Share sheets need duringShareSheet: picking a target
// leaves ZEUS for another app, and only its shorter limit locks on return.
const SOURCE_DIRS = [
    'App.tsx',
    'backends',
    'cashu-cdk',
    'components',
    'stores',
    'utils',
    'views'
];

const DIALOG_WRAPPERS = ['duringSystemDialog', 'suppressBackgroundLockDuring'];
const SHARE_WRAPPERS = ['duringShareSheet'];

// module -> how its dialog calls look. `default` and `named` list the
// imported bindings; `methods` the calls on them that present a dialog
// (empty means the binding itself is the call).
const DIALOG_APIS: Array<{
    module: string;
    binding: { default: true } | { named: string };
    methods: string[];
    wrappers?: string[];
}> = [
    {
        module: 'react-native-share',
        binding: { default: true },
        methods: ['open', 'shareSingle'],
        wrappers: SHARE_WRAPPERS
    },
    {
        module: 'react-native-image-picker',
        binding: { named: 'launchImageLibrary' },
        methods: []
    },
    {
        module: 'react-native-image-picker',
        binding: { named: 'launchCamera' },
        methods: []
    },
    {
        module: '@react-native-documents/picker',
        binding: { named: 'pick' },
        methods: []
    },
    {
        module: '@react-native-documents/picker',
        binding: { named: 'pickDirectory' },
        methods: []
    },
    {
        module: '@react-native-documents/picker',
        binding: { named: 'saveDocuments' },
        methods: []
    },
    {
        module: 'react-native-vision-camera',
        binding: { named: 'Camera' },
        methods: [
            'requestCameraPermission',
            'requestMicrophonePermission',
            'requestLocationPermission'
        ]
    },
    {
        module: 'react-native',
        binding: { named: 'PermissionsAndroid' },
        methods: ['request', 'requestMultiple']
    }
];

// React Native's own Share.share resolves on Android as soon as the chooser
// opens, before the app backgrounds, so it cannot be wrapped. Use
// react-native-share instead.
const UNWRAPPABLE = [
    {
        module: 'react-native',
        binding: { named: 'Share' },
        methods: ['share']
    }
];

// Functions whose dialog call is wrapped by every caller instead.
// file -> function names
const WRAPPED_BY_CALLERS: Record<string, string[]> = {
    // views/Tools/NodeConfigExportImport.tsx wraps exportNodeConfigs
    [path.join('utils', 'NodeConfigUtils.ts')]: ['exportNodeConfigs']
};

const sourceFiles = (entry: string): string[] => {
    if (!fs.statSync(entry).isDirectory()) return [entry];
    return (
        fs
            .readdirSync(entry, { recursive: true })
            // @ts-ignore:next-line
            .filter(
                (file: any) =>
                    typeof file === 'string' &&
                    /\.tsx?$/.test(file) &&
                    !/\.test\.tsx?$/.test(file) &&
                    !file.split(path.sep).includes('__mocks__')
            )
            .map((file: any) => path.join(entry, file as string))
    );
};

type Api = typeof DIALOG_APIS[number];

// local name -> the API it refers to, from the file's imports
const importedApis = (source: ts.SourceFile, apis: Api[]) => {
    const local = new Map<string, Api>();
    source.statements.forEach((statement) => {
        if (
            !ts.isImportDeclaration(statement) ||
            !ts.isStringLiteral(statement.moduleSpecifier) ||
            !statement.importClause
        ) {
            return;
        }
        const module = statement.moduleSpecifier.text;
        const clause = statement.importClause;
        apis.filter((api) => api.module === module).forEach((api) => {
            if ('default' in api.binding) {
                if (clause.name) local.set(clause.name.text, api);
                return;
            }
            const { named } = api.binding;
            const bindings = clause.namedBindings;
            if (bindings && ts.isNamedImports(bindings)) {
                bindings.elements.forEach((element) => {
                    const imported = (element.propertyName ?? element.name)
                        .text;
                    if (imported === named) {
                        local.set(element.name.text, api);
                    }
                });
            }
        });
    });
    return local;
};

// The API a call presents, if it is one of `local`'s dialog calls
const matchedApi = (
    call: ts.CallExpression,
    local: Map<string, Api>
): Api | undefined => {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) {
        const api = local.get(callee.text);
        return api && api.methods.length === 0 ? api : undefined;
    }
    if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression)
    ) {
        const api = local.get(callee.expression.text);
        return api?.methods.includes(callee.name.text) ? api : undefined;
    }
    return undefined;
};

const insideWrapper = (node: ts.Node, wrappers: string[]): boolean => {
    for (let current = node.parent; current; current = current.parent) {
        if (
            ts.isCallExpression(current) &&
            ts.isIdentifier(current.expression) &&
            wrappers.includes(current.expression.text) &&
            current.arguments.some(
                (argument) =>
                    node.pos >= argument.pos && node.end <= argument.end
            )
        ) {
            return true;
        }
    }
    return false;
};

const enclosingFunctionName = (node: ts.Node): string | undefined => {
    for (let current = node.parent; current; current = current.parent) {
        if (ts.isFunctionDeclaration(current) && current.name) {
            return current.name.text;
        }
        if (
            (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
            current.parent &&
            (ts.isVariableDeclaration(current.parent) ||
                ts.isPropertyDeclaration(current.parent)) &&
            ts.isIdentifier(current.parent.name)
        ) {
            return current.parent.name.text;
        }
    }
    return undefined;
};

const parse = (file: string, text: string) =>
    ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

interface Finding {
    location: string;
    wrapped: boolean;
    unwrappable: boolean;
    functionName?: string;
}

const findDialogCalls = (file: string, text: string): Finding[] => {
    const source = parse(file, text);
    const dialogs = importedApis(source, DIALOG_APIS);
    const unwrappable = importedApis(source, UNWRAPPABLE as Api[]);
    const findings: Finding[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            const isUnwrappable = !!matchedApi(node, unwrappable);
            const api = matchedApi(node, dialogs);
            if (isUnwrappable || api) {
                const { line } = source.getLineAndCharacterOfPosition(
                    node.getStart()
                );
                findings.push({
                    location: `${file}:${
                        line + 1
                    }: ${node.expression.getText()}`,
                    wrapped: insideWrapper(
                        node,
                        api?.wrappers ?? DIALOG_WRAPPERS
                    ),
                    unwrappable: isUnwrappable,
                    functionName: enclosingFunctionName(node)
                });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return findings;
};

// Calls of `name` anywhere in the source, as `name(...)` or `x.name(...)`
const callsOf = (file: string, text: string, name: string) => {
    const source = parse(file, text);
    const calls: Array<{ location: string; wrapped: boolean }> = [];
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            const callee = node.expression;
            const calledName = ts.isIdentifier(callee)
                ? callee.text
                : ts.isPropertyAccessExpression(callee)
                ? callee.name.text
                : undefined;
            if (calledName === name) {
                const { line } = source.getLineAndCharacterOfPosition(
                    node.getStart()
                );
                calls.push({
                    location: `${file}:${line + 1}`,
                    wrapped: insideWrapper(node, DIALOG_WRAPPERS)
                });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return calls;
};

describe('system dialogs and the background lock', () => {
    const files = SOURCE_DIRS.flatMap(sourceFiles).map((file) => ({
        file,
        text: fs.readFileSync(file, 'utf8')
    }));
    const findings = files.flatMap(({ file, text }) =>
        findDialogCalls(file, text)
    );

    it('finds the dialog calls it is meant to check', () => {
        // Guards against a matcher that silently finds nothing
        expect(findings.filter((f) => f.wrapped).length).toBeGreaterThan(10);
    });

    it('presents every dialog with the background lock suppressed', () => {
        const unwrapped = findings
            .filter((f) => !f.wrapped && !f.unwrappable)
            .filter(
                (f) =>
                    !(
                        f.functionName &&
                        WRAPPED_BY_CALLERS[f.location.split(':')[0]]?.includes(
                            f.functionName
                        )
                    )
            )
            .map((f) => f.location);
        expect(unwrapped).toEqual([]);
    });

    it("does not use React Native's Share.share", () => {
        expect(
            findings.filter((f) => f.unwrappable).map((f) => f.location)
        ).toEqual([]);
    });

    it.each(
        Object.entries(WRAPPED_BY_CALLERS).flatMap(([file, names]) =>
            names.map((name) => [file, name])
        )
    )('every caller of %s %s wraps it', (_file, name) => {
        const calls = files.flatMap(({ file, text }) =>
            callsOf(file, text, name)
        );
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.filter((c) => !c.wrapped).map((c) => c.location)).toEqual(
            []
        );
    });

    describe('the checker', () => {
        it('flags an unwrapped call and accepts a wrapped one', () => {
            const text = `
                import Share from 'react-native-share';
                import { launchImageLibrary as pickPhoto } from 'react-native-image-picker';
                import { Camera } from 'react-native-vision-camera';
                import { duringShareSheet, duringSystemDialog } from './BackgroundLockUtils';
                const a = () => Share.open({});
                const b = () => duringShareSheet(() => Share.open({}));
                const c = () => pickPhoto({});
                const d = () => duringSystemDialog(() => Camera.requestCameraPermission());
                const e = () => Camera.getCameraPermissionStatus();
            `;
            const result = findDialogCalls('sample.ts', text).map((f) => [
                f.location.split(': ')[1],
                f.wrapped
            ]);
            expect(result).toEqual([
                ['Share.open', false],
                ['Share.open', true],
                ['pickPhoto', false],
                ['Camera.requestCameraPermission', true]
            ]);
        });

        it("does not count a dialog passed to the wrapper's result as wrapped", () => {
            const text = `
                import { pick } from '@react-native-documents/picker';
                import { duringSystemDialog } from './BackgroundLockUtils';
                const a = async () => (await duringSystemDialog(() => Promise.resolve()), pick({}));
            `;
            expect(
                findDialogCalls('sample.ts', text).map((f) => f.wrapped)
            ).toEqual([false]);
        });

        it('accepts a share sheet only inside duringShareSheet', () => {
            const text = `
                import Share from 'react-native-share';
                import { duringShareSheet, duringSystemDialog } from './BackgroundLockUtils';
                const a = () => duringSystemDialog(() => Share.open({}));
                const b = () => duringShareSheet(() => Share.open({}));
            `;
            expect(
                findDialogCalls('sample.ts', text).map((f) => f.wrapped)
            ).toEqual([false, true]);
        });

        it("flags React Native's Share.share", () => {
            const text = `
                import { Share } from 'react-native';
                import { duringSystemDialog } from './BackgroundLockUtils';
                const a = () => duringSystemDialog(() => Share.share({ message: '' }));
            `;
            expect(
                findDialogCalls('sample.tsx', text).map((f) => f.unwrappable)
            ).toEqual([true]);
        });
    });
});
