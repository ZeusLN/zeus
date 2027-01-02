import RNFS from 'react-native-fs';

// Diagnostics report staging cleanup, kept in a dependency-light module so
// DataClearUtils and App can sweep cached reports without pulling in
// DiagnosticsUtils (which imports stores/Stores, react-native-share, and
// react-native-device-info).

export const DIAGNOSTICS_FILE_PREFIX = 'zeus-diagnostics-';
export const DIAGNOSTICS_FILE_SUFFIX = '.txt';

// How old a staged diagnostics report must be before the launch sweep removes
// it. The share flow leaves the file in cache so the mail app can read the
// attachment asynchronously; a short grace window avoids deleting an active
// attachment if the app relaunches right after sharing.
export const DIAGNOSTICS_LAUNCH_GRACE_MS = 10 * 60 * 1000;

export const isDiagnosticsReportFilename = (name: string): boolean =>
    name.startsWith(DIAGNOSTICS_FILE_PREFIX) &&
    name.endsWith(DIAGNOSTICS_FILE_SUFFIX);

/**
 * Remove staged diagnostics reports from app-private cache.
 *
 * When minAgeMs > 0, only entries known to be at least that old are removed
 * (entries without an mtime are kept, since their age cannot be determined).
 * When minAgeMs <= 0 (default, used before a new share and on wipe), every
 * matching file is removed unconditionally.
 */
export const purgeDiagnosticsReports = async (
    minAgeMs = 0,
    directory: string = RNFS.CachesDirectoryPath
): Promise<void> => {
    try {
        const files = await RNFS.readDir(directory);
        const cutoff = minAgeMs > 0 ? Date.now() - minAgeMs : null;
        await Promise.all(
            files
                .filter((f) => {
                    if (!isDiagnosticsReportFilename(f.name)) return false;
                    if (cutoff !== null) {
                        if (!f.mtime || f.mtime.getTime() > cutoff) {
                            return false;
                        }
                    }
                    return true;
                })
                .map((f) => RNFS.unlink(f.path).catch(() => {}))
        );
    } catch (e) {
        // ignore
    }
};
