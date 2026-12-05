import { expect as jestExpect } from '@jest/globals';
import { by, device, element, expect, waitFor } from 'detox';

import { TEST_IDS } from '../../../utils/TestIds';
import { openSettingsFromWallet } from '../../flows/settings';
import {
    createSelfCustodialWallet,
    WALLET_START_TIMEOUT_MS
} from '../../flows/wallet';
import { relaunchApp } from '../../helpers/app';
import {
    readClipboard,
    sleep,
    waitForClipboard
} from '../../helpers/clipboard';
import {
    byText,
    chooseOption,
    tapUntilVisible,
    textWithin,
    waitForHidden,
    waitForVisible
} from '../../helpers/elements';
import { t } from '../../helpers/locale';
import { isValidMnemonic } from '../../helpers/mnemonic';
import { withoutSynchronization } from '../../helpers/synchronization';
import Header from '../../screens/Header';
import MenuScreen from '../../screens/MenuScreen';
import PinPad from '../../screens/PinPad';
import SecurityScreen from '../../screens/SecurityScreen';
import SeedScreen, { HIDDEN_WORD, labelOf } from '../../screens/SeedScreen';
import SettingsScreen from '../../screens/SettingsScreen';
import WalletConfigurationScreen from '../../screens/WalletConfigurationScreen';
import WalletScreen from '../../screens/WalletScreen';
import WalletsScreen from '../../screens/WalletsScreen';

const PIN = '1357';
const WRONG_PIN = '2468';

// LDK Node wallets get a 12-word phrase by default, and 24 words on request.
const TWELVE = 12;
const TWENTY_FOUR = 24;

// The app clears a copied phrase from the clipboard after a minute
// (SENSITIVE_CLIPBOARD_CLEAR_MS), so the clipboard checks wait a little longer.
const CLIPBOARD_CLEAR_WAIT_MS = 65000;

// The copy speaks of 24 words; a 12-word phrase swaps the number.
const forLength = (text: string, length: number): string =>
    length === TWELVE ? text.replace('24', '12') : text;

const seedText = (key: string, length: number) =>
    byText(forLength(t(key), length));

// A button's label starts with its icon's label (a glyph, then ", "), and
// its title shows upper-cased.
const sameText = (label: string, expected: string) =>
    jestExpect(label.toLowerCase().endsWith(expected.toLowerCase())).toBe(true);

const enterPinPrompt = () => byText(t('views.Lockscreen.pin'));

const wrongPinMessage = (attemptsLeft: number) =>
    byText(
        `${t('views.Lockscreen.incorrectPin')}\n${attemptsLeft} ${t(
            'views.Lockscreen.authenticationAttempts'
        )}`
    );

const openBackupFromMenu = async (): Promise<void> => {
    await WalletScreen.menuButton.tap();
    await MenuScreen.waitUntilDisplayedWithWallet();
    await MenuScreen.backupButton.tap();
};

const sendToBackgroundAndReturn = async (backgroundMs = 0): Promise<void> => {
    await device.sendToHome();
    if (backgroundMs) {
        await sleep(backgroundMs);
    }
    await device.launchApp({ newInstance: false });
};

// Asserts the warning is up, as for a phrase of the given length, with no
// word and no header action on screen.
const expectWarning = async (length: number): Promise<void> => {
    await waitForVisible(SeedScreen.understandButton);
    await expect(byText(t('general.warning').toUpperCase())).toBeVisible();
    await expect(seedText('views.Settings.Seed.text1', length)).toBeVisible();
    await expect(byText(t('views.Settings.Seed.text2'))).toBeVisible();
    await expect(
        byText(t('views.Settings.Seed.text3').replace('Zeus', 'ZEUS'))
    ).toBeVisible();
    await expect(byText(t('views.Settings.Seed.text4'))).toBeVisible();
    await expect(SeedScreen.word(1)).not.toExist();
    await expect(SeedScreen.copyButton).not.toExist();
    await expect(SeedScreen.qrButton).not.toExist();
    await expect(SeedScreen.backupCompleteButton).not.toExist();
};

// Asserts every word of a phrase of the given length is on screen, hidden,
// and no more.
const expectHiddenWords = async (length: number): Promise<void> => {
    for (let position = 1; position <= length; position++) {
        await expect(SeedScreen.word(position)).toHaveText(HIDDEN_WORD);
    }
    await expect(SeedScreen.word(length + 1)).not.toExist();
};

// The tests share one fresh install and run in order, each starting where the
// previous one left off. They create an LDK Node wallet, back it up from each
// entry point, and finish with a second wallet so the first one's phrase is
// backed up while it is inactive.
describe('Wallet backup', () => {
    // The first wallet's phrase, as first read from the screen.
    let phrase: string[] = [];

    beforeAll(async () => {
        await createSelfCustodialWallet();
    });

    describe('warning', () => {
        it('opens from the menu on a warning, with no lock set', async () => {
            await openBackupFromMenu();

            await expectWarning(TWELVE);
        });

        it('leaves on Back without showing the phrase', async () => {
            await Header.goBack();

            await waitForVisible(MenuScreen.backupButton);
            await expect(SeedScreen.understandButton).not.toExist();
        });

        it('warns again when reopened', async () => {
            await MenuScreen.backupButton.tap();

            await expectWarning(TWELVE);
        });
    });

    describe('recovery phrase', () => {
        it('shows twelve hidden words once the warning is accepted', async () => {
            await SeedScreen.acceptWarning();

            await expectHiddenWords(TWELVE);
            await expect(SeedScreen.understandButton).not.toExist();
            await expect(byText(t('views.Settings.Seed.text2'))).not.toExist();
        });

        it('offers to copy the phrase, but no QR export', async () => {
            await expect(SeedScreen.copyButton).toBeVisible();
            await expect(SeedScreen.qrButton).not.toExist();
        });

        it('names twelve words on the backed-up button', async () => {
            sameText(
                await labelOf(SeedScreen.backupCompleteButton),
                forLength(t('views.Settings.Seed.backupComplete'), TWELVE)
            );
        });

        it('reveals a word on a tap and hides it on the next', async () => {
            await SeedScreen.word(1).tap();
            await expect(SeedScreen.word(1)).not.toHaveText(HIDDEN_WORD);
            await expect(SeedScreen.word(2)).toHaveText(HIDDEN_WORD);

            await SeedScreen.word(1).tap();
            await expect(SeedScreen.word(1)).toHaveText(HIDDEN_WORD);
        });

        it('reveals only the words tapped', async () => {
            await SeedScreen.word(1).tap();
            await SeedScreen.word(TWELVE).tap();

            await expect(SeedScreen.word(1)).not.toHaveText(HIDDEN_WORD);
            await expect(SeedScreen.word(TWELVE)).not.toHaveText(HIDDEN_WORD);
            for (let position = 2; position < TWELVE; position++) {
                await expect(SeedScreen.word(position)).toHaveText(HIDDEN_WORD);
            }

            await SeedScreen.word(1).tap();
            await SeedScreen.word(TWELVE).tap();
            await expectHiddenWords(TWELVE);
        });

        it('is a valid BIP39 phrase', async () => {
            phrase = await SeedScreen.readPhrase(TWELVE);

            for (const word of phrase) {
                jestExpect(word).toMatch(/^[a-z]{3,8}$/);
            }
            jestExpect(isValidMnemonic(phrase)).toBe(true);
        });

        it('shows the same words when read again', async () => {
            jestExpect(await SeedScreen.readPhrase(TWELVE)).toEqual(phrase);
        });

        it('hides the words again when the screen is reopened', async () => {
            await SeedScreen.word(3).tap();
            await expect(SeedScreen.word(3)).not.toHaveText(HIDDEN_WORD);

            await Header.goBack();
            await waitForVisible(MenuScreen.backupButton);
            await MenuScreen.backupButton.tap();

            await expectWarning(TWELVE);
            await SeedScreen.acceptWarning();
            await expectHiddenWords(TWELVE);
        });
    });

    // The node keeps working after the app returns, so these steps don't
    // wait for the app to go idle.
    describe('in the background', () => {
        it('returns to the warning and hides the words', async () => {
            await SeedScreen.word(5).tap();
            await expect(SeedScreen.word(5)).not.toHaveText(HIDDEN_WORD);

            await sendToBackgroundAndReturn();

            await withoutSynchronization(async () => {
                await waitForVisible(SeedScreen.understandButton);
                await expect(SeedScreen.word(1)).not.toExist();
                await expect(SeedScreen.copyButton).not.toExist();
                await SeedScreen.acceptWarning();
                await waitFor(SeedScreen.word(5))
                    .toHaveText(HIDDEN_WORD)
                    .withTimeout(5000);
            });
        });

        it('closes the copy warning', async () => {
            await withoutSynchronization(async () => {
                await SeedScreen.copyButton.tap();
                await waitForVisible(byText(t('general.danger')));
            });

            await sendToBackgroundAndReturn();

            await withoutSynchronization(async () => {
                await waitForVisible(SeedScreen.understandButton);
                await expect(byText(t('general.danger'))).not.toExist();
                await SeedScreen.acceptWarning();
            });
        });
    });

    // The clipboard is read from the Mac through simctl, so its checks run
    // on iOS only; on Android the copy warning and its buttons still are.
    describe('copying', () => {
        const clipboardReadable = () => device.getPlatform() === 'ios';

        it('warns before copying the phrase', async () => {
            await SeedScreen.copyButton.tap();

            await waitForVisible(byText(t('general.danger')));
            await expect(
                seedText('views.Settings.Seed.dangerousText1', TWELVE)
            ).toBeVisible();
            await expect(
                byText(t('views.Settings.Seed.dangerousText2'))
            ).toBeVisible();
            sameText(
                await labelOf(SeedScreen.copyConfirmButton),
                t('views.Settings.Seed.dangerousButton')
            );
            sameText(
                await labelOf(SeedScreen.copyCancelButton),
                t('general.cancel')
            );
        });

        it('copies nothing on Cancel', async () => {
            await SeedScreen.copyCancelButton.tap();

            await waitForHidden(byText(t('general.danger')));
            await expect(SeedScreen.word(1)).toBeVisible();
            if (clipboardReadable()) {
                jestExpect(readClipboard()).not.toBe(phrase.join(' '));
            }
        });

        it('copies the phrase, separated by spaces', async () => {
            await SeedScreen.copyButton.tap();
            await waitForVisible(SeedScreen.copyConfirmButton);

            await SeedScreen.copyConfirmButton.tap();

            if (clipboardReadable()) {
                await waitForClipboard(phrase.join(' '));
            }
            jestExpect(
                (await labelOf(SeedScreen.copyConfirmButton)).toLowerCase()
            ).toContain(t('components.CopyButton.copied').toLowerCase());
        });

        it('clears the phrase from the clipboard after a minute', async () => {
            await SeedScreen.copyCancelButton.tap();
            await waitForHidden(byText(t('general.danger')));
            if (!clipboardReadable()) {
                return;
            }

            await sleep(CLIPBOARD_CLEAR_WAIT_MS);

            await waitForClipboard('');
        });

        it('clears the phrase when the minute passes in the background', async () => {
            if (!clipboardReadable()) {
                return;
            }
            await SeedScreen.copyButton.tap();
            await waitForVisible(SeedScreen.copyConfirmButton);
            await SeedScreen.copyConfirmButton.tap();
            await waitForClipboard(phrase.join(' '));

            await sendToBackgroundAndReturn(CLIPBOARD_CLEAR_WAIT_MS);

            await waitForClipboard('');
            await withoutSynchronization(async () => {
                await waitForVisible(SeedScreen.understandButton);
                await SeedScreen.acceptWarning();
            });
        });
    });

    describe('finishing', () => {
        it('returns to the wallet once the phrase is backed up', async () => {
            await withoutSynchronization(async () => {
                await SeedScreen.backupCompleteButton.tap();
                await waitForVisible(WalletScreen.tab('Balance'));
            });
            await expect(SeedScreen.understandButton).not.toExist();
        });

        it('shows the same phrase after a restart', async () => {
            await relaunchApp();

            await withoutSynchronization(async () => {
                await waitForVisible(
                    WalletScreen.menuButton,
                    WALLET_START_TIMEOUT_MS
                );
                await tapUntilVisible(
                    WalletScreen.menuButton,
                    MenuScreen.backupButton
                );
                await tapUntilVisible(
                    MenuScreen.backupButton,
                    SeedScreen.understandButton
                );
                await SeedScreen.acceptWarning();

                jestExpect(await SeedScreen.readPhrase(TWELVE)).toEqual(phrase);
            });
        });
    });

    describe('from the wallet settings', () => {
        it('opens the same phrase, on a warning', async () => {
            await withoutSynchronization(async () => {
                await Header.goBack();
                await waitForVisible(MenuScreen.selectedWalletButton);
                await tapUntilVisible(
                    MenuScreen.selectedWalletButton,
                    WalletsScreen.settingsButton(1)
                );
                await tapUntilVisible(
                    WalletsScreen.settingsButton(1),
                    WalletConfigurationScreen.backUpButton
                );
                await WalletConfigurationScreen.reveal(
                    WalletConfigurationScreen.backUpButton
                );
                await WalletConfigurationScreen.backUpButton.tap();

                await expectWarning(TWELVE);
                await SeedScreen.acceptWarning();
                await expectHiddenWords(TWELVE);
                await expect(SeedScreen.qrButton).not.toExist();
                jestExpect(await SeedScreen.readPhrase(TWELVE)).toEqual(phrase);
            });
        });

        it('returns to the wallet once backed up', async () => {
            await withoutSynchronization(async () => {
                await SeedScreen.backupCompleteButton.tap();
                await waitForVisible(WalletScreen.tab('Balance'));
            });
        });
    });

    describe('with a PIN', () => {
        beforeAll(async () => {
            await openSettingsFromWallet();
            await SettingsScreen.securityButton.tap();
            await waitForVisible(SecurityScreen.option('SetPin'));
            await SecurityScreen.option('SetPin').tap();
            await waitForVisible(byText(t('views.Settings.SetPin.createPin')));
            await PinPad.enterAndSubmit(PIN);
            await waitForVisible(byText(t('views.Settings.SetPin.confirmPin')));
            await PinPad.enter(PIN);
            await waitForVisible(SecurityScreen.option('DeletePin'));
            // Lock again whenever the app comes back from the background
            // The list redraws once the PIN is saved, and can drop a tap
            // that lands meanwhile
            await waitForVisible(SecurityScreen.loginBackgroundSwitch);
            for (let attempt = 1; ; attempt++) {
                await SecurityScreen.loginBackgroundSwitch.tap();
                try {
                    // waitFor() can't wait for a toggle value
                    await sleep(1500);
                    await expect(
                        SecurityScreen.loginBackgroundSwitch
                    ).toHaveToggleValue(true);
                    break;
                } catch (error) {
                    if (attempt === 3) {
                        throw error;
                    }
                }
            }

            await relaunchApp();
            await withoutSynchronization(async () => {
                await waitForVisible(enterPinPrompt());
                await PinPad.enterAndSubmit(PIN);
                await waitForVisible(
                    WalletScreen.menuButton,
                    WALLET_START_TIMEOUT_MS
                );
            });
        });

        it('asks for the PIN before the warning', async () => {
            await withoutSynchronization(async () => {
                await tapUntilVisible(
                    WalletScreen.menuButton,
                    MenuScreen.backupButton
                );
                // The menu can drop a tap while it slides in
                await tapUntilVisible(
                    MenuScreen.backupButton,
                    enterPinPrompt()
                );
                await expect(SeedScreen.understandButton).not.toExist();
            });
        });

        it('leaves on Back without showing the phrase', async () => {
            await withoutSynchronization(async () => {
                await Header.goBack();

                await waitForVisible(MenuScreen.backupButton);
                await expect(SeedScreen.understandButton).not.toExist();
                await expect(SeedScreen.word(1)).not.toExist();
            });
        });

        it('rejects a wrong PIN', async () => {
            await withoutSynchronization(async () => {
                await MenuScreen.backupButton.tap();
                await waitForVisible(enterPinPrompt());

                await PinPad.enterAndSubmit(WRONG_PIN);

                await waitForVisible(wrongPinMessage(4));
                await expect(SeedScreen.understandButton).not.toExist();
            });
        });

        it('opens the warning with the PIN', async () => {
            await withoutSynchronization(async () => {
                await PinPad.enterAndSubmit(PIN);

                await expectWarning(TWELVE);
                await SeedScreen.acceptWarning();
                jestExpect(await SeedScreen.readPhrase(TWELVE)).toEqual(phrase);
            });
        });

        it('locks over the phrase in the background, and hides it', async () => {
            await withoutSynchronization(async () => {
                await SeedScreen.word(2).tap();
                await waitFor(SeedScreen.word(2))
                    .not.toHaveText(HIDDEN_WORD)
                    .withTimeout(5000);
            });

            await sendToBackgroundAndReturn();

            await withoutSynchronization(async () => {
                await waitForVisible(enterPinPrompt());
                await expect(SeedScreen.word(2)).not.toBeVisible();

                await PinPad.enterAndSubmit(PIN);

                await waitForVisible(SeedScreen.understandButton);
                await expect(SeedScreen.word(2)).not.toExist();
                await SeedScreen.acceptWarning();
                await expectHiddenWords(TWELVE);
            });
        });
    });

    // A second wallet becomes the active one, so the first wallet's phrase
    // is then read from its saved configuration rather than the running node.
    describe('with a second wallet', () => {
        let secondPhrase: string[] = [];

        it('creates a second wallet with a 24-word phrase', async () => {
            await withoutSynchronization(async () => {
                await Header.goBack();
                await waitForVisible(MenuScreen.selectedWalletButton);
                await tapUntilVisible(
                    MenuScreen.selectedWalletButton,
                    WalletsScreen.settingsButton(1)
                );
                await element(by.label(t('general.add'))).tap();
                await WalletConfigurationScreen.waitUntilDisplayed();

                await WalletConfigurationScreen.reveal(
                    WalletConfigurationScreen.advancedSettingsToggle
                );
                await WalletConfigurationScreen.advancedSettingsToggle.tap();
                // The section expands on screen; there is nothing to scroll
                await waitForVisible(
                    WalletConfigurationScreen.seedLengthDropdown
                );
                await chooseOption(
                    WalletConfigurationScreen.seedLengthDropdown,
                    t('views.Settings.WalletConfiguration.seedPhraseLength.24')
                );
                // The action sheet fades out over the form after the choice
                await waitForVisible(
                    textWithin(
                        TEST_IDS.walletConfiguration.seedLengthDropdown,
                        t(
                            'views.Settings.WalletConfiguration.seedPhraseLength.24'
                        )
                    )
                );
                await sleep(1000);
                await WalletConfigurationScreen.reveal(
                    WalletConfigurationScreen.createLdkWalletButton
                );
                await WalletConfigurationScreen.createLdkWalletButton.tap();

                await waitForVisible(
                    WalletsScreen.settingsButton(2),
                    WALLET_START_TIMEOUT_MS
                );
            });
        });

        it('backs up the new active wallet’s 24 words', async () => {
            await withoutSynchronization(async () => {
                await tapUntilVisible(
                    WalletsScreen.settingsButton(2),
                    WalletConfigurationScreen.backUpButton
                );
                await WalletConfigurationScreen.reveal(
                    WalletConfigurationScreen.backUpButton
                );
                await WalletConfigurationScreen.backUpButton.tap();
                await waitForVisible(enterPinPrompt());
                await PinPad.enterAndSubmit(PIN);

                await expectWarning(TWENTY_FOUR);
                await SeedScreen.acceptWarning();
                await expectHiddenWords(TWENTY_FOUR);
                await expect(SeedScreen.qrButton).not.toExist();
                sameText(
                    await labelOf(SeedScreen.backupCompleteButton),
                    t('views.Settings.Seed.backupComplete')
                );

                secondPhrase = await SeedScreen.readPhrase(TWENTY_FOUR);
                jestExpect(isValidMnemonic(secondPhrase)).toBe(true);
                jestExpect(secondPhrase.slice(0, TWELVE)).not.toEqual(phrase);
            });
        });

        it('speaks of 24 words in the copy warning', async () => {
            await withoutSynchronization(async () => {
                await SeedScreen.copyButton.tap();
                await waitForVisible(byText(t('general.danger')));
                await expect(
                    seedText('views.Settings.Seed.dangerousText1', TWENTY_FOUR)
                ).toBeVisible();
                // The warning slides up; a tap during the slide is lost
                await sleep(1000);
                await SeedScreen.copyCancelButton.tap();
                await waitForHidden(byText(t('general.danger')));
                // and slides away again
                await sleep(1000);
            });
        });

        it('returns to the wallet once backed up', async () => {
            await withoutSynchronization(async () => {
                await SeedScreen.backupCompleteButton.tap();
                await waitForVisible(WalletScreen.menuButton);
            });
        });

        it('shows the first wallet’s own phrase while it is inactive', async () => {
            await withoutSynchronization(async () => {
                await tapUntilVisible(
                    WalletScreen.walletsButton,
                    WalletsScreen.settingsButton(1)
                );
                await WalletsScreen.settingsButton(1).tap();
                await waitForVisible(WalletConfigurationScreen.backUpButton);
                await WalletConfigurationScreen.reveal(
                    WalletConfigurationScreen.backUpButton
                );
                await WalletConfigurationScreen.backUpButton.tap();
                await waitForVisible(enterPinPrompt());
                await PinPad.enterAndSubmit(PIN);

                await expectWarning(TWELVE);
                await SeedScreen.acceptWarning();
                await expectHiddenWords(TWELVE);
                await expect(SeedScreen.qrButton).not.toExist();
                jestExpect(await SeedScreen.readPhrase(TWELVE)).toEqual(phrase);
            });
        });

        it('returns to that wallet’s settings once backed up', async () => {
            await withoutSynchronization(async () => {
                await SeedScreen.backupCompleteButton.tap();

                await waitForVisible(WalletConfigurationScreen.backUpButton);
                await expect(SeedScreen.understandButton).not.toExist();
            });
        });
    });
});
