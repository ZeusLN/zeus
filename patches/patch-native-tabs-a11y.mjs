// Forward tabBarAccessibilityLabel to native bottom tab items on iOS.
//
// @react-navigation/bottom-tabs 7.22.x exposes tabBarAccessibilityLabel on the
// JS tab bar, and react-native-screens 4.31.x already accepts
// tabBarItemAccessibilityLabel on Tabs.Screen, but NativeBottomTabView does not
// forward the option yet. Without it, setting tabBarLabel: '' for icon-only
// tabs leaves VoiceOver with an empty title and no accessibility label.
//
// In react-native-screens 4.31.x, RNSTabBarController.mm sets
// accessibilityLabel/accessibilityIdentifier on UITabBarItem, but not on the
// iOS 26 UITab instance. Mirror both properties onto UITab as well so VoiceOver
// announces the label on both the legacy UITabBarItem and iOS 26 UITab paths.

import fs from 'fs';

const FILE_PATCHES = [
    {
        path: './node_modules/@react-navigation/bottom-tabs/lib/module/unstable/NativeBottomTabView.native.js',
        replacements: [
            {
                original:
                    '    title,\n    tabBarLabel,\n    tabBarLabelPositionAdjustment,',
                replacement:
                    '    title,\n    tabBarLabel,\n    tabBarAccessibilityLabel,\n    tabBarLabelPositionAdjustment,'
            },
            {
                original:
                    '    badgeValue: tabBarBadge?.toString(),\n    title: tabTitle,',
                replacement:
                    '    badgeValue: tabBarBadge?.toString(),\n    title: tabTitle,\n    tabBarItemAccessibilityLabel: tabBarAccessibilityLabel,'
            }
        ]
    },
    {
        path: './node_modules/@react-navigation/bottom-tabs/src/unstable/NativeBottomTabView.native.tsx',
        replacements: [
            {
                original:
                    '    title,\n    tabBarLabel,\n    tabBarLabelPositionAdjustment,',
                replacement:
                    '    title,\n    tabBarLabel,\n    tabBarAccessibilityLabel,\n    tabBarLabelPositionAdjustment,'
            },
            {
                original:
                    '      badgeValue={tabBarBadge?.toString()}\n      title={tabTitle}',
                replacement:
                    '      badgeValue={tabBarBadge?.toString()}\n      title={tabTitle}\n      tabBarItemAccessibilityLabel={tabBarAccessibilityLabel}'
            }
        ]
    },
    {
        path: './node_modules/@react-navigation/bottom-tabs/lib/typescript/src/unstable/types.d.ts',
        replacements: [
            {
                original: '    tabBarLabel?: string;',
                replacement:
                    '    tabBarLabel?: string;\n    /**\n     * Accessibility label for the tab button.\n     */\n    tabBarAccessibilityLabel?: string;'
            }
        ]
    },
    {
        path: './node_modules/@react-navigation/bottom-tabs/src/unstable/types.tsx',
        replacements: [
            {
                original: '  tabBarLabel?: string;',
                replacement:
                    '  tabBarLabel?: string;\n\n  /**\n   * Accessibility label for the tab button.\n   */\n  tabBarAccessibilityLabel?: string;'
            }
        ]
    },
    {
        path: './node_modules/react-native-screens/ios/tabs/host/RNSTabBarController.mm',
        replacements: [
            {
                original:
                    '  UITab *tab = [self makeTabForTabScreenController:screenController];\n  [self disableUserCustomizationOfTab:tab];\n  return tab;',
                replacement:
                    '  UITab *tab = [self makeTabForTabScreenController:screenController];\n  [self disableUserCustomizationOfTab:tab];\n  tab.accessibilityIdentifier = screenController.tabScreenComponentView.tabItemTestID;\n  tab.accessibilityLabel = screenController.tabScreenComponentView.tabItemAccessibilityLabel;\n  return tab;'
            },
            {
                original:
                    '    tabViewController.tabBarItem.accessibilityIdentifier = screenView.tabItemTestID;\n    tabViewController.tabBarItem.accessibilityLabel = screenView.tabItemAccessibilityLabel;',
                replacement:
                    '    tabViewController.tabBarItem.accessibilityIdentifier = screenView.tabItemTestID;\n    tabViewController.tabBarItem.accessibilityLabel = screenView.tabItemAccessibilityLabel;\n#if RNS_UITAB_API_SDK_AVAILABLE\n    if (RNS_UITAB_API_ENABLED) {\n      tabViewController.tab.accessibilityIdentifier = screenView.tabItemTestID;\n      tabViewController.tab.accessibilityLabel = screenView.tabItemAccessibilityLabel;\n    }\n#endif // RNS_UITAB_API_SDK_AVAILABLE'
            }
        ]
    }
];

export function patchNativeTabsA11y() {
    console.log(
        'Patching native bottom tabs for tabBarAccessibilityLabel support'
    );

    for (const { path, replacements } of FILE_PATCHES) {
        if (!fs.existsSync(path)) {
            console.log(`  - Skipping: ${path} not found`);
            continue;
        }

        let content = fs.readFileSync(path, 'utf8');
        let changed = false;

        for (const { original, replacement } of replacements) {
            if (content.includes(replacement)) {
                continue;
            }

            if (!content.includes(original)) {
                throw new Error(
                    `patch-native-tabs-a11y: expected anchor not found in ${path}. ` +
                        'Check whether @react-navigation/bottom-tabs or react-native-screens was upgraded and this patch can be dropped.'
                );
            }

            content = content.replace(original, replacement);
            changed = true;
        }

        if (changed) {
            fs.writeFileSync(path, content);
            console.log(`  - Patched ${path}`);
        } else {
            console.log(`  - Already patched: ${path}`);
        }
    }
}
