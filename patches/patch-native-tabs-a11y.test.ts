import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

const patchUrl = pathToFileURL(
    path.join(__dirname, 'patch-native-tabs-a11y.mjs')
).href;

const JS_VIEW_PATH =
    'node_modules/@react-navigation/bottom-tabs/lib/module/unstable/NativeBottomTabView.native.js';
const TSX_VIEW_PATH =
    'node_modules/@react-navigation/bottom-tabs/src/unstable/NativeBottomTabView.native.tsx';
const DTS_PATH =
    'node_modules/@react-navigation/bottom-tabs/lib/typescript/src/unstable/types.d.ts';
const TYPES_TSX_PATH =
    'node_modules/@react-navigation/bottom-tabs/src/unstable/types.tsx';
const RNS_CTRL_PATH =
    'node_modules/react-native-screens/ios/tabs/host/RNSTabBarController.mm';

const SAMPLE_FILES: Record<string, string> = {
    [JS_VIEW_PATH]: [
        '  const {',
        '    title,',
        '    animation,',
        '    tabBarLabel,',
        '    tabBarLabelPositionAdjustment,',
        '  } = options;',
        '  return _jsx(Tabs.Screen, {',
        '    badgeValue: tabBarBadge?.toString(),',
        '    title: tabTitle,',
        '  });'
    ].join('\n'),
    [TSX_VIEW_PATH]: [
        '  const {',
        '    title,',
        '    animation,',
        '    tabBarLabel,',
        '    tabBarLabelPositionAdjustment,',
        '  } = options;',
        '  return (',
        '    <Tabs.Screen',
        '      badgeValue={tabBarBadge?.toString()}',
        '      title={tabTitle}',
        '    />',
        '  );'
    ].join('\n'),
    [DTS_PATH]: 'export type Opts = {\n    tabBarLabel?: string;\n};\n',
    [TYPES_TSX_PATH]: 'export type Opts = {\n  tabBarLabel?: string;\n};\n',
    [RNS_CTRL_PATH]: [
        '  UITab *tab = [self makeTabForTabScreenController:screenController];',
        '  [self disableUserCustomizationOfTab:tab];',
        '  return tab;',
        '',
        '    tabViewController.tabBarItem.accessibilityIdentifier = screenView.tabItemTestID;',
        '    tabViewController.tabBarItem.accessibilityLabel = screenView.tabItemAccessibilityLabel;'
    ].join('\n')
};

const roots: string[] = [];

const makeTree = (overrides: Record<string, string> = {}) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-tabs-a11y-'));
    roots.push(root);
    const files = { ...SAMPLE_FILES, ...overrides };
    for (const [rel, content] of Object.entries(files)) {
        const full = path.join(root, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    }
    return root;
};

const run = (root: string) =>
    execFileSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            `const m = await import(${JSON.stringify(
                patchUrl
            )}); m.patchNativeTabsA11y();`
        ],
        { cwd: root, encoding: 'utf8', stdio: 'pipe' }
    );

describe('patch-native-tabs-a11y', () => {
    afterAll(() => {
        roots.forEach((root) =>
            fs.rmSync(root, { recursive: true, force: true })
        );
    });

    it('patches bottom-tabs JS/TS files and react-native-screens UITab a11y', () => {
        const root = makeTree();
        run(root);

        const js = fs.readFileSync(path.join(root, JS_VIEW_PATH), 'utf8');
        expect(js).toContain('tabBarAccessibilityLabel,');
        expect(js).toContain(
            'tabBarItemAccessibilityLabel: tabBarAccessibilityLabel,'
        );

        const tsx = fs.readFileSync(path.join(root, TSX_VIEW_PATH), 'utf8');
        expect(tsx).toContain(
            'tabBarItemAccessibilityLabel={tabBarAccessibilityLabel}'
        );

        const dts = fs.readFileSync(path.join(root, DTS_PATH), 'utf8');
        expect(dts).toContain('tabBarAccessibilityLabel?: string;');

        const rns = fs.readFileSync(path.join(root, RNS_CTRL_PATH), 'utf8');
        expect(rns).toContain(
            'tab.accessibilityLabel = screenController.tabScreenComponentView.tabItemAccessibilityLabel;'
        );
        expect(rns).toContain(
            'tabViewController.tab.accessibilityLabel = screenView.tabItemAccessibilityLabel;'
        );
    });

    it('is idempotent when run twice', () => {
        const root = makeTree();
        run(root);
        const firstPass = Object.fromEntries(
            Object.keys(SAMPLE_FILES).map((rel) => [
                rel,
                fs.readFileSync(path.join(root, rel), 'utf8')
            ])
        );

        run(root);
        for (const [rel, expected] of Object.entries(firstPass)) {
            expect(fs.readFileSync(path.join(root, rel), 'utf8')).toBe(
                expected
            );
        }
    });

    it('fails loudly when an upstream anchor changes', () => {
        const root = makeTree({
            [JS_VIEW_PATH]: 'export function NativeBottomTabView() {}'
        });
        expect(() => run(root)).toThrow(
            /patch-native-tabs-a11y: expected anchor not found/
        );
    });
});
