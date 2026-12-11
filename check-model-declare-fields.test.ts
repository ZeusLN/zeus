import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

// Under the hermes-stable Babel profile with allowDeclareFields + loose
// class-properties, any uninitialized non-decorated TypeScript class field
// without `declare` compiles to `this.field = void 0` after super(), wiping
// properties hydrated by BaseModel's constructor or Object.assign.
// Guard every model class (and any BaseModel subclass anywhere in the repo)
// so new fields cannot silently regress this.
const SOURCE_DIRS = [
    'App.tsx',
    'backends',
    'components',
    'hooks',
    'models',
    'stores',
    'utils',
    'views'
];

const listSourceFiles = (entry: string): string[] => {
    if (!fs.existsSync(entry)) return [];
    if (!fs.statSync(entry).isDirectory()) return [entry];
    const results: string[] = [];
    for (const item of fs.readdirSync(entry, { withFileTypes: true })) {
        const full = path.join(entry, item.name);
        if (item.isDirectory()) {
            if (item.name === 'node_modules') continue;
            results.push(...listSourceFiles(full));
        } else if (
            /\.(ts|tsx)$/.test(item.name) &&
            !item.name.endsWith('.d.ts') &&
            (!item.name.includes('.test.') ||
                full === 'models/BaseModel.test.ts')
        ) {
            results.push(full);
        }
    }
    return results;
};

describe('model class declare fields', () => {
    it('marks every uninitialized non-decorated field on model classes with declare', () => {
        const offenders: string[] = [];

        for (const file of SOURCE_DIRS.flatMap(listSourceFiles)) {
            if (file === 'models/BaseModel.ts') continue;
            const inModelsDir = file.startsWith(`models${path.sep}`);
            const src = fs.readFileSync(file, 'utf8');
            const sf = ts.createSourceFile(
                file,
                src,
                ts.ScriptTarget.Latest,
                true,
                file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
            );

            const visit = (node: ts.Node) => {
                if (ts.isClassDeclaration(node)) {
                    const extendsBaseModel = !!node.heritageClauses?.some(
                        (clause) =>
                            clause.types.some(
                                (t) => t.expression.getText(sf) === 'BaseModel'
                            )
                    );
                    if (inModelsDir || extendsBaseModel) {
                        const className = node.name?.text || '<anonymous>';
                        for (const member of node.members) {
                            if (
                                ts.isPropertyDeclaration(member) &&
                                !member.initializer
                            ) {
                                const mods = ts.canHaveModifiers(member)
                                    ? ts.getModifiers(member)
                                    : undefined;
                                const decs = ts.canHaveDecorators(member)
                                    ? ts.getDecorators(member)
                                    : undefined;
                                const hasDeclare = !!mods?.some(
                                    (mod) =>
                                        mod.kind ===
                                        ts.SyntaxKind.DeclareKeyword
                                );
                                if (
                                    !hasDeclare &&
                                    (!decs || decs.length === 0)
                                ) {
                                    const { line } =
                                        sf.getLineAndCharacterOfPosition(
                                            member.getStart(sf)
                                        );
                                    offenders.push(
                                        `${file}:${
                                            line + 1
                                        }: ${className}.${member.name.getText(
                                            sf
                                        )}`
                                    );
                                }
                            }
                        }
                    }
                }
                ts.forEachChild(node, visit);
            };
            visit(sf);
        }

        expect(offenders).toEqual([]);
    });
});
