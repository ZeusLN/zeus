jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));

const mockEnLocale: Record<string, string> = require('../../locales/en.json');
let mockActiveLocaleTable: Record<string, string> = mockEnLocale;

jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) =>
        mockActiveLocaleTable[key] || mockEnLocale[key]
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../../components/AmountInput', () => ({
    __esModule: true,
    default: 'AmountInput',
    getSatAmount: (amount: string) => Number(amount)
}));
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" onPress={onPress} disabled={disabled}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../components/EcashMintPicker', () => 'EcashMintPicker');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage',
    WarningMessage: 'WarningMessage'
}));
jest.mock('../../components/Text', () => {
    const { Text } = require('react-native');
    return ({ children }: any) => <Text>{children}</Text>;
});
jest.mock('../../components/TextInput', () => 'TextInput');
jest.mock('../../models/CashuToken', () => ({}));
jest.mock('../../stores/CashuStore', () => ({}));
jest.mock('../../stores/ContactStore', () => ({}));

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import SendEcash, { SendEcashParams } from './SendEcash';

const ptBR: Record<string, string> = require('../../locales/pt_BR.json');
const de: Record<string, string> = require('../../locales/de.json');
const ja: Record<string, string> = require('../../locales/ja.json');

const PUBKEY =
    '02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const FIXED_NOW_MS = 1_750_000_000_000;
const FIXED_NOW_SEC = Math.floor(FIXED_NOW_MS / 1000);

describe('SendEcash P2PK locktime', () => {
    let dateNowSpy: jest.SpyInstance;

    beforeEach(() => {
        mockActiveLocaleTable = mockEnLocale;
        dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_NOW_MS);
    });

    afterEach(() => {
        dateNowSpy.mockRestore();
        jest.clearAllMocks();
    });

    const mountAndApplyLock = async (
        localeTable: Record<string, string>,
        lockParams: SendEcashParams
    ) => {
        mockActiveLocaleTable = localeTable;
        let focusHandler: (() => void) | undefined;
        const mintToken = jest.fn().mockResolvedValue(undefined);
        const route: { params: SendEcashParams } = {
            params: { amount: '1000' }
        };
        const navigation = {
            addListener: jest.fn((event: string, cb: () => void) => {
                if (event === 'focus') focusHandler = cb;
                return jest.fn();
            }),
            setParams: jest.fn((next: SendEcashParams) => {
                route.params = next;
            }),
            replaceParams: jest.fn((next: SendEcashParams) => {
                route.params = next;
            }),
            navigate: jest.fn(),
            popTo: jest.fn()
        };

        const view = await render(
            <SendEcash
                exitSetup={jest.fn()}
                navigation={navigation as any}
                route={route as any}
                CashuStore={
                    {
                        clearToken: jest.fn(),
                        mintToken,
                        mintingToken: false,
                        loading: false,
                        loadingMsg: '',
                        isOffline: false,
                        error_msg: undefined
                    } as any
                }
                ContactStore={{} as any}
            />
        );

        route.params = {
            ...route.params,
            pubkey: PUBKEY,
            fromLockSettings: true,
            ...lockParams
        };
        await act(async () => {
            focusHandler?.();
        });

        return { view, mintToken, navigation };
    };

    const pressSend = async (localeTable: Record<string, string>) => {
        const label =
            localeTable['cashu.sendEcash'] || mockEnLocale['cashu.sendEcash'];
        await fireEvent.press(screen.getByRole('button', { name: label }));
    };

    it('forwards lockTime for 1 Week preset in pt_BR while displaying "1 semana"', async () => {
        const { mintToken } = await mountAndApplyLock(ptBR, {
            duration: '1w',
            showCustomDuration: false
        });

        expect(screen.getByText('02aaaa...aaaa (1 semana)')).toBeOnTheScreen();

        await pressSend(ptBR);

        expect(mintToken).toHaveBeenCalledWith({
            memo: '',
            value: '1000',
            pubkey: PUBKEY,
            lockTime: FIXED_NOW_SEC + 604800
        });
    });

    it('forwards lockTime for 1 Day preset in de and ja', async () => {
        const { view, mintToken } = await mountAndApplyLock(de, {
            duration: '1d',
            showCustomDuration: false
        });
        expect(screen.getByText('02aaaa...aaaa (1 Tag)')).toBeOnTheScreen();
        await pressSend(de);
        expect(mintToken).toHaveBeenCalledWith(
            expect.objectContaining({
                pubkey: PUBKEY,
                lockTime: FIXED_NOW_SEC + 86400
            })
        );
        await view.unmount();

        const jaResult = await mountAndApplyLock(ja, {
            duration: '1d',
            showCustomDuration: false
        });
        expect(screen.getByText('02aaaa...aaaa (1日)')).toBeOnTheScreen();
        await pressSend(ja);
        expect(jaResult.mintToken).toHaveBeenCalledWith(
            expect.objectContaining({
                pubkey: PUBKEY,
                lockTime: FIXED_NOW_SEC + 86400
            })
        );
    });

    it('omits lockTime for Forever preset in pt_BR', async () => {
        const { mintToken } = await mountAndApplyLock(ptBR, {
            duration: 'forever',
            showCustomDuration: false
        });

        expect(
            screen.getByText('02aaaa...aaaa (Para sempre)')
        ).toBeOnTheScreen();

        await pressSend(ptBR);

        expect(mintToken).toHaveBeenCalledWith({
            memo: '',
            value: '1000',
            pubkey: PUBKEY,
            lockTime: undefined
        });
    });

    it('forwards lockTime and formats singular/plural custom durations in pt_BR and de', async () => {
        const singular = await mountAndApplyLock(ptBR, {
            duration: 'custom:1:months',
            showCustomDuration: true,
            customDurationValue: '1',
            customDurationUnit: 'months'
        });
        expect(screen.getByText('02aaaa...aaaa (1 Mês)')).toBeOnTheScreen();
        await pressSend(ptBR);
        expect(singular.mintToken).toHaveBeenCalledWith(
            expect.objectContaining({
                pubkey: PUBKEY,
                lockTime: FIXED_NOW_SEC + 2592000
            })
        );
        await singular.view.unmount();

        const plural = await mountAndApplyLock(de, {
            duration: 'custom:2:hours',
            showCustomDuration: true,
            customDurationValue: '2',
            customDurationUnit: 'hours'
        });
        expect(screen.getByText('02aaaa...aaaa (2 Stunden)')).toBeOnTheScreen();
        await pressSend(de);
        expect(plural.mintToken).toHaveBeenCalledWith(
            expect.objectContaining({
                pubkey: PUBKEY,
                lockTime: FIXED_NOW_SEC + 7200
            })
        );
    });
});
