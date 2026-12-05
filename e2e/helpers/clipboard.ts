import { execFileSync } from 'child_process';
import { device } from 'detox';

// The simulator's pasteboard, read from the Mac through simctl, by the test
// simulator's id. iOS only. simctl pbcopy only promises its data while it
// runs, so an app on the simulator reads nothing; the suite can't write the
// pasteboard.
export const readClipboard = (): string => {
    if (device.getPlatform() !== 'ios') {
        throw new Error('The clipboard can only be read on the iOS simulator');
    }
    return execFileSync('xcrun', ['simctl', 'pbpaste', device.id], {
        encoding: 'utf8'
    });
};

export const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));

// Polls until the pasteboard holds the expected text, for a change the app
// makes on a timer or when it returns to the foreground.
export const waitForClipboard = async (
    expected: string,
    timeoutMs = 10000
): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    let current = readClipboard();
    while (current !== expected && Date.now() < deadline) {
        await sleep(500);
        current = readClipboard();
    }
    if (current !== expected) {
        throw new Error(
            `Clipboard holds ${JSON.stringify(
                current.slice(0, 20)
            )}… instead of the expected text`
        );
    }
};
