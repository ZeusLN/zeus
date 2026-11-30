// Stable element identifiers shared by the views and the Detox E2E suite in
// e2e/. Tests select elements through these rather than visible text, so a
// copy change or a translation cannot break them.
export const TEST_IDS = {
    header: {
        backButton: 'header.backButton',
        closeButton: 'header.closeButton'
    },
    infoModal: {
        content: 'infoModal.content'
    },
    introSplash: {
        languageButton: 'introSplash.languageButton',
        advancedSetupButton: 'introSplash.advancedSetupButton',
        getStartedButton: 'introSplash.getStartedButton'
    },
    language: {
        searchInput: 'language.searchInput',
        option: (locale: string) => `language.option.${locale}`
    },
    menu: {
        addWalletButton: 'menu.addWalletButton',
        selectedWalletButton: 'menu.selectedWalletButton',
        settingsButton: 'menu.settingsButton',
        backupButton: 'menu.backupButton',
        contactsButton: 'menu.contactsButton'
    },
    onboarding: {
        recommendedButton: 'onboarding.recommendedButton',
        questionnaireButton: 'onboarding.questionnaireButton'
    },
    walletSetup: {
        createWalletButton: 'walletSetup.createWalletButton',
        connectRemoteNodeButton: 'walletSetup.connectRemoteNodeButton'
    },
    walletType: {
        selfCustodyButton: 'walletType.selfCustodyButton',
        selfCustodyInfoButton: 'walletType.selfCustodyInfoButton',
        ecashButton: 'walletType.ecashButton',
        ecashInfoButton: 'walletType.ecashInfoButton'
    },
    nodeChoice: {
        ldkNodeButton: 'nodeChoice.ldkNodeButton',
        ldkNodeInfoButton: 'nodeChoice.ldkNodeInfoButton',
        embeddedLndButton: 'nodeChoice.embeddedLndButton',
        embeddedLndInfoButton: 'nodeChoice.embeddedLndInfoButton',
        deviceCheck: 'nodeChoice.deviceCheck'
    },
    recommendedSettings: {
        walletTypeRow: 'recommendedSettings.walletTypeRow',
        walletTypeValue: 'recommendedSettings.walletTypeValue',
        nodeImplementationRow: 'recommendedSettings.nodeImplementationRow',
        nodeImplementationValue: 'recommendedSettings.nodeImplementationValue',
        mintSourceRow: 'recommendedSettings.mintSourceRow',
        mintSourceValue: 'recommendedSettings.mintSourceValue',
        clipboardRow: 'recommendedSettings.clipboardRow',
        clipboardValue: 'recommendedSettings.clipboardValue',
        fiatRow: 'recommendedSettings.fiatRow',
        fiatValue: 'recommendedSettings.fiatValue',
        createWalletButton: 'recommendedSettings.createWalletButton'
    },
    mintDiscovery: {
        option: (mode: string) => `mintDiscovery.option.${mode}`,
        npubInput: 'mintDiscovery.npubInput',
        npubError: 'mintDiscovery.npubError',
        fetchMintsButton: 'mintDiscovery.fetchMintsButton',
        selectButton: 'mintDiscovery.selectButton'
    },
    walletSettings: {
        clipboardLabel: 'walletSettings.clipboardLabel',
        clipboardSwitch: 'walletSettings.clipboardSwitch',
        fiatSwitch: 'walletSettings.fiatSwitch',
        fiatRatesSourceDropdown: 'walletSettings.fiatRatesSourceDropdown',
        selectCurrencyRow: 'walletSettings.selectCurrencyRow',
        selectCurrencyValue: 'walletSettings.selectCurrencyValue',
        securityRow: 'walletSettings.securityRow',
        createWalletButton: 'walletSettings.createWalletButton'
    },
    selectCurrency: {
        searchInput: 'selectCurrency.searchInput',
        option: (currency: string) => `selectCurrency.option.${currency}`
    },
    amountKeypad: {
        amount: 'amountKeypad.amount',
        confirmButton: 'amountKeypad.confirmButton'
    },
    pinPad: {
        key: (digit: string) => `pinPad.key.${digit}`,
        decimal: 'pinPad.decimal',
        delete: 'pinPad.delete',
        clear: 'pinPad.clear',
        submit: 'pinPad.submit'
    },
    keypad: {
        amount: 'keypad.amount',
        ecashToggle: 'keypad.ecashToggle',
        unitToggle: 'keypad.unitToggle',
        requestButton: 'keypad.requestButton',
        editButton: 'keypad.editButton',
        sendButton: 'keypad.sendButton',
        amountShortcut: (amount: string) => `keypad.amountShortcut.${amount}`,
        sendBitcoinOption: 'keypad.sendBitcoinOption',
        sendEcashOption: 'keypad.sendEcashOption',
        mintPicker: 'keypad.mintPicker'
    },
    currencySelectorModal: {
        content: 'currencySelectorModal.content'
    },
    currencyList: {
        option: (currency: string) => `currencyList.option.${currency}`
    },
    wallet: {
        tab: (name: string) => `wallet.tab.${name}`,
        activityButton: 'wallet.activityButton'
    },
    walletHeader: {
        menuButton: 'walletHeader.menuButton',
        walletsButton: 'walletHeader.walletsButton'
    },
    mints: {
        addButton: 'mints.addButton'
    },
    addMint: {
        urlInput: 'addMint.urlInput',
        submitButton: 'addMint.submitButton'
    },
    mint: {
        addButton: 'mint.addButton'
    },
    settings: {
        privacyButton: 'settings.privacyButton',
        securityButton: 'settings.securityButton',
        currencyButton: 'settings.currencyButton',
        displayButton: 'settings.displayButton',
        paymentsButton: 'settings.paymentsButton',
        invoicesButton: 'settings.invoicesButton',
        ecashButton: 'settings.ecashButton',
        networkingButton: 'settings.networkingButton',
        lspButton: 'settings.lspButton',
        channelsButton: 'settings.channelsButton',
        posButton: 'settings.posButton'
    },
    pos: {
        scrollView: 'pos.scrollView',
        modeDropdown: 'pos.modeDropdown',
        squareAccessTokenInput: 'pos.squareAccessTokenInput',
        squareLocationIdInput: 'pos.squareLocationIdInput',
        squareDevModeSwitch: 'pos.squareDevModeSwitch',
        merchantNameInput: 'pos.merchantNameInput',
        confirmationDropdown: 'pos.confirmationDropdown',
        defaultViewDropdown: 'pos.defaultViewDropdown',
        disableTipsSwitch: 'pos.disableTipsSwitch',
        showKeypadSwitch: 'pos.showKeypadSwitch',
        taxInput: 'pos.taxInput',
        page: (screen: string) => `pos.page.${screen}`
    },
    channelsSettings: {
        announceLabel: 'channelsSettings.announceLabel',
        announceSwitch: 'channelsSettings.announceSwitch'
    },
    lspServices: {
        option: (screen: string) => `lspServices.option.${screen}`
    },
    lsp: {
        enableSwitch: 'lsp.enableSwitch',
        hostInput: 'lsp.hostInput',
        accessKeyInput: 'lsp.accessKeyInput',
        resetButton: 'lsp.resetButton'
    },
    ecashSettings: {
        enableSwitch: 'ecashSettings.enableSwitch',
        multiMintSwitch: 'ecashSettings.multiMintSwitch',
        mintsRow: 'ecashSettings.mintsRow',
        loading: 'ecashSettings.loading'
    },
    networking: {
        offlineCheckSwitch: 'networking.offlineCheckSwitch',
        status: 'networking.status'
    },
    payments: {
        feeLimitInput: 'payments.feeLimitInput',
        feePercentageInput: 'payments.feePercentageInput',
        slideToPayThresholdInput: 'payments.slideToPayThresholdInput',
        timeoutInput: 'payments.timeoutInput',
        mempoolRatesSwitch: 'payments.mempoolRatesSwitch',
        preferredMempoolRateDropdown: 'payments.preferredMempoolRateDropdown'
    },
    invoices: {
        memoLabel: 'invoices.memoLabel',
        memoInput: 'invoices.memoInput',
        receiverNameLabel: 'invoices.receiverNameLabel',
        receiverNameInput: 'invoices.receiverNameInput',
        defaultInvoiceTypeLabel: 'invoices.defaultInvoiceTypeLabel',
        defaultInvoiceTypeDropdown: 'invoices.defaultInvoiceTypeDropdown',
        expiryInput: 'invoices.expiryInput',
        timePeriodDropdown: 'invoices.timePeriodDropdown'
    },
    privacy: {
        blockExplorerDropdown: 'privacy.blockExplorerDropdown',
        customBlockExplorerInput: 'privacy.customBlockExplorerInput',
        clipboardLabel: 'privacy.clipboardLabel',
        clipboardSwitch: 'privacy.clipboardSwitch',
        lurkerModeLabel: 'privacy.lurkerModeLabel',
        lurkerModeSwitch: 'privacy.lurkerModeSwitch',
        mempoolRatesSwitch: 'privacy.mempoolRatesSwitch',
        mempoolInstanceDropdown: 'privacy.mempoolInstanceDropdown',
        customMempoolInstanceInput: 'privacy.customMempoolInstanceInput'
    },
    display: {
        themeDropdown: 'display.themeDropdown',
        defaultViewDropdown: 'display.defaultViewDropdown',
        displayNicknameSwitch: 'display.displayNicknameSwitch',
        bigKeypadButtonsSwitch: 'display.bigKeypadButtonsSwitch',
        showAllDecimalPlacesSwitch: 'display.showAllDecimalPlacesSwitch',
        removeDecimalSpacesSwitch: 'display.removeDecimalSpacesSwitch',
        showMillisatoshiAmountsSwitch: 'display.showMillisatoshiAmountsSwitch',
        selectNodeOnStartupSwitch: 'display.selectNodeOnStartupSwitch',
        dateTimeButton: 'display.dateTimeButton'
    },
    dateTime: {
        dateFormatDropdown: 'dateTime.dateFormatDropdown',
        timeFormatDropdown: 'dateTime.timeFormatDropdown',
        showSecondsSwitch: 'dateTime.showSecondsSwitch'
    },
    currency: {
        fiatSwitch: 'currency.fiatSwitch',
        ratesSourceDropdown: 'currency.ratesSourceDropdown',
        selectCurrencyRow: 'currency.selectCurrencyRow',
        selectCurrencyLabel: 'currency.selectCurrencyLabel'
    },
    security: {
        option: (screenOrAction: string) => `security.option.${screenOrAction}`,
        biometricsSwitch: 'security.biometricsSwitch',
        scramblePinSwitch: 'security.scramblePinSwitch',
        loginBackgroundSwitch: 'security.loginBackgroundSwitch'
    },
    setPassword: {
        passwordInput: 'setPassword.passwordInput',
        confirmInput: 'setPassword.confirmInput',
        saveButton: 'setPassword.saveButton'
    },
    lockscreen: {
        passwordInput: 'lockscreen.passwordInput'
    },
    seed: {
        understandButton: 'seed.understandButton',
        word: (position: number) => `seed.word.${position}`,
        backupCompleteButton: 'seed.backupCompleteButton',
        copyButton: 'seed.copyButton',
        qrButton: 'seed.qrButton',
        copyConfirmButton: 'seed.copyConfirmButton',
        copyCancelButton: 'seed.copyCancelButton'
    },
    wallets: {
        settingsButton: (position: number) =>
            `wallets.settingsButton.${position}`
    },
    contacts: {
        addButton: 'contacts.addButton'
    },
    addContact: {
        nameInput: 'addContact.nameInput',
        lightningAddressInput: 'addContact.lightningAddressInput',
        saveButton: 'addContact.saveButton'
    },
    walletConfiguration: {
        interfaceDropdown: 'walletConfiguration.interfaceDropdown',
        hostInput: 'walletConfiguration.hostInput',
        lndhubUrlInput: 'walletConfiguration.lndhubUrlInput',
        backUpButton: 'walletConfiguration.backUpButton',
        scrollView: 'walletConfiguration.scrollView',
        seedLengthDropdown: 'walletConfiguration.seedLengthDropdown',
        createLdkWalletButton: 'walletConfiguration.createLdkWalletButton'
    }
};
