import { TEST_IDS } from '../../utils/TestIds';
import { byId, waitForVisible } from '../helpers/elements';

// The list of wallets, opened from the wallet header.
class WalletsScreen {
    // Positions start at 1, in the order the list shows the wallets.
    settingsButton(position: number) {
        return byId(TEST_IDS.wallets.settingsButton(position));
    }

    async waitUntilDisplayed(): Promise<void> {
        await waitForVisible(this.settingsButton(1));
    }
}

export default new WalletsScreen();
