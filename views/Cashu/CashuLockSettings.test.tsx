jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => {
    const { Pressable, Text, View } = require('react-native');
    return {
        Chip: 'Chip',
        Icon: 'Icon',
        ButtonGroup: ({ buttons, selectedIndex, onPress }: any) => (
            <View
                testID="duration-button-group"
                accessibilityValue={{ now: selectedIndex }}
            >
                {(buttons || []).map((label: string, idx: number) => (
                    <Pressable
                        key={`${idx}-${label}`}
                        testID={`duration-option-${idx}`}
                        accessibilityState={{ selected: idx === selectedIndex }}
                        onPress={() => onPress(idx)}
                    >
                        <Text>{label}</Text>
                    </Pressable>
                ))}
            </View>
        )
    };
});
jest.mock('@react-native-clipboard/clipboard', () => ({
    getString: jest.fn()
}));
jest.mock('../../utils/AddressUtils', () => ({
    isValidLightningPubKey: (pubkey: string) => /^02a{64}$/.test(pubkey)
}));
let mockActiveLocaleTable: Record<string, string> | null = null;
const mockEnLocale: Record<string, string> = require('../../locales/en.json');

jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) =>
        mockActiveLocaleTable
            ? mockActiveLocaleTable[key] || mockEnLocale[key]
            : key
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Text', () => {
    const { Text } = require('react-native');
    return ({ children }: any) => <Text>{children}</Text>;
});
jest.mock('../../components/TextInput', () => {
    const { TextInput } = require('react-native');
    return (props: any) => <TextInput {...props} />;
});
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress }: any) => (
        <Pressable role="button" onPress={onPress}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: any) => <Text>{message}</Text>
    };
});
jest.mock('../../components/DropdownSetting', () => {
    const { Pressable, Text, View } = require('react-native');
    return ({ selectedValue, values, onValueChange }: any) => (
        <View
            testID="unit-dropdown"
            accessibilityValue={{ text: selectedValue }}
        >
            {(values || []).map((item: any) => (
                <Pressable
                    key={item.key}
                    testID={`unit-option-${item.value}`}
                    onPress={() => onValueChange(item.value)}
                >
                    <Text>
                        {item.translateKey
                            ? mockActiveLocaleTable
                                ? mockActiveLocaleTable[item.translateKey] ||
                                  mockEnLocale[item.translateKey]
                                : item.translateKey
                            : item.description}
                    </Text>
                </Pressable>
            ))}
        </View>
    );
});
jest.mock('../../assets/images/SVG/Scan.svg', () => 'Scan');
jest.mock('../../assets/images/SVG/PeersContact.svg', () => 'ContactIcon');
jest.mock('./SendEcash', () => ({}));

import * as React from 'react';
import Clipboard from '@react-native-clipboard/clipboard';
import { fireEvent, render, screen } from '@testing-library/react-native';
import CashuLockSettings from './CashuLockSettings';

const PUBKEY =
    '02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const renderView = async (
    clipboard: boolean,
    routeParams: Record<string, any> = {},
    navigationOverrides: Record<string, any> = {}
) => {
    const navigation = {
        navigate: jest.fn(),
        popTo: jest.fn(),
        addListener: jest.fn(),
        removeListener: jest.fn(),
        replaceParams: jest.fn(),
        ...navigationOverrides
    };
    const result = await render(
        <CashuLockSettings
            navigation={navigation as any}
            route={{ params: routeParams } as any}
            ContactStore={{} as any}
            SettingsStore={{ settings: { privacy: { clipboard } } } as any}
        />
    );
    return { ...result, navigation };
};

const pubkeyInput = () => screen.getByPlaceholderText('02abc...');
const pasteButton = () => screen.getByRole('button', { name: 'general.paste' });
const queryPasteButton = () =>
    screen.queryByRole('button', { name: 'general.paste' });

// the field turns red when the pubkey is invalid
const expectPubkeyMarked = (valid: boolean) =>
    expect(pubkeyInput()).toHaveProp(
        'textColor',
        valid ? 'theme:text' : 'theme:delete'
    );

const focusPubkey = () => fireEvent(pubkeyInput(), 'focus');

describe('CashuLockSettings clipboard', () => {
    beforeEach(() => {
        mockActiveLocaleTable = null;
        jest.clearAllMocks();
        (Clipboard.getString as jest.Mock).mockResolvedValue(PUBKEY);
    });

    describe('with clipboard reading off', () => {
        it('shows the paste button on focus without reading the clipboard', async () => {
            await renderView(false);
            expect(queryPasteButton()).not.toBeOnTheScreen();

            await focusPubkey();

            expect(Clipboard.getString).not.toHaveBeenCalled();
            expect(pasteButton()).toBeOnTheScreen();
        });

        it('shows the paste button when the field is cleared without reading the clipboard', async () => {
            await renderView(false);

            await fireEvent.changeText(pubkeyInput(), 'x');
            await fireEvent.changeText(pubkeyInput(), '');

            expect(Clipboard.getString).not.toHaveBeenCalled();
            expect(pasteButton()).toBeOnTheScreen();
        });

        it('reads the clipboard when the paste button is pressed', async () => {
            await renderView(false);
            await focusPubkey();

            await fireEvent.press(pasteButton());

            expect(Clipboard.getString).toHaveBeenCalledTimes(1);
            expect(pubkeyInput()).toHaveDisplayValue(PUBKEY);
            expectPubkeyMarked(true);
            expect(queryPasteButton()).not.toBeOnTheScreen();
        });

        it('says the clipboard is empty when paste is pressed with nothing copied', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue('');
            await renderView(false);
            await focusPubkey();

            await fireEvent.press(pasteButton());

            expect(
                screen.getByText('general.clipboardEmpty')
            ).toBeOnTheScreen();
            expect(pubkeyInput()).toHaveDisplayValue('');
            // the field was not touched, so it is not marked invalid
            expectPubkeyMarked(true);
        });

        it('treats whitespace-only clipboard text as empty', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue('  \n ');
            await renderView(false);
            await focusPubkey();

            await fireEvent.press(pasteButton());

            expect(
                screen.getByText('general.clipboardEmpty')
            ).toBeOnTheScreen();
            expect(pubkeyInput()).toHaveDisplayValue('');
        });

        it('shows the pubkey error when the clipboard holds something else', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue('not a key');
            await renderView(false);
            await focusPubkey();

            await fireEvent.press(pasteButton());

            expect(
                screen.getByText('cashu.invalidCashuPubkey')
            ).toBeOnTheScreen();
            expect(pubkeyInput()).toHaveDisplayValue('');
            expectPubkeyMarked(false);
        });

        it('reports a clipboard read failure', async () => {
            (Clipboard.getString as jest.Mock).mockRejectedValue(
                new Error('denied')
            );
            await renderView(false);
            await focusPubkey();

            await fireEvent.press(pasteButton());

            expect(
                screen.getByText('general.clipboardError')
            ).toBeOnTheScreen();
            expect(queryPasteButton()).not.toBeOnTheScreen();
        });
    });

    describe('with clipboard reading on', () => {
        it('shows the paste button when the clipboard has text', async () => {
            await renderView(true);

            await focusPubkey();

            expect(Clipboard.getString).toHaveBeenCalledTimes(1);
            expect(pasteButton()).toBeOnTheScreen();
        });

        it('hides the paste button when the clipboard is empty', async () => {
            (Clipboard.getString as jest.Mock).mockResolvedValue('');
            await renderView(true);

            await focusPubkey();

            expect(queryPasteButton()).not.toBeOnTheScreen();
        });

        it('hides the paste button when the clipboard read fails', async () => {
            (Clipboard.getString as jest.Mock).mockRejectedValue(
                new Error('denied')
            );
            await renderView(true);

            await focusPubkey();

            expect(queryPasteButton()).not.toBeOnTheScreen();
        });
    });
});

describe('CashuLockSettings lock duration', () => {
    const ptBR: Record<string, string> = require('../../locales/pt_BR.json');
    const de: Record<string, string> = require('../../locales/de.json');

    afterEach(() => {
        mockActiveLocaleTable = null;
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('renders localized preset and unit labels dynamically after module load', async () => {
        mockActiveLocaleTable = ptBR;
        const { unmount } = await renderView(false, {
            currentLockPubkey: PUBKEY
        });

        expect(screen.getByText('1 dia')).toBeOnTheScreen();
        expect(screen.getByText('1 semana')).toBeOnTheScreen();
        expect(screen.getByText('Para sempre')).toBeOnTheScreen();

        await fireEvent.press(screen.getByTestId('duration-option-3'));
        expect(screen.getByText('Semanas')).toBeOnTheScreen();
        await unmount();

        // Switching language without re-importing the module must update labels
        mockActiveLocaleTable = de;
        await renderView(false, { currentLockPubkey: PUBKEY });

        expect(screen.getByText('1 Tag')).toBeOnTheScreen();
        expect(screen.getByText('1 Woche')).toBeOnTheScreen();
        expect(screen.getByText('Unbegrenzt')).toBeOnTheScreen();
    });

    it('saves canonical preset ids regardless of active locale', async () => {
        mockActiveLocaleTable = ptBR;
        const { navigation } = await renderView(false, {
            currentLockPubkey: PUBKEY
        });

        // Pick "1 semana" (index 1) and save
        await fireEvent.press(screen.getByTestId('duration-option-1'));
        await fireEvent.press(
            screen.getByRole('button', { name: ptBR['cashu.lock'] })
        );

        expect(navigation.popTo).toHaveBeenCalledWith(
            'SendEcash',
            expect.objectContaining({
                pubkey: PUBKEY,
                duration: '1w',
                fromLockSettings: true,
                showCustomDuration: false
            })
        );
    });

    it('saves canonical "forever" preset id in non-English locales', async () => {
        mockActiveLocaleTable = ptBR;
        const { navigation } = await renderView(false, {
            currentLockPubkey: PUBKEY
        });

        await fireEvent.press(screen.getByTestId('duration-option-2'));
        await fireEvent.press(
            screen.getByRole('button', { name: ptBR['cashu.lock'] })
        );

        expect(navigation.popTo).toHaveBeenCalledWith(
            'SendEcash',
            expect.objectContaining({
                pubkey: PUBKEY,
                duration: 'forever',
                fromLockSettings: true,
                showCustomDuration: false
            })
        );
    });

    it('saves canonical custom duration encoding and unit in non-English locales', async () => {
        mockActiveLocaleTable = de;
        const { navigation } = await renderView(false, {
            currentLockPubkey: PUBKEY
        });

        await fireEvent.press(screen.getByTestId('duration-option-3'));
        await fireEvent.changeText(screen.getByPlaceholderText('1-999'), '3');
        await fireEvent.press(screen.getByTestId('unit-option-weeks'));
        await fireEvent.press(
            screen.getByRole('button', { name: de['cashu.lock'] })
        );

        expect(navigation.popTo).toHaveBeenCalledWith(
            'SendEcash',
            expect.objectContaining({
                pubkey: PUBKEY,
                duration: 'custom:3:weeks',
                fromLockSettings: true,
                showCustomDuration: true,
                customDurationValue: '3',
                customDurationUnit: 'weeks'
            })
        );
    });

    it('restores preset and custom selection by canonical value across locale changes', async () => {
        mockActiveLocaleTable = de;
        const { unmount } = await renderView(false, {
            currentLockPubkey: PUBKEY,
            currentDuration: '1w'
        });

        expect(screen.getByTestId('duration-button-group')).toHaveProp(
            'accessibilityValue',
            { now: 1 }
        );
        await unmount();

        mockActiveLocaleTable = ptBR;
        await renderView(false, {
            currentLockPubkey: PUBKEY,
            currentDuration: 'custom:4:months',
            showCustomDuration: true,
            customDurationValue: '4',
            customDurationUnit: 'months'
        });

        expect(screen.getByTestId('duration-button-group')).toHaveProp(
            'accessibilityValue',
            { now: 3 }
        );
        expect(screen.getByPlaceholderText('1-999')).toHaveDisplayValue('4');
        expect(screen.getByTestId('unit-dropdown')).toHaveProp(
            'accessibilityValue',
            { text: 'months' }
        );
    });
});
