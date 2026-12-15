// Fix Swift override nullability in react-native-vision-camera 4.7.3 for RN 0.89+
//
// RN 0.89 added nullability annotations to RCTBridgeModule.h (commit 08f96fefe4),
// making constantsToExport and methodQueue nonnull. VisionCamera 4.7.3 (the final
// 4.x release) declares both overrides with implicitly unwrapped optional types,
// which fails to compile under Swift with Xcode 27 / RN 0.89.

import fs from 'fs';

const PATCHES = [
    {
        path: './node_modules/react-native-vision-camera/ios/React/CameraDevicesManager.swift',
        original: 'override func constantsToExport() -> [AnyHashable: Any]! {',
        replacement:
            'override func constantsToExport() -> [AnyHashable: Any] {'
    },
    {
        path: './node_modules/react-native-vision-camera/ios/React/CameraViewManager.swift',
        original: 'override var methodQueue: DispatchQueue! {',
        replacement: 'override var methodQueue: DispatchQueue {'
    }
];

export function patchVisionCameraNullability() {
    console.log(
        'Patching react-native-vision-camera Swift overrides for RN 0.89+'
    );

    for (const { path, original, replacement } of PATCHES) {
        if (!fs.existsSync(path)) {
            console.log(`  - Skipping: ${path} not found`);
            continue;
        }

        const content = fs.readFileSync(path, 'utf8');
        if (content.includes(replacement)) {
            console.log(`  - Already patched: ${path}`);
            continue;
        }

        if (!content.includes(original)) {
            throw new Error(
                `patch-vision-camera-nullability: expected signature not found in ${path}. ` +
                    'react-native-vision-camera may have been upgraded; check whether this patch can be dropped.'
            );
        }

        fs.writeFileSync(path, content.replace(original, replacement));
        console.log(`  - Patched ${path}`);
    }
}
