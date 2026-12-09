import { device, expect } from 'detox';

import {
    createSelfCustodialWallet,
    WALLET_START_TIMEOUT_MS
} from '../../flows/wallet';
import { relaunchApp } from '../../helpers/app';
import { byText, waitForVisible } from '../../helpers/elements';
import { t } from '../../helpers/locale';
import MenuScreen from '../../screens/MenuScreen';
import PinPad from '../../screens/PinPad';
import SecurityScreen from '../../screens/SecurityScreen';
import SettingsScreen from '../../screens/SettingsScreen';
import WalletScreen from '../../screens/WalletScreen';

const PIN = '1357';
const WRONG_PIN = '2468';

// The tests share one fresh install and run in order, each starting where the
// previous one left off. The backup and its PIN prompt are covered in
// backup.e2e.ts.
describe('Wallet security', () => {
    beforeAll(async () => {
        await createSelfCustodialWallet();
    });

    describe('PIN', () => {
        it('offers a PIN in the security settings', async () => {
            await WalletScreen.menuButton.tap();
            await MenuScreen.waitUntilDisplayedWithWallet();
            await MenuScreen.settingsButton.tap();
            await SettingsScreen.waitUntilDisplayed();
            await SettingsScreen.securityButton.tap();

            await waitForVisible(SecurityScreen.option('SetPin'));
        });

        it('asks for a new PIN', async () => {
            await SecurityScreen.option('SetPin').tap();

            await waitForVisible(byText(t('views.Settings.SetPin.createPin')));
        });

        it('asks to confirm the PIN', async () => {
            await PinPad.enterAndSubmit(PIN);

            await waitForVisible(byText(t('views.Settings.SetPin.confirmPin')));
        });

        it('starts over when the confirmation does not match', async () => {
            await PinPad.enter(WRONG_PIN);

            await waitForVisible(byText(t('views.Settings.SetPin.noMatch')));
            await expect(
                byText(t('views.Settings.SetPin.createPin'))
            ).toBeVisible();
        });

        it('saves a confirmed PIN', async () => {
            await PinPad.enterAndSubmit(PIN);
            await waitForVisible(byText(t('views.Settings.SetPin.confirmPin')));
            await PinPad.enter(PIN);

            await waitForVisible(SecurityScreen.option('DeletePin'));
            await expect(SecurityScreen.option('SetPin')).toBeVisible();
        });
    });

    // The node starts again after a restart and keeps the app busy, so these
    // steps don't wait for the app to go idle.
    describe('lock', () => {
        beforeAll(async () => {
            await device.disableSynchronization();
        });

        afterAll(async () => {
            await device.enableSynchronization();
        });

        it('asks for the PIN after a restart', async () => {
            await relaunchApp();

            await waitForVisible(byText(t('views.Lockscreen.pin')));
        });

        it('rejects a wrong PIN and counts the attempt', async () => {
            await PinPad.enterAndSubmit(WRONG_PIN);

            await waitForVisible(
                byText(
                    `${t('views.Lockscreen.incorrectPin')}\n4 ${t(
                        'views.Lockscreen.authenticationAttempts'
                    )}`
                )
            );
        });

        it('unlocks the wallet with the right PIN', async () => {
            await PinPad.enterAndSubmit(PIN);

            await waitForVisible(
                WalletScreen.tab('Balance'),
                WALLET_START_TIMEOUT_MS
            );
        });
    });
});
