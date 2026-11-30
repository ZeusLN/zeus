import { waitFor } from 'detox';

import { TEST_IDS } from '../../utils/TestIds';
import { byId, E2EElement, waitForVisible } from '../helpers/elements';

const IDS = TEST_IDS.seed;

const REVEAL_TIMEOUT_MS = 5000;

// Shown in place of each recovery word until its pane is tapped.
export const HIDDEN_WORD = '********';

// The text, or the accessibility label of a button, as iOS reports it.
// Button titles are upper-cased on screen.
export const labelOf = async (target: E2EElement): Promise<string> => {
    const attributes = (await target.getAttributes()) as {
        text?: string;
        label?: string;
    };
    return attributes.text ?? attributes.label ?? '';
};

class SeedScreen {
    get understandButton() {
        return byId(IDS.understandButton);
    }

    get backupCompleteButton() {
        return byId(IDS.backupCompleteButton);
    }

    // The skull in the header, which offers to copy the phrase. Shown only
    // once the warning is accepted.
    get copyButton() {
        return byId(IDS.copyButton);
    }

    // The QR export in the header. Not offered for LDK Node phrases.
    get qrButton() {
        return byId(IDS.qrButton);
    }

    // The copy warning's buttons.
    get copyConfirmButton() {
        return byId(IDS.copyConfirmButton);
    }

    get copyCancelButton() {
        return byId(IDS.copyCancelButton);
    }

    // Positions start at 1, as the screen numbers the words.
    word(position: number) {
        return byId(IDS.word(position));
    }

    async waitUntilDisplayed(): Promise<void> {
        await waitForVisible(this.understandButton);
    }

    // Accepts the warning and waits for the hidden words.
    async acceptWarning(): Promise<void> {
        await this.understandButton.tap();
        await waitForVisible(this.word(1));
    }

    // Reveals each word in turn, reads it, and hides it again, so the
    // screen is left as it was. Reads one at a time: Detox runs one query at
    // a time. Each step waits for the pane to change, so it also works while
    // a busy node keeps synchronization off.
    async readPhrase(length: number): Promise<string[]> {
        const words: string[] = [];
        for (let position = 1; position <= length; position++) {
            const word = this.word(position);
            await waitForVisible(word);
            await word.tap();
            await waitFor(word)
                .not.toHaveText(HIDDEN_WORD)
                .withTimeout(REVEAL_TIMEOUT_MS);
            words.push(await labelOf(word));
            await word.tap();
            await waitFor(word)
                .toHaveText(HIDDEN_WORD)
                .withTimeout(REVEAL_TIMEOUT_MS);
        }
        return words;
    }
}

export default new SeedScreen();
