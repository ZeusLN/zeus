import React from 'react';
import {
    BackHandler,
    NativeEventSubscription,
    ScrollView,
    StyleSheet,
    View
} from 'react-native';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Route } from '@react-navigation/native';
import { Nip47Method } from '@getalby/sdk';

import Screen from '../../../components/Screen';
import Header from '../../../components/Header';
import Button from '../../../components/Button';
import LoadingIndicator from '../../../components/LoadingIndicator';
import { ErrorMessage } from '../../../components/SuccessErrorMessage';

import { themeColor } from '../../../utils/ThemeUtils';
import { localeString } from '../../../utils/LocaleUtils';
import { getRawAmountFromSats } from '../../../utils/AmountUtils';
import BackendUtils from '../../../utils/BackendUtils';
import * as Form from '../../../utils/NWCConnectionFormUtils';
import {
    FormContext,
    FormStep,
    NWCConnectionForm
} from '../../../utils/NWCConnectionFormUtils';
import {
    blockNavigationWhileSaving,
    checkConnectionDetails,
    saveConnection
} from '../../../utils/NWCConnectionSaveUtils';

import NostrWalletConnectStore, {
    DEFAULT_NOSTR_RELAYS
} from '../../../stores/NostrWalletConnectStore';
import ModalStore from '../../../stores/ModalStore';

import NWCConnection, {
    BudgetRenewalType,
    ConnectionPaymentSourceType,
    PermissionType,
    TimeUnit
} from '../../../models/NWCConnection';

import ConnectionSection from './form/ConnectionSection';
import BudgetSection, {
    BudgetInput,
    budgetInputFromSats,
    budgetUnits
} from './form/BudgetSection';
import ExpirySection from './form/ExpirySection';
import PaymentSourceSection from './form/PaymentSourceSection';
import ReviewSummary from './form/ReviewSummary';
import StepIndicator from './form/StepIndicator';
import AnimatedEntry from './form/AnimatedEntry';

// how far a step slides in from, in the direction of travel
const STEP_SLIDE_PX = 40;

interface AddOrEditNWCConnectionProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: Route<
        'AddOrEditNWCConnection',
        { connectionId?: string; isEdit?: boolean }
    >;
    NostrWalletConnectStore: NostrWalletConnectStore;
    ModalStore: ModalStore;
}

interface AddOrEditNWCConnectionState {
    form: NWCConnectionForm;
    // the form as the edited connection was loaded; null when creating
    original: NWCConnectionForm | null;
    originalConnection: NWCConnection | null;
    // index into Form.getSteps(form); creating only
    stepIndex: number;
    // 1 after moving forward a step, -1 after moving back
    stepDirection: 1 | -1;
    budgetInput: BudgetInput;
    error: string;
    // the edited connection is being loaded
    loading: boolean;
    // step 1 is being checked (name in use, relay reachable)
    checking: boolean;
    saving: boolean;
}

/**
 * Creates a connection in short steps (Connection, Budget, Review; a
 * connection that cannot pay skips Budget), or edits one on a single page
 * made of the same sections.
 *
 * The form's rules live in utils/NWCConnectionFormUtils; this screen holds
 * the form, moves between the steps and talks to the store.
 */
@inject('NostrWalletConnectStore', 'ModalStore')
@observer
export default class AddOrEditNWCConnection extends React.Component<
    AddOrEditNWCConnectionProps,
    AddOrEditNWCConnectionState
> {
    state: AddOrEditNWCConnectionState = {
        form: Form.createDefaultForm(DEFAULT_NOSTR_RELAYS),
        original: null,
        originalConnection: null,
        stepIndex: 0,
        stepDirection: 1,
        budgetInput: budgetInputFromSats(0),
        error: '',
        loading: this.isEdit,
        checking: false,
        saving: false
    };

    private scrollViewRef = React.createRef<ScrollView>();
    private unsubscribeFocus?: () => void;
    private backSubscription?: NativeEventSubscription;
    private releaseNavGuard?: () => void;
    // set synchronously, unlike state.checking: a second tap on Next before
    // the next render must not move on a step again
    private advancing = false;
    private maxBudgetRefresh?: Promise<void>;
    private paymentSourcePicked = false;

    get isEdit(): boolean {
        return !!this.props.route.params?.isEdit;
    }

    componentDidMount() {
        const { navigation } = this.props;
        // The connection is loaded once: coming back from the amount keypad
        // fires focus, and loading it again would drop the unsaved changes.
        void this.loadData();
        this.unsubscribeFocus = navigation.addListener('focus', () => {
            void this.refreshMaxBudget();
        });
        this.backSubscription = BackHandler.addEventListener(
            'hardwareBackPress',
            this.handleHardwareBack
        );
    }

    componentDidUpdate(
        _: AddOrEditNWCConnectionProps,
        prevState: AddOrEditNWCConnectionState
    ) {
        // The swipe-back gesture would leave the whole flow from a later
        // step; there Back goes to the previous step instead.
        if (prevState.stepIndex !== this.state.stepIndex && !this.isEdit) {
            this.props.navigation.setOptions?.({
                gestureEnabled: this.state.stepIndex === 0
            });
        }
    }

    componentWillUnmount() {
        this.unsubscribeFocus?.();
        this.backSubscription?.remove();
        this.releaseGuard();
    }

    // Loading

    loadData = async () => {
        const maxBudget = this.refreshMaxBudget();
        if (!this.isEdit) {
            await maxBudget;
            this.selectDefaultPaymentSource();
            return;
        }
        // The form shows once both are in: before that it would be the
        // empty default one, and loading would overwrite what was typed
        try {
            await Promise.all([maxBudget, this.loadConnection()]);
        } catch (e) {
            this.setState({
                error:
                    (e as Error).message ||
                    localeString(
                        'stores.NostrWalletConnectStore.error.failedToLoadConnections'
                    )
            });
        } finally {
            this.setState({ loading: false });
        }
    };

    // Opening the screen loads the balance and fires focus, which asks for
    // it again: a refresh still running is shared
    refreshMaxBudget = (): Promise<void> => {
        if (!this.maxBudgetRefresh) {
            this.maxBudgetRefresh =
                this.props.NostrWalletConnectStore.loadMaxBudget().finally(
                    () => {
                        this.maxBudgetRefresh = undefined;
                    }
                );
        }
        return this.maxBudgetRefresh;
    };

    // A new connection starts on Lightning, unless only ecash has a balance.
    // Only when the screen opens, and never over a choice already made.
    selectDefaultPaymentSource = () => {
        const { NostrWalletConnectStore } = this.props;
        if (
            !this.paymentSourcePicked &&
            this.state.form.budgetSats === 0 &&
            NostrWalletConnectStore.getMaxBudget('lightning') <= 0 &&
            NostrWalletConnectStore.getMaxBudget('cashu') > 0
        ) {
            this.setState((state) => ({
                form: { ...state.form, paymentSource: 'cashu' }
            }));
        }
    };

    loadConnection = async () => {
        const { NostrWalletConnectStore, route } = this.props;
        await NostrWalletConnectStore.loadConnections();
        const { connection } = NostrWalletConnectStore.getConnection({
            connectionId: route.params?.connectionId
        });
        if (!connection) {
            this.setState({
                error: localeString(
                    'stores.NostrWalletConnectStore.error.connectionNotFound'
                )
            });
            return;
        }
        const form = Form.formFromConnection(connection, DEFAULT_NOSTR_RELAYS);
        this.setState({
            form,
            original: form,
            originalConnection: connection,
            budgetInput: budgetInputFromSats(form.budgetSats)
        });
    };

    getBalanceSats = (source: ConnectionPaymentSourceType): number =>
        Math.max(0, this.props.NostrWalletConnectStore.getMaxBudget(source));

    get maxBudgetSats(): number {
        return this.getBalanceSats(this.state.form.paymentSource);
    }

    // The budget the connection is saved with may be kept above the balance,
    // but only while it draws from the balance it was set for
    get originalBudgetSats(): number | undefined {
        const { form, original } = this.state;
        return original?.paymentSource === form.paymentSource
            ? original.budgetSats
            : undefined;
    }

    // Offered with ecash enabled, and to move a connection off ecash once
    // it no longer is
    get showPaymentSource(): boolean {
        const { form, original } = this.state;
        return (
            this.props.NostrWalletConnectStore.isCashuAvailable ||
            form.paymentSource === 'cashu' ||
            original?.paymentSource === 'cashu'
        );
    }

    get formContext(): FormContext {
        const { original } = this.state;
        return {
            defaultRelays: DEFAULT_NOSTR_RELAYS,
            originalRelayUrl: original ? Form.getRelayUrl(original) : undefined,
            maxBudgetSats: this.maxBudgetSats,
            originalBudgetSats: this.originalBudgetSats,
            originalHasNoBudget: !!original && Form.hasNoBudget(original),
            originalOnlySignsMessages:
                !!original && Form.onlySignsMessages(original)
        };
    }

    // Form updates

    updateForm = (
        update: (form: NWCConnectionForm) => NWCConnectionForm,
        extra: Partial<AddOrEditNWCConnectionState> = {}
    ) =>
        this.setState((state) => {
            const form = update(state.form);
            return {
                ...extra,
                form,
                error: '',
                // A connection that can no longer pay has no budget: clear
                // the amount input too, or it keeps showing digits that
                // are not the budget when paying is turned back on
                ...(!Form.canPay(form) && {
                    budgetInput: budgetInputFromSats(0, state.budgetInput)
                })
            } as AddOrEditNWCConnectionState;
        });

    setField = <K extends keyof NWCConnectionForm>(
        key: K,
        value: NWCConnectionForm[K]
    ) => this.updateForm((form) => ({ ...form, [key]: value }));

    selectPermissionType = (permissionType: PermissionType) =>
        this.updateForm((form) =>
            Form.selectPermissionType(form, permissionType)
        );

    togglePermission = (permission: Nip47Method) => {
        const enabling = !this.state.form.permissions.includes(permission);
        if (permission === 'sign_message' && enabling) {
            this.confirmEnableSignMessage();
            return;
        }
        this.updateForm((form) => Form.togglePermission(form, permission));
    };

    confirmEnableSignMessage = () =>
        this.props.ModalStore.toggleInfoModal({
            title: localeString('views.Settings.signMessage.button'),
            text: localeString(
                'views.Settings.NostrWalletConnect.permissions.signMessageWarning'
            ),
            buttons: [
                {
                    title: localeString('general.confirm'),
                    callback: () =>
                        this.updateForm((form) =>
                            Form.togglePermission(form, 'sign_message')
                        )
                }
            ]
        });

    selectPaymentSource = (paymentSource: ConnectionPaymentSourceType) => {
        this.paymentSourcePicked = true;
        this.setField('paymentSource', paymentSource);
    };

    changeBudgetInput = (input: BudgetInput, satAmount: string | number) => {
        // AmountInput reports its amount when it mounts: the same digits in
        // the same unit must not overwrite a budget set in sats (a quick
        // pick, or loaded), as rounded fiat digits convert back to a
        // slightly different amount. The same digits in another unit are a
        // unit change, and mean a different budget.
        const units = budgetUnits(input.forceUnit);
        const previous = this.state.budgetInput;
        if (input.amount === previous.amount && units === previous.units) {
            return;
        }
        // Fiat digits with no rate convert to 0 sats: say why. The rate is
        // what is checked, as a small fiat amount rounds down to 0 sats too.
        const rateError =
            units.startsWith('fiat') && /[1-9]/.test(input.amount)
                ? getRawAmountFromSats(1, 'fiat').error
                : undefined;
        this.updateForm((form) => Form.setBudget(form, satAmount), {
            budgetInput: {
                ...input,
                units,
                error: rateError || (input.forceUnit ? input.error : undefined)
            }
        });
    };

    pickBudget = (sats: number) =>
        this.updateForm((form) => Form.setBudget(form, sats), {
            budgetInput: budgetInputFromSats(sats, this.state.budgetInput)
        });

    showBudgetInfo = () =>
        this.props.ModalStore.toggleInfoModal({
            title: localeString('views.Settings.NostrWalletConnect.budget'),
            text: [
                localeString(
                    'views.Settings.NostrWalletConnect.budgetInfo.reason'
                ),
                localeString(
                    'views.Settings.NostrWalletConnect.budgetInfo.limit'
                )
            ]
        });

    // Navigation

    get steps(): FormStep[] {
        return Form.getSteps(this.state.form);
    }

    get stepIndex(): number {
        return Math.min(this.state.stepIndex, this.steps.length - 1);
    }

    get currentStep(): FormStep {
        return this.steps[this.stepIndex];
    }

    goToStep = (step: FormStep) => {
        const index = this.steps.indexOf(step);
        if (index < 0 || index === this.stepIndex) return;
        this.setState({
            stepIndex: index,
            stepDirection: index > this.stepIndex ? 1 : -1,
            error: ''
        });
        this.scrollViewRef.current?.scrollTo?.({ y: 0, animated: false });
    };

    goBack = () => {
        if (this.state.saving) return;
        if (!this.isEdit && this.stepIndex > 0) {
            this.goToStep(this.steps[this.stepIndex - 1]);
            return;
        }
        this.props.navigation.goBack();
    };

    handleHardwareBack = (): boolean => {
        // The listener lives as long as the screen, which stays mounted
        // under the amount keypad: Back there belongs to the keypad
        if (
            !this.props.navigation.isFocused() ||
            this.isEdit ||
            this.stepIndex === 0
        ) {
            return false;
        }
        this.goBack();
        return true;
    };

    next = async () => {
        const step = this.currentStep;
        if (step === 'review') {
            await this.save();
            return;
        }
        if (this.advancing) return;
        this.advancing = true;
        try {
            await this.advance(step);
        } finally {
            this.advancing = false;
        }
    };

    // The error shows at the top of the form, so bring it into view: the
    // field it is about can be further down
    showError = (error: string) =>
        this.setState({ error }, () =>
            this.scrollViewRef.current?.scrollTo?.({ y: 0, animated: true })
        );

    advance = async (step: FormStep) => {
        const error = Form.getStepError(
            step,
            this.state.form,
            this.formContext
        );
        if (error) {
            this.showError(error);
            return;
        }
        if (step === 'connection') {
            this.setState({ checking: true, error: '' });
            let checkError: string | undefined;
            try {
                checkError = await checkConnectionDetails(this.state.form, {
                    connectionId: this.props.route.params?.connectionId,
                    original: this.state.original
                });
            } catch (e) {
                checkError =
                    (e as Error).message || localeString('general.error');
            } finally {
                // whatever happened, the form must not stay locked
                this.setState({ checking: false });
            }
            if (checkError) {
                this.showError(checkError);
                return;
            }
        }
        this.goToStep(this.steps[this.stepIndex + 1]);
    };

    // Saving

    releaseGuard = () => {
        this.releaseNavGuard?.();
        this.releaseNavGuard = undefined;
    };

    save = async () => {
        // this.state.saving is stale until the next render, so a second tap
        // landing before then would re-enter here and orphan the first
        // guard's cleanup. This field is set synchronously, so it can't.
        if (this.releaseNavGuard) return;

        const { navigation, route } = this.props;
        const { form, original } = this.state;

        const error = Form.getFormError(form, this.formContext);
        if (error) {
            this.showError(error);
            return;
        }

        this.setState({ saving: true, error: '' });
        this.releaseNavGuard = blockNavigationWhileSaving(
            navigation,
            () => this.isEdit || this.stepIndex === 0
        );
        try {
            const saved = await saveConnection(form, {
                connectionId: this.isEdit
                    ? route.params?.connectionId
                    : undefined,
                original
            });
            this.releaseGuard();
            // a new connection, or a relay change, has a new pairing URL
            // for the app to connect with. The QR takes the form's place,
            // so going back, by button or by swipe, never reopens the form
            if (saved.nostrUrl) {
                navigation.replace('NWCConnectionQR', saved);
            } else {
                navigation.goBack();
            }
        } catch (e) {
            this.showError((e as Error).message);
        } finally {
            this.releaseGuard();
            this.setState({ saving: false });
        }
    };

    // Rendering

    renderConnection = () => {
        const { form, original, saving, checking } = this.state;
        return (
            <ConnectionSection
                form={form}
                context={this.formContext}
                disabled={saving || checking}
                relayChanged={!!original && Form.isRelayChanged(form, original)}
                showSignMessage={
                    BackendUtils.supportsMessageSigning() ||
                    form.permissions.includes('sign_message')
                }
                scrollRef={this.scrollViewRef}
                onChangeName={(name) => this.setField('name', name)}
                onChangeRelay={(relay) => this.setField('relay', relay)}
                onChangeCustomRelayUrl={(url) =>
                    this.setField('customRelayUrl', url)
                }
                onSelectPermissionType={this.selectPermissionType}
                onTogglePermission={this.togglePermission}
            />
        );
    };

    // Both balances are read here, in this observer's render: the picker is
    // not one, so a read in there would not follow a later balance change
    renderPaymentSource = () =>
        this.showPaymentSource && (
            <PaymentSourceSection
                selected={this.state.form.paymentSource}
                balances={{
                    lightning: this.getBalanceSats('lightning'),
                    cashu: this.getBalanceSats('cashu')
                }}
                disabled={this.state.saving}
                onSelect={this.selectPaymentSource}
            />
        );

    renderBudget = () => {
        const { form, budgetInput, original, originalConnection, saving } =
            this.state;
        // saving keeps the budget period running only when there was a
        // budget and its renewal stays the same; otherwise it starts over
        const keepsPeriod =
            !!original &&
            original.budgetSats > 0 &&
            original.budgetRenewal === form.budgetRenewal;
        return (
            <BudgetSection
                form={form}
                input={budgetInput}
                maxBudgetSats={this.maxBudgetSats}
                // the payment source tiles above show it already
                showBalance={!this.showPaymentSource}
                spentSats={
                    originalConnection
                        ? keepsPeriod
                            ? originalConnection.effectiveSpendSats
                            : // saving starts a new period: only payments
                              // still in flight count against it
                              originalConnection.pendingSpendSats
                        : undefined
                }
                originalBudgetSats={this.originalBudgetSats}
                periodStart={
                    keepsPeriod
                        ? originalConnection?.lastBudgetReset
                        : undefined
                }
                disabled={saving}
                onChangeInput={this.changeBudgetInput}
                onQuickPick={this.pickBudget}
                onChangeRenewal={(renewal: BudgetRenewalType) =>
                    this.setField('budgetRenewal', renewal)
                }
                onShowInfo={this.showBudgetInfo}
            />
        );
    };

    renderExpiry = () => (
        <ExpirySection
            form={this.state.form}
            showDate={this.isEdit}
            disabled={this.state.saving}
            onSelectPreset={(index) =>
                this.updateForm((form) => Form.selectExpiryPreset(form, index))
            }
            onChangeCustomExpiry={(change: {
                value?: string;
                unit?: TimeUnit;
            }) => this.updateForm((form) => Form.setCustomExpiry(form, change))}
        />
    );

    renderCreateStep = () => {
        switch (this.currentStep) {
            case 'connection':
                return this.renderConnection();
            case 'budget':
                return (
                    <>
                        {this.renderPaymentSource()}
                        {this.renderBudget()}
                    </>
                );
            case 'review':
                return (
                    <>
                        <ReviewSummary
                            form={this.state.form}
                            showPaymentSource={this.showPaymentSource}
                            disabled={this.state.saving}
                            onEditStep={this.goToStep}
                        />
                        {/* a connection that cannot pay has no budget step,
                            but still receives to, or reads, one balance */}
                        {!Form.canPay(this.state.form) &&
                            this.renderPaymentSource()}
                        {this.renderExpiry()}
                    </>
                );
        }
    };

    renderEdit = () => (
        <>
            {this.renderConnection()}
            {this.renderPaymentSource()}
            {Form.canPay(this.state.form) && this.renderBudget()}
            {this.renderExpiry()}
        </>
    );

    getButton = (): {
        title: string;
        onPress: () => void;
        disabled: boolean;
    } => {
        const { form, original, saving, checking } = this.state;
        const busy = saving || checking;
        if (this.isEdit) {
            return {
                title: localeString(
                    'views.Settings.NostrWalletConnect.updateConnection'
                ),
                onPress: this.save,
                disabled: busy || !original || !Form.hasChanges(form, original)
            };
        }
        return {
            title:
                this.currentStep === 'review'
                    ? localeString(
                          'views.Settings.NostrWalletConnect.createConnection'
                      )
                    : localeString('general.next'),
            onPress: this.next,
            disabled: busy
        };
    };

    render() {
        const { navigation } = this.props;
        const { error, loading, original, saving, checking } = this.state;
        const button = this.getButton();

        return (
            <Screen>
                <Header
                    leftComponent={saving ? undefined : 'Back'}
                    onBack={this.goBack}
                    navigateBackOnBackPress={false}
                    centerComponent={{
                        text: localeString(
                            this.isEdit
                                ? 'views.Settings.NostrWalletConnect.editConnection'
                                : 'views.Settings.NostrWalletConnect.addConnection'
                        ),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        saving || checking ? (
                            <View style={styles.loading}>
                                <LoadingIndicator size={30} />
                            </View>
                        ) : undefined
                    }
                    navigation={navigation}
                />

                {!this.isEdit && (
                    <StepIndicator
                        steps={this.steps}
                        current={this.stepIndex}
                    />
                )}

                <ScrollView
                    ref={this.scrollViewRef}
                    style={styles.scroll}
                    contentContainerStyle={styles.scrollContent}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                >
                    {!!error && (
                        <ErrorMessage
                            message={error}
                            // with no connection to edit, it is all there is
                            dismissable={!this.isEdit || !!original}
                            onPress={() => this.setState({ error: '' })}
                        />
                    )}
                    {loading ? (
                        <View style={styles.loadingConnection}>
                            <LoadingIndicator />
                        </View>
                    ) : this.isEdit ? (
                        !!original && this.renderEdit()
                    ) : (
                        <AnimatedEntry
                            animationKey={this.currentStep}
                            fromX={this.state.stepDirection * STEP_SLIDE_PX}
                        >
                            {this.renderCreateStep()}
                        </AnimatedEntry>
                    )}
                </ScrollView>

                <View style={styles.footer}>
                    <Button
                        title={button.title}
                        onPress={button.onPress}
                        secondary={button.disabled}
                        disabled={button.disabled}
                        noUppercase
                    />
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    scroll: {
        flex: 1
    },
    scrollContent: {
        paddingBottom: 20
    },
    footer: {
        paddingHorizontal: 20,
        paddingVertical: 15
    },
    loading: {
        marginRight: 10
    },
    loadingConnection: {
        paddingVertical: 40,
        alignItems: 'center'
    }
});
