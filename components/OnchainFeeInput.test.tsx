jest.mock('../stores/Stores', () => ({
    feeStore: {
        getOnchainFeesviaMempool: jest.fn(),
        tempFee: undefined,
        setTempFee: jest.fn()
    },
    settingsStore: {
        settings: {
            privacy: { enableMempoolRates: true },
            payments: { preferredMempoolRate: 'fastestFee' }
        }
    }
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('./LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../components/TextInput', () => 'TextInput');

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import OnchainFeeInput from './OnchainFeeInput';
import { feeStore, settingsStore } from '../stores/Stores';

const mockedGetOnchainFeesviaMempool =
    feeStore.getOnchainFeesviaMempool as jest.Mock;
const mutableSettings = settingsStore as any;

const navigation = {
    addListener: jest.fn(() => jest.fn()),
    navigate: jest.fn()
};

const renderInput = async (props: Record<string, any> = {}) => {
    const onChangeFee = jest.fn();
    const onFeeError = jest.fn();
    const element = (overrides: Record<string, any> = {}) => (
        <OnchainFeeInput
            navigation={navigation as any}
            onChangeFee={onChangeFee}
            onFeeError={onFeeError}
            {...props}
            {...overrides}
        />
    );
    await act(async () => {
        render(element());
    });
    const rerenderInput = async (overrides: Record<string, any>) => {
        await act(async () => {
            screen.rerender(element(overrides));
        });
    };
    return { onChangeFee, onFeeError, rerenderInput };
};

beforeEach(() => {
    jest.clearAllMocks();
    mutableSettings.settings = {
        privacy: { enableMempoolRates: true },
        payments: { preferredMempoolRate: 'fastestFee' }
    };
    (feeStore as any).tempFee = undefined; // Reset tempFee
    navigation.addListener.mockImplementation(() => jest.fn());
});

describe('OnchainFeeInput fee fetching', () => {
    it('treats a resolved undefined as a failure', async () => {
        mockedGetOnchainFeesviaMempool.mockResolvedValue(undefined);
        const { onChangeFee, onFeeError } = await renderInput();

        expect(onFeeError).toHaveBeenCalledWith(true);
        expect(onChangeFee).toHaveBeenCalledWith('0');
        expect(screen.getByText('views.EditFee.error')).toBeOnTheScreen();
    });

    it('treats an empty response object as a failure', async () => {
        mockedGetOnchainFeesviaMempool.mockResolvedValue({});
        const { onChangeFee, onFeeError } = await renderInput();

        expect(onFeeError).toHaveBeenCalledWith(true);
        expect(onChangeFee).toHaveBeenCalledWith('0');
        expect(screen.getByText('views.EditFee.error')).toBeOnTheScreen();
    });

    it('treats a rejected fetch the same as a resolved undefined', async () => {
        mockedGetOnchainFeesviaMempool.mockRejectedValue(new Error('offline'));
        const { onChangeFee, onFeeError } = await renderInput();

        expect(onFeeError).toHaveBeenCalledWith(true);
        expect(onChangeFee).toHaveBeenCalledWith('0');
        expect(screen.getByText('views.EditFee.error')).toBeOnTheScreen();
    });

    it('uses the preferred mempool rate', async () => {
        mutableSettings.settings.payments.preferredMempoolRate = 'halfHourFee';
        mockedGetOnchainFeesviaMempool.mockResolvedValue({
            halfHourFee: 15,
            fastestFee: 20
        });
        const { onChangeFee, onFeeError } = await renderInput();

        expect(onChangeFee).toHaveBeenCalledWith('15');
        expect(onFeeError).not.toHaveBeenCalled();
        expect(screen.getByText('15')).toBeOnTheScreen();
    });

    it('falls back to fastestFee when the preferred rate is missing', async () => {
        mockedGetOnchainFeesviaMempool.mockResolvedValue({ fastestFee: 20 });
        const { onChangeFee, onFeeError } = await renderInput();

        expect(onChangeFee).toHaveBeenCalledWith('20');
        expect(onFeeError).not.toHaveBeenCalled();
        expect(screen.getByText('20')).toBeOnTheScreen();
    });

    it('does not fetch when a valid fee is passed in', async () => {
        const { onChangeFee } = await renderInput({ fee: '5' });

        expect(mockedGetOnchainFeesviaMempool).not.toHaveBeenCalled();
        expect(onChangeFee).toHaveBeenCalledWith('5');
    });

    it('clears the error when a rate comes back from EditFee', async () => {
        mockedGetOnchainFeesviaMempool.mockResolvedValue(undefined);
        const { onChangeFee } = await renderInput();

        expect(screen.getByText('views.EditFee.error')).toBeOnTheScreen();
        const focus = (navigation.addListener.mock.calls as any[]).find(
            (c) => c[0] === 'focus'
        )[1];
        (feeStore as any).tempFee = '7';
        await act(async () => focus());

        expect(onChangeFee).toHaveBeenLastCalledWith('7');
        expect(feeStore.setTempFee).toHaveBeenCalledWith('');
        expect(screen.queryByText('views.EditFee.error')).toBeNull();
    });

    it('fetches when the fee passed in is 0', async () => {
        mockedGetOnchainFeesviaMempool.mockResolvedValue({ fastestFee: 9 });
        const { onChangeFee } = await renderInput({ fee: '0' });

        expect(mockedGetOnchainFeesviaMempool).toHaveBeenCalledTimes(1);
        expect(onChangeFee).toHaveBeenCalledWith('9');
    });

    it('does not fetch with mempool rates off', async () => {
        mutableSettings.settings.privacy.enableMempoolRates = false;
        await renderInput();

        expect(mockedGetOnchainFeesviaMempool).not.toHaveBeenCalled();
    });

    it('keeps a manually selected fee when the initial recommendation resolves late', async () => {
        let resolveFees!: (value: any) => void;
        mockedGetOnchainFeesviaMempool.mockReturnValueOnce(
            new Promise((resolve) => {
                resolveFees = resolve;
            })
        );
        const { onChangeFee, onFeeError } = await renderInput({
            subSatFeeRate: true
        });

        const focus = (navigation.addListener.mock.calls as any[]).find(
            (c) => c[0] === 'focus'
        )[1];
        (feeStore as any).tempFee = '0.5';
        await act(async () => focus());

        expect(onChangeFee).toHaveBeenLastCalledWith('0.5');
        expect(screen.getByText('0.5')).toBeOnTheScreen();

        await act(async () => {
            resolveFees({ fastestFee: 9 });
            await Promise.resolve();
        });

        expect(onChangeFee).toHaveBeenCalledTimes(1);
        expect(onChangeFee).toHaveBeenCalledWith('0.5');
        expect(onFeeError).not.toHaveBeenCalled();
        expect(screen.getByText('0.5')).toBeOnTheScreen();
    });

    it('ignores a late fetch failure after a manually selected fee', async () => {
        let rejectFees!: (err: Error) => void;
        mockedGetOnchainFeesviaMempool.mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectFees = reject;
            })
        );
        const { onChangeFee, onFeeError } = await renderInput({
            subSatFeeRate: true
        });

        const focus = (navigation.addListener.mock.calls as any[]).find(
            (c) => c[0] === 'focus'
        )[1];
        (feeStore as any).tempFee = '0.5';
        await act(async () => focus());

        await act(async () => {
            rejectFees(new Error('offline'));
            await Promise.resolve();
        });

        expect(onChangeFee).toHaveBeenCalledTimes(1);
        expect(onChangeFee).toHaveBeenCalledWith('0.5');
        expect(onFeeError).not.toHaveBeenCalled();
        expect(screen.queryByText('views.EditFee.error')).toBeNull();
        expect(screen.getByText('0.5')).toBeOnTheScreen();
    });

    it('keeps a fee supplied via prop when the initial recommendation resolves late', async () => {
        let resolveFees!: (value: any) => void;
        mockedGetOnchainFeesviaMempool.mockReturnValueOnce(
            new Promise((resolve) => {
                resolveFees = resolve;
            })
        );
        const { onChangeFee, onFeeError, rerenderInput } = await renderInput({
            subSatFeeRate: true
        });

        await rerenderInput({ fee: '0.5' });
        expect(screen.getByText('0.5')).toBeOnTheScreen();

        await act(async () => {
            resolveFees({ fastestFee: 12 });
            await Promise.resolve();
        });

        expect(onChangeFee).not.toHaveBeenCalled();
        expect(onFeeError).not.toHaveBeenCalled();
        expect(screen.getByText('0.5')).toBeOnTheScreen();
    });

    it('ignores a late fetch failure after a fee is supplied via prop', async () => {
        let rejectFees!: (err: Error) => void;
        mockedGetOnchainFeesviaMempool.mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectFees = reject;
            })
        );
        const { onChangeFee, onFeeError, rerenderInput } = await renderInput({
            subSatFeeRate: true
        });

        await rerenderInput({ fee: '0.5' });
        expect(screen.getByText('0.5')).toBeOnTheScreen();

        await act(async () => {
            rejectFees(new Error('offline'));
            await Promise.resolve();
        });

        expect(onChangeFee).not.toHaveBeenCalled();
        expect(onFeeError).not.toHaveBeenCalled();
        expect(screen.queryByText('views.EditFee.error')).toBeNull();
        expect(screen.getByText('0.5')).toBeOnTheScreen();
    });
});

const textInput = () =>
    screen.container.queryAll((n) => n.type === 'TextInput')[0];

describe('OnchainFeeInput manual entry', () => {
    beforeEach(() => {
        mutableSettings.settings = {};
    });

    it.each([
        ['', true],
        ['0', true],
        ['0.5', true],
        ['1', false],
        ['2000', false],
        ['2001', true]
    ])('flags %p as %p on a whole sat/vB backend', async (fee, error) => {
        await renderInput({ fee });
        expect(textInput().props.error).toBe(error);
        expect(textInput().props.placeholder).toBe(
            'components.OnchainFeeInput.placeholder'
        );
    });

    it.each([
        ['', false],
        ['0', false],
        ['0.05', true],
        ['0.1', false],
        ['0.5', false],
        ['2001', true]
    ])(
        'flags %p as %p on a backend with auto and sub-sat rates',
        async (fee, error) => {
            await renderInput({ fee, autoFeeRate: true, subSatFeeRate: true });
            expect(textInput().props.error).toBe(error);
            expect(textInput().props.placeholder).toBe('general.automatic');
        }
    );

    it('reports what the user types', async () => {
        const { onChangeFee } = await renderInput({ fee: '' });
        await fireEvent.changeText(textInput(), '0.5');
        expect(onChangeFee).toHaveBeenCalledWith('0.5');
    });

    it('normalizes decimal commas when subSatFeeRate is enabled', async () => {
        const { onChangeFee } = await renderInput({
            fee: '',
            autoFeeRate: true,
            subSatFeeRate: true
        });
        await fireEvent.changeText(textInput(), '0,5');
        expect(onChangeFee).toHaveBeenCalledWith('0.5');
        expect(textInput().props.value).toBe('0.5');
        expect(textInput().props.error).toBe(false);
    });
});

describe('OnchainFeeInput with mempool rates', () => {
    it.each([true, false, undefined])(
        'passes subSatFeeRate=%p on to EditFee',
        async (subSatFeeRate) => {
            await renderInput({ fee: '5', subSatFeeRate });
            await fireEvent.press(screen.getByText('5'));
            expect(navigation.navigate).toHaveBeenCalledWith('EditFee', {
                fee: '5',
                subSatFeeRate
            });
        }
    );
});
