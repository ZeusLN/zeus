jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: { supportsCustomFeeLimit: jest.fn() }
}));
// FeeLimit imports AmountUtils, which loads the store graph and its native
// modules
jest.mock('../stores/Stores', () => ({
    settingsStore: { settings: {} },
    fiatStore: {},
    unitsStore: {}
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('./Amount', () => 'Amount');
// The suffix names each field: 'general.sats' for the fixed limit, '%' for
// the percentage
jest.mock('./TextInput', () => {
    const { TextInput } = require('react-native');
    return ({ suffix, ...props }: any) => (
        <TextInput accessibilityLabel={suffix} {...props} />
    );
});

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import FeeLimit from './FeeLimit';
import BackendUtils from '../utils/BackendUtils';

beforeEach(() => {
    (BackendUtils.supportsCustomFeeLimit as jest.Mock).mockReturnValue(true);
});

const renderFeeLimit = async ({
    payments = {},
    feeEstimate,
    ...props
}: {
    payments?: Record<string, string>;
    feeEstimate?: number | null;
    [prop: string]: any;
} = {}) => {
    const onFeeLimitSatChange = jest.fn();
    const onMaxFeePercentChange = jest.fn();
    const onFeeOptionChange = jest.fn();
    const SettingsStore: any = {
        getSettings: jest.fn(async () => ({ payments }))
    };
    const element = (extra: Record<string, any> = {}) => (
        <FeeLimit
            {...({
                onFeeLimitSatChange,
                onMaxFeePercentChange,
                onFeeOptionChange,
                SettingsStore,
                feeEstimate,
                ...props,
                ...extra
            } as any)}
        />
    );
    const view = await render(element());
    return {
        onFeeLimitSatChange,
        onMaxFeePercentChange,
        onFeeOptionChange,
        rerender: (extra: Record<string, any>) => view.rerender(element(extra))
    };
};

const fixedField = () => screen.getByLabelText('general.sats');
const percentField = () => screen.getByLabelText('%');
const percentShown = () =>
    screen.container.queryAll((n) => n.type === 'Amount')[0].props.sats;

describe('FeeLimit defaults', () => {
    it('starts at 100 sats and 5%', async () => {
        const { onFeeLimitSatChange } = await renderFeeLimit({
            satAmount: 10_000
        });

        expect(fixedField()).toHaveDisplayValue('100');
        expect(percentField()).toHaveDisplayValue('5.0');
        expect(percentShown()).toBe('500');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('100');
    });

    it('starts from the saved payment defaults', async () => {
        const { onFeeLimitSatChange } = await renderFeeLimit({
            satAmount: 10_000,
            payments: { defaultFeeFixed: '42', defaultFeePercentage: '1' }
        });

        expect(fixedField()).toHaveDisplayValue('42');
        expect(percentField()).toHaveDisplayValue('1');
        expect(percentShown()).toBe('100');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('42');
    });

    it('reports the percentage limit when the percent option is passed in', async () => {
        const { onFeeLimitSatChange } = await renderFeeLimit({
            satAmount: 10_000,
            feeOption: 'percent'
        });

        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('500');
        expect(percentField()).toHaveStyle({ opacity: 1 });
        expect(fixedField()).toHaveStyle({ opacity: 0.25 });
    });

    it('reports the fixed limit when the backend has no custom fee limit', async () => {
        (BackendUtils.supportsCustomFeeLimit as jest.Mock).mockReturnValue(
            false
        );
        const { onFeeLimitSatChange } = await renderFeeLimit({
            satAmount: 10_000,
            feeOption: 'percent'
        });

        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('100');
        expect(screen.queryByLabelText('%')).not.toBeOnTheScreen();
    });

    it('calculates the limit even when hidden', async () => {
        const { onFeeLimitSatChange } = await renderFeeLimit({
            satAmount: 10_000,
            feeOption: 'percent',
            hide: true
        });

        expect(screen.queryByLabelText('%')).not.toBeOnTheScreen();
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('500');
    });
});

describe('FeeLimit percentage', () => {
    it.each([
        ['5.0', 1010, '51'],
        ['0,5', 10_000, '50'],
        ['5.0', 9, '1'],
        ['0', 10_000, '0'],
        ['1', 0, '0'],
        // An unusable percent shows the default limit, 5% above 1000 sats
        ['abc', 10_000, '500'],
        ['-5', 10_000, '500'],
        // and the whole amount at or below 1000 sats
        ['-0.1', 45, '45']
    ])(
        'turns %p of %p sats into %p sats',
        async (percent, satAmount, limit) => {
            await renderFeeLimit({
                satAmount,
                payments: { defaultFeePercentage: percent }
            });

            expect(percentShown()).toBe(limit);
        }
    );

    it('reports an empty limit, not a 0 sat cap, when there is no amount', async () => {
        const { onFeeLimitSatChange } = await renderFeeLimit({
            satAmount: 0,
            feeOption: 'percent',
            payments: { defaultFeePercentage: '1' }
        });

        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('');
    });

    it.each([
        ['abc', 10_000, '500'],
        ['-5', 9, '9'],
        ['-0.1', 100, '100']
    ])(
        'reports the default limit, not a 0 sat cap, for %p of %p sats',
        async (percent, satAmount, limit) => {
            const { onFeeLimitSatChange } = await renderFeeLimit({
                satAmount,
                feeOption: 'percent',
                payments: { defaultFeePercentage: percent }
            });

            expect(onFeeLimitSatChange).toHaveBeenLastCalledWith(limit);
        }
    );

    it('shows and reports the default limit when the percentage is cleared', async () => {
        const { onFeeLimitSatChange } = await renderFeeLimit({
            satAmount: 45,
            feeOption: 'percent'
        });

        await fireEvent.changeText(percentField(), '');

        expect(percentShown()).toBe('45');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('45');
    });

    it('reports a 0 sat limit for an explicit 0%', async () => {
        const { onFeeLimitSatChange } = await renderFeeLimit({
            satAmount: 10_000,
            feeOption: 'percent',
            payments: { defaultFeePercentage: '0' }
        });

        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('0');
    });

    it('switches to the percentage on press and reports its limit', async () => {
        const { onFeeLimitSatChange, onFeeOptionChange } = await renderFeeLimit(
            { satAmount: 10_000 }
        );

        await fireEvent(percentField(), 'pressIn');

        expect(onFeeOptionChange).toHaveBeenCalledWith('percent');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('500');
        expect(percentField()).toHaveStyle({ opacity: 1 });
    });

    it('recalculates the limit as the percentage is typed', async () => {
        const { onFeeLimitSatChange, onMaxFeePercentChange } =
            await renderFeeLimit({ satAmount: 10_000 });

        await fireEvent.changeText(percentField(), '2.5');

        expect(percentShown()).toBe('250');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('250');
        expect(onMaxFeePercentChange).toHaveBeenCalledWith('2.5');
    });

    it('recalculates the limit when the amount changes', async () => {
        const { onFeeLimitSatChange, rerender } = await renderFeeLimit({
            satAmount: 10_000,
            feeOption: 'percent'
        });

        await rerender({ satAmount: 20_000 });

        expect(percentShown()).toBe('1000');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('1000');
    });
});

describe('FeeLimit fixed', () => {
    it('reports a typed fixed limit', async () => {
        const { onFeeLimitSatChange } = await renderFeeLimit({
            satAmount: 10_000
        });

        await fireEvent.changeText(fixedField(), '250');

        expect(fixedField()).toHaveDisplayValue('250');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('250');
    });

    it('switches back to the fixed limit on press', async () => {
        const { onFeeLimitSatChange, onFeeOptionChange } = await renderFeeLimit(
            { satAmount: 10_000, feeOption: 'percent' }
        );

        await fireEvent(fixedField(), 'pressIn');

        expect(onFeeOptionChange).toHaveBeenCalledWith('fixed');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('100');
        expect(fixedField()).toHaveStyle({ opacity: 1 });
    });

    it('keeps reporting the fixed limit when the amount changes', async () => {
        const { onFeeLimitSatChange, rerender } = await renderFeeLimit({
            satAmount: 10_000
        });

        onFeeLimitSatChange.mockClear();
        await rerender({ satAmount: 20_000 });

        expect(onFeeLimitSatChange).toHaveBeenCalledTimes(1);
        expect(onFeeLimitSatChange).toHaveBeenCalledWith('100');
    });

    // the default fee is only for the warning; sendPayment fills in an empty
    // limit itself
    it('keeps reporting a cleared fixed limit when the amount changes', async () => {
        const { onFeeLimitSatChange, rerender } = await renderFeeLimit({
            satAmount: 5_000
        });

        await fireEvent.changeText(fixedField(), '');
        await rerender({ satAmount: 6_000 });

        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('');
    });
});

describe('FeeLimit fee estimate warning', () => {
    const warning = 'views.PaymentRequest.feeEstimateExceedsLimit';

    it('warns when the estimate is over the fixed limit', async () => {
        await renderFeeLimit({
            feeEstimate: 150,
            displayFeeRecommendation: true
        });

        expect(screen.getByText(warning)).toBeOnTheScreen();
    });

    it('does not warn when the estimate fits', async () => {
        await renderFeeLimit({
            feeEstimate: 100,
            displayFeeRecommendation: true
        });

        expect(screen.queryByText(warning)).not.toBeOnTheScreen();
    });

    // with no amount there is no default fee to compare with, and
    // PaymentRequest does not send the payment
    it('does not warn when the fixed limit is cleared and there is no amount', async () => {
        await renderFeeLimit({
            satAmount: 0,
            feeEstimate: 150,
            displayFeeRecommendation: true
        });
        expect(screen.getByText(warning)).toBeOnTheScreen();

        await fireEvent.changeText(fixedField(), '');

        expect(screen.queryByText(warning)).not.toBeOnTheScreen();
    });

    // PaymentRequest.sendPayment sends the default routing fee (250 sats on
    // 5,000) when the limit is empty, so the warning checks that
    it('warns when the fixed limit is cleared and the estimate is over the default fee', async () => {
        await renderFeeLimit({
            satAmount: 5_000,
            feeEstimate: 300,
            displayFeeRecommendation: true
        });

        await fireEvent.changeText(fixedField(), '');

        expect(screen.getByText(warning)).toBeOnTheScreen();
    });

    it('does not warn when the fixed limit is cleared and the estimate fits the default fee', async () => {
        await renderFeeLimit({
            satAmount: 5_000,
            feeEstimate: 200,
            displayFeeRecommendation: true
        });
        expect(screen.getByText(warning)).toBeOnTheScreen();

        await fireEvent.changeText(fixedField(), '');

        expect(screen.queryByText(warning)).not.toBeOnTheScreen();
    });

    it.each([undefined, null])(
        'does not warn without an estimate (%p)',
        async (feeEstimate) => {
            await renderFeeLimit({
                feeEstimate,
                displayFeeRecommendation: true
            });

            expect(screen.queryByText(warning)).not.toBeOnTheScreen();
        }
    );

    it('does not warn unless asked to', async () => {
        await renderFeeLimit({ feeEstimate: 150 });

        expect(screen.queryByText(warning)).not.toBeOnTheScreen();
    });

    // the warning checks the limit that is sent: the percent amount in
    // percent mode, as onFeeLimitSatChange reports it
    it('warns when the estimate is over the percent limit', async () => {
        await renderFeeLimit({
            satAmount: 5_000,
            feeOption: 'percent',
            payments: { defaultFeeFixed: '1000', defaultFeePercentage: '2' },
            feeEstimate: 200,
            displayFeeRecommendation: true
        });

        expect(percentShown()).toBe('100');
        expect(screen.getByText(warning)).toBeOnTheScreen();
    });

    it('does not warn when the estimate fits the percent limit but not the fixed one', async () => {
        await renderFeeLimit({
            satAmount: 10_000,
            feeOption: 'percent',
            feeEstimate: 200,
            displayFeeRecommendation: true
        });

        expect(percentShown()).toBe('500');
        expect(screen.queryByText(warning)).not.toBeOnTheScreen();
    });

    it('updates the warning when the fee option is switched', async () => {
        await renderFeeLimit({
            satAmount: 10_000,
            feeEstimate: 200,
            displayFeeRecommendation: true
        });
        expect(screen.getByText(warning)).toBeOnTheScreen();

        await fireEvent(percentField(), 'pressIn');
        expect(screen.queryByText(warning)).not.toBeOnTheScreen();

        await fireEvent(fixedField(), 'pressIn');
        expect(screen.getByText(warning)).toBeOnTheScreen();
    });
});

describe('FeeLimit mode synchronization', () => {
    const settings = {
        payments: { defaultFeeFixed: '20', defaultFeePercentage: '0.5' }
    };
    const deferredSettings = () => {
        let resolve!: (value: typeof settings) => void;
        const promise = new Promise<typeof settings>((done) => {
            resolve = done;
        });
        return { promise, resolve };
    };

    it.each(['child-first', 'parent-first', 'together'])(
        'uses percentage when the parent selects it after mount (%s)',
        async (order) => {
            const childSettings = deferredSettings();
            const parentSettings = deferredSettings();
            const caps = jest.fn();
            let screenState: { feeOption: string; feeLimitSat: string } = {
                feeOption: 'fixed',
                feeLimitSat: '1000'
            };
            // PaymentRequest renders the already-decoded LNURL invoice with
            // fixed mode, then selects percent after its own settings await.
            class PaymentScreen extends React.Component {
                state = { feeOption: 'fixed', feeLimitSat: '1000' };
                async componentDidMount() {
                    await parentSettings.promise;
                    this.setState({ feeOption: 'percent' });
                    this.setState({ feeLimitSat: '20' });
                }
                componentDidUpdate() {
                    screenState = this.state;
                }
                render() {
                    return (
                        <FeeLimit
                            {...({
                                satAmount: 100000,
                                feeOption: this.state.feeOption,
                                SettingsStore: {
                                    getSettings: () => childSettings.promise
                                },
                                InvoicesStore: {},
                                onFeeLimitSatChange: (feeLimitSat: string) => {
                                    caps(feeLimitSat);
                                    this.setState({ feeLimitSat });
                                }
                            } as any)}
                        />
                    );
                }
            }
            await render(<PaymentScreen />);
            if (order === 'together') {
                await act(async () => {
                    childSettings.resolve(settings);
                    parentSettings.resolve(settings);
                });
            } else {
                const first =
                    order === 'child-first' ? childSettings : parentSettings;
                const second =
                    order === 'child-first' ? parentSettings : childSettings;
                await act(async () => first.resolve(settings));
                await act(async () => second.resolve(settings));
            }
            expect(caps).toHaveBeenLastCalledWith('500');
            expect(screenState.feeLimitSat).toBe('500');
        }
    );

    it('handles mode and amount changing together in both directions', async () => {
        const { onFeeLimitSatChange, rerender } = await renderFeeLimit({
            satAmount: 1000,
            feeOption: 'fixed',
            payments: settings.payments
        });
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('20');

        await rerender({ satAmount: 1001, feeOption: 'percent' });
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('5');

        await rerender({ satAmount: 999 });
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('20');
    });

    it('preserves a manual selection on amount changes and unrelated renders', async () => {
        const { onFeeLimitSatChange, rerender } = await renderFeeLimit({
            satAmount: 100000,
            feeOption: 'percent',
            payments: settings.payments,
            onFeeOptionChange: undefined
        });
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('500');

        // Some callers do not supply onFeeOptionChange. An unchanged prop
        // must not override the local selection on the next amount update.
        await fireEvent(fixedField(), 'pressIn');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('20');

        await rerender({ satAmount: 200000, onFeeOptionChange: undefined });
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('20');

        await rerender({
            satAmount: 200000,
            onFeeOptionChange: undefined,
            displayFeeRecommendation: false
        });
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('20');

        await fireEvent(percentField(), 'pressIn');
        expect(onFeeLimitSatChange).toHaveBeenLastCalledWith('1000');
    });
});
