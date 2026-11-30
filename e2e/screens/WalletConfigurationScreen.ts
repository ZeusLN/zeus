import { by, waitFor } from 'detox';

import { TEST_IDS } from '../../utils/TestIds';
import { byId, byText, E2EElement, waitForVisible } from '../helpers/elements';
import { t } from '../helpers/locale';

const IDS = TEST_IDS.walletConfiguration;

class WalletConfigurationScreen {
    get interfaceDropdown() {
        return byId(IDS.interfaceDropdown);
    }

    get hostInput() {
        return byId(IDS.hostInput);
    }

    get lndhubUrlInput() {
        return byId(IDS.lndhubUrlInput);
    }

    // Listed once the wallet has a recovery phrase: an LDK Node or embedded
    // LND wallet that has been created.
    get backUpButton() {
        return byId(IDS.backUpButton);
    }

    // A new LDK Node wallet's phrase length, under Advanced settings.
    get seedLengthDropdown() {
        return byId(IDS.seedLengthDropdown);
    }

    get advancedSettingsToggle() {
        return byText(t('general.advancedSettings'));
    }

    get createLdkWalletButton() {
        return byId(IDS.createLdkWalletButton);
    }

    // Scrolls the form down until the element shows.
    async reveal(target: E2EElement): Promise<void> {
        await waitFor(target)
            .toBeVisible()
            .whileElement(by.id(IDS.scrollView))
            .scroll(250, 'down');
    }

    async waitUntilDisplayed(): Promise<void> {
        await waitForVisible(this.interfaceDropdown);
    }

    // Opens the native picker (action sheet on iOS, dialog on Android) and
    // picks the entry with the given label from INTERFACE_KEYS.
    async selectInterface(label: string): Promise<void> {
        await this.interfaceDropdown.tap();
        await waitForVisible(byText(label));
        await byText(label).tap();
    }
}

export default new WalletConfigurationScreen();
