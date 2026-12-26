jest.mock('react-native-fs', () => ({
    CachesDirectoryPath: '/cache',
    readDir: jest.fn(),
    unlink: jest.fn()
}));

import RNFS from 'react-native-fs';
import {
    DIAGNOSTICS_LAUNCH_GRACE_MS,
    isDiagnosticsReportFilename,
    purgeDiagnosticsReports
} from './DiagnosticsStagingUtils';

const mockedReadDir = RNFS.readDir as jest.Mock;
const mockedUnlink = RNFS.unlink as jest.Mock;

describe('DiagnosticsStagingUtils', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedUnlink.mockResolvedValue(undefined);
    });

    describe('isDiagnosticsReportFilename', () => {
        it('matches generated diagnostics report names and rejects others', () => {
            expect(
                isDiagnosticsReportFilename(
                    'zeus-diagnostics-20261226_120000.txt'
                )
            ).toBe(true);
            expect(isDiagnosticsReportFilename('zeus-diagnostics-.txt')).toBe(
                true
            );
            expect(isDiagnosticsReportFilename('other.txt')).toBe(false);
            expect(
                isDiagnosticsReportFilename(
                    'zeus-diagnostics-20261226_120000.zip'
                )
            ).toBe(false);
        });
    });

    describe('purgeDiagnosticsReports', () => {
        it('removes all diagnostics files unconditionally when minAgeMs is 0', async () => {
            mockedReadDir.mockResolvedValue([
                {
                    name: 'zeus-diagnostics-20261226_120000.txt',
                    path: '/cache/zeus-diagnostics-20261226_120000.txt'
                },
                {
                    name: 'zeus-diagnostics-20261225_090000.txt',
                    path: '/cache/zeus-diagnostics-20261225_090000.txt',
                    mtime: new Date()
                },
                {
                    name: 'unrelated.txt',
                    path: '/cache/unrelated.txt'
                }
            ]);

            await purgeDiagnosticsReports();

            expect(mockedReadDir).toHaveBeenCalledWith('/cache');
            expect(mockedUnlink).toHaveBeenCalledTimes(2);
            expect(mockedUnlink).toHaveBeenCalledWith(
                '/cache/zeus-diagnostics-20261226_120000.txt'
            );
            expect(mockedUnlink).toHaveBeenCalledWith(
                '/cache/zeus-diagnostics-20261225_090000.txt'
            );
        });

        it('respects minAgeMs and spares fresh files and files without mtime', async () => {
            const now = Date.now();
            const oldDate = new Date(now - DIAGNOSTICS_LAUNCH_GRACE_MS - 5000);
            const freshDate = new Date(now - 1000);

            mockedReadDir.mockResolvedValue([
                {
                    name: 'zeus-diagnostics-old.txt',
                    path: '/cache/zeus-diagnostics-old.txt',
                    mtime: oldDate
                },
                {
                    name: 'zeus-diagnostics-fresh.txt',
                    path: '/cache/zeus-diagnostics-fresh.txt',
                    mtime: freshDate
                },
                {
                    name: 'zeus-diagnostics-unknown.txt',
                    path: '/cache/zeus-diagnostics-unknown.txt'
                }
            ]);

            await purgeDiagnosticsReports(DIAGNOSTICS_LAUNCH_GRACE_MS);

            expect(mockedUnlink).toHaveBeenCalledTimes(1);
            expect(mockedUnlink).toHaveBeenCalledWith(
                '/cache/zeus-diagnostics-old.txt'
            );
        });

        it('continues removing remaining files if one unlink fails', async () => {
            mockedReadDir.mockResolvedValue([
                {
                    name: 'zeus-diagnostics-1.txt',
                    path: '/cache/zeus-diagnostics-1.txt'
                },
                {
                    name: 'zeus-diagnostics-2.txt',
                    path: '/cache/zeus-diagnostics-2.txt'
                }
            ]);
            mockedUnlink
                .mockRejectedValueOnce(new Error('EACCES'))
                .mockResolvedValueOnce(undefined);

            await expect(purgeDiagnosticsReports()).resolves.toBeUndefined();
            expect(mockedUnlink).toHaveBeenCalledTimes(2);
        });

        it('resolves cleanly when readDir rejects', async () => {
            mockedReadDir.mockRejectedValue(new Error('ENOENT'));

            await expect(purgeDiagnosticsReports()).resolves.toBeUndefined();
            expect(mockedUnlink).not.toHaveBeenCalled();
        });
    });
});
