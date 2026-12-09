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
import BackendUtils from '../../../utils/BackendUtils';
import NostrConnectUtils from '../../../utils/NostrConnectUtils';
import * as Form from '../../../utils/NWCConnectionFormUtils';
import {
    FormContext,
    FormStep,
    NWCConnectionForm
} from '../../../utils/NWCConnectionFormUtils';

import NostrWalletConnectStore, {
    DEFAULT_NOSTR_RELAYS
} from '../../../stores/NostrWalletConnectStore';
import ModalStore from '../../../stores/ModalStore';

import NWCConnection, {
    BudgetRenewalType,
    PermissionType,
    TimeUnit
} from '../../../models/NWCConnection';

import ConnectionSection from './form/ConnectionSection';
import BudgetSection, {
    BudgetInput,
    budgetInputFromSats
} from './form/BudgetSection';
import ExpirySection from './form/ExpirySection';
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
    maxBudgetSats: number;
    maxBudgetSource: 'lightning' | 'cashu';
    error: string;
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
        budgetInput: { amount: '' },
        maxBudgetSats: 0,
        maxBudgetSource: 'lightning',
        error: '',
        checking: false,
        saving: false
    };

    private scrollViewRef = React.createRef<ScrollView>();
    private unsubscribeFocus?: () => void;
    private backSubscription?: NativeEventSubscription;
    private releaseNavGuard?: () => void;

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
        await this.refreshMaxBudget();
        const connectionId = this.props.route.params?.connectionId;
        if (connectionId) await this.loadConnection(connectionId);
    };

    refreshMaxBudget = async () => {
        const { NostrWalletConnectStore } = this.props;
        await NostrWalletConnectStore.loadMaxBudget();
        this.setState({
            maxBudgetSats: Math.max(0, NostrWalletConnectStore.maxBudgetLimit),
            maxBudgetSource: NostrWalletConnectStore.maxBudgetSource
        });
    };

    loadConnection = async (connectionId: string) => {
        const { NostrWalletConnectStore } = this.props;
        await NostrWalletConnectStore.loadConnections();
        const { connection } = NostrWalletConnectStore.getConnection({
            connectionId
        });
        if (!connection) return;
        const form = Form.formFromConnection(connection, DEFAULT_NOSTR_RELAYS);
        this.setState({
            form,
            original: form,
            originalConnection: connection,
            budgetInput: budgetInputFromSats(form.budgetSats)
        });
    };

    get formContext(): FormContext {
        const { original, maxBudgetSats } = this.state;
        return {
            defaultRelays: DEFAULT_NOSTR_RELAYS,
            originalRelayUrl: original ? Form.getRelayUrl(original) : undefined,
            maxBudgetSats,
            originalBudgetSats: original?.budgetSats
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

    changeBudgetInput = (input: BudgetInput, satAmount: string | number) => {
        // AmountInput reports its amount when it mounts; the same digits
        // must not overwrite a budget set in sats (quick pick, or loaded)
        if (input.amount === this.state.budgetInput.amount) return;
        const budgetSats = Form.toBudgetSats(satAmount);
        // fiat digits with no rate convert to 0 sats: say why
        const noRate = Number(input.amount) > 0 && budgetSats === 0;
        this.updateForm((form) => Form.setBudget(form, budgetSats), {
            budgetInput: {
                ...input,
                error: noRate
                    ? localeString('general.fiatRateNotAvailable')
                    : input.forceUnit
                    ? input.error
                    : undefined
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
        if (this.isEdit || this.stepIndex === 0) return false;
        this.goBack();
        return true;
    };

    /**
     * Step 1's checks that need the store or the network: a name in use,
     * and a new custom relay that does not answer.
     */
    checkConnectionStep = async (): Promise<string | undefined> => {
        const { NostrWalletConnectStore, route } = this.props;
        const { form, original } = this.state;
        const { connection } = NostrWalletConnectStore.getConnection({
            connectionName: form.name.trim()
        });
        if (connection && connection.id !== route.params?.connectionId) {
            return localeString(
                'stores.NostrWalletConnectStore.error.connectionNameExists'
            );
        }
        const relayIsNew = !original || Form.isRelayChanged(form, original);
        if (Form.isCustomRelay(form) && relayIsNew) {
            const { status, error } = await NostrConnectUtils.pingRelay(
                Form.getRelayUrl(form)
            );
            if (!status) {
                return (
                    error ||
                    localeString(
                        'views.Settings.NostrWalletConnect.validation.invalidRelay'
                    )
                );
            }
        }
        return undefined;
    };

    next = async () => {
        const step = this.currentStep;
        if (step === 'review') {
            await this.save();
            return;
        }
        const error = Form.getStepError(
            step,
            this.state.form,
            this.formContext
        );
        if (error) {
            this.setState({ error });
            return;
        }
        if (step === 'connection') {
            this.setState({ checking: true, error: '' });
            const checkError = await this.checkConnectionStep();
            this.setState({ checking: false });
            if (checkError) {
                this.setState({ error: checkError });
                return;
            }
        }
        this.goToStep(this.steps[this.stepIndex + 1]);
    };

    // Saving

    // Hiding the header Back button doesn't stop the hardware back button
    // or the iOS swipe-back gesture from leaving mid-save, which is the
    // entry path for the overlapping-mutation races in
    // NostrWalletConnectStore (two saves in flight on one connection id).
    // Mirrors utils/DataClearUtils.ts's blockNavigationDuringWipe, but
    // releases once the save settles instead of holding until app restart.
    blockNavigation = (): (() => void) => {
        const { navigation } = this.props;
        navigation.setOptions?.({ gestureEnabled: false });
        const backSubscription = BackHandler.addEventListener(
            'hardwareBackPress',
            () => true
        );
        const removeBeforeRemove = navigation.addListener(
            'beforeRemove',
            (e: any) => e.preventDefault()
        );
        return () => {
            navigation.setOptions?.({
                gestureEnabled: this.isEdit || this.stepIndex === 0
            });
            backSubscription.remove();
            removeBeforeRemove();
        };
    };

    releaseGuard = () => {
        this.releaseNavGuard?.();
        this.releaseNavGuard = undefined;
    };

    save = async () => {
        // this.state.saving is stale until the next render, so a second tap
        // landing before then would re-enter here and orphan the first
        // guard's cleanup. This field is set synchronously, so it can't.
        if (this.releaseNavGuard) return;

        const { NostrWalletConnectStore, navigation, route } = this.props;
        const { form } = this.state;
        const connectionId = route.params?.connectionId;

        const error = Form.getFormError(form, this.formContext);
        if (error) {
            this.setState({ error });
            return;
        }

        this.setState({ saving: true, error: '' });
        this.releaseNavGuard = this.blockNavigation();
        try {
            if (this.isEdit && connectionId) {
                // creating checks this on step 1; editing has one page
                const checkError = await this.checkConnectionStep();
                if (checkError) throw new Error(checkError);

                const updated = await NostrWalletConnectStore.updateConnection(
                    connectionId,
                    Form.buildConnectionParams(form, { isEdit: true })
                );
                if (!updated.success) {
                    throw new Error(
                        NostrWalletConnectStore.errorMessage ||
                            localeString(
                                'stores.NostrWalletConnectStore.error.failedToUpdateConnection'
                            )
                    );
                }
                this.releaseGuard();
                // A relay change rotates the client secret; show the new
                // pairing URL so the app can re-connect.
                if (updated.nostrUrl) {
                    navigation.navigate('NWCConnectionQR', {
                        connectionId,
                        nostrUrl: updated.nostrUrl
                    });
                } else {
                    navigation.goBack();
                }
                return;
            }

            const nostrUrl = await NostrWalletConnectStore.createConnection(
                Form.buildConnectionParams(form, { isEdit: false })
            );
            if (!nostrUrl) {
                // the store sets errorMessage when it fails
                throw new Error(NostrWalletConnectStore.errorMessage || '');
            }
            this.releaseGuard();
            navigation.navigate('NWCConnectionQR', {
                connectionId: NostrWalletConnectStore.connections[0].id,
                nostrUrl
            });
        } catch (e) {
            this.setState({ error: (e as Error).message });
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

    renderBudget = () => {
        const { NostrWalletConnectStore, navigation } = this.props;
        const {
            form,
            budgetInput,
            maxBudgetSats,
            maxBudgetSource,
            originalConnection,
            saving
        } = this.state;
        return (
            <BudgetSection
                form={form}
                input={budgetInput}
                maxBudgetSats={maxBudgetSats}
                maxBudgetSource={maxBudgetSource}
                spentSats={originalConnection?.effectiveSpendSats}
                canOfferCashuSwitch={
                    NostrWalletConnectStore.canOfferCashuSwitch
                }
                disabled={saving}
                onChangeInput={this.changeBudgetInput}
                onQuickPick={this.pickBudget}
                onChangeRenewal={(renewal: BudgetRenewalType) =>
                    this.setField('budgetRenewal', renewal)
                }
                onShowInfo={this.showBudgetInfo}
                onOpenNWCSettings={() => navigation.navigate('NWCSettings')}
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
                return this.renderBudget();
            case 'review':
                return (
                    <>
                        <ReviewSummary
                            form={this.state.form}
                            onEditStep={this.goToStep}
                        />
                        {this.renderExpiry()}
                    </>
                );
        }
    };

    renderEdit = () => (
        <>
            {this.renderConnection()}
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
        const { error, saving, checking } = this.state;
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
                            dismissable
                            onPress={() => this.setState({ error: '' })}
                        />
                    )}
                    {this.isEdit ? (
                        this.renderEdit()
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
    }
});
