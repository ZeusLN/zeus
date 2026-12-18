import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { Icon } from '@rneui/themed';

import Amount from '../../../../components/Amount';
import AmountInput from '../../../../components/AmountInput';
import Pill from '../../../../components/Pill';
import { Body } from '../../../../components/text/Body';

import { themeColor } from '../../../../utils/ThemeUtils';
import { localeString } from '../../../../utils/LocaleUtils';
import DateTimeUtils from '../../../../utils/DateTimeUtils';
import { numberWithCommas } from '../../../../utils/UnitsUtils';
import { getRawAmountFromSats, RawAmount } from '../../../../utils/AmountUtils';
import NostrConnectUtils from '../../../../utils/NostrConnectUtils';
import { settingsStore, unitsStore } from '../../../../stores/Stores';
import {
    BUDGET_QUICK_PICKS,
    NWCConnectionForm,
    isWithinBudgetLimit,
    nextBudgetRenewal
} from '../../../../utils/NWCConnectionFormUtils';

import { BudgetRenewalType } from '../../../../models/NWCConnection';

import { FormSection, Notice, SegmentedControl } from './FormParts';

/**
 * What the amount input shows: the digits in the display unit, or in sats
 * (pinned, with the reason) when the unit is fiat and there is no rate.
 * `units` is the unit the digits are in, so the same digits after a unit
 * change can be told from the input re-reporting what it already shows.
 */
export type BudgetInput = RawAmount & { units?: string };

/** The unit the amount input shows its digits in, as AmountInput reads it. */
export const budgetUnits = (forceUnit?: string): string => {
    const units = forceUnit || unitsStore.units || '';
    return units === 'fiat' ? `fiat-${settingsStore.settings?.fiat}` : units;
};

export const budgetInputFromSats = (
    sats: number,
    previous?: BudgetInput
): BudgetInput => {
    const input: RawAmount =
        sats > 0
            ? getRawAmountFromSats(sats, previous?.forceUnit)
            : {
                  amount: '',
                  forceUnit: previous?.forceUnit,
                  // only the reason the input is pinned to sats outlives
                  // the amount it was shown for
                  error: previous?.forceUnit ? previous.error : undefined
              };
    return { ...input, units: budgetUnits(input.forceUnit) };
};

const SUMMARY_KEYS: Record<BudgetRenewalType, string> = {
    [BudgetRenewalType.Never]:
        'views.Settings.NostrWalletConnect.budgetSummary.never',
    [BudgetRenewalType.Daily]:
        'views.Settings.NostrWalletConnect.budgetSummary.daily',
    [BudgetRenewalType.Weekly]:
        'views.Settings.NostrWalletConnect.budgetSummary.weekly',
    [BudgetRenewalType.Monthly]:
        'views.Settings.NostrWalletConnect.budgetSummary.monthly',
    [BudgetRenewalType.Yearly]:
        'views.Settings.NostrWalletConnect.budgetSummary.yearly'
};

interface BudgetSectionProps {
    form: NWCConnectionForm;
    input: BudgetInput;
    maxBudgetSats: number;
    maxBudgetSource: 'lightning' | 'cashu';
    // what the connection has spent this period, when editing
    spentSats?: number;
    // the budget the edited connection is saved with: it can be kept even
    // when the balance has dropped below it
    originalBudgetSats?: number;
    // when the budget period that saving keeps began, when editing
    periodStart?: Date;
    canOfferCashuSwitch?: boolean;
    disabled?: boolean;
    onChangeInput: (input: BudgetInput, satAmount: string | number) => void;
    onQuickPick: (sats: number) => void;
    onChangeRenewal: (renewal: BudgetRenewalType) => void;
    onShowInfo: () => void;
    onOpenNWCSettings: () => void;
}

/** Step 2, for a connection that can pay: how much, and how often it renews. */
export default function BudgetSection(props: BudgetSectionProps) {
    const {
        form,
        input,
        maxBudgetSats,
        maxBudgetSource,
        spentSats,
        originalBudgetSats,
        periodStart,
        canOfferCashuSwitch,
        disabled,
        onChangeInput,
        onQuickPick,
        onChangeRenewal,
        onShowInfo,
        onOpenNWCSettings
    } = props;

    const renewalOptions = NostrConnectUtils.getBudgetRenewalOptions();
    const renewalIndex = renewalOptions.findIndex(
        (option) => option.key === form.budgetRenewal
    );
    const sats = (value: number) =>
        `${numberWithCommas(value)} ${localeString('general.sats')}`;

    const hasBalance = maxBudgetSats > 0;
    const canPick = (pick: number) =>
        isWithinBudgetLimit(pick, { maxBudgetSats, originalBudgetSats });
    const isEditing = spentSats !== undefined;
    const belowSpent =
        isEditing && form.budgetSats > 0 && form.budgetSats <= spentSats;
    const showsAmount = hasBalance || isEditing;

    // the amount in the other unit: fiat when there is a rate to show,
    // sats when the amount is already in fiat or BTC
    const units = budgetUnits(input.forceUnit);
    const inFiat = units.startsWith('fiat');
    const equivalentUnits =
        !inFiat && settingsStore.settings?.fiatEnabled
            ? 'fiat'
            : units !== 'sats'
            ? 'sats'
            : undefined;

    const nextRenewal = nextBudgetRenewal(form.budgetRenewal, periodStart);

    return (
        <View>
            <FormSection
                title={localeString('views.Settings.NostrWalletConnect.budget')}
                description={localeString(
                    'views.Settings.NostrWalletConnect.budgetDescription'
                )}
                accessory={
                    <Icon
                        name="info"
                        onPress={onShowInfo}
                        color={themeColor('text')}
                        underlayColor="transparent"
                        size={22}
                        accessibilityLabel={localeString(
                            'views.Settings.NostrWalletConnect.budgetInfo.accessibilityLabel'
                        )}
                    />
                }
            >
                {showsAmount ? (
                    <View style={styles.amount}>
                        <AmountInput
                            hideConversion
                            amount={input.amount}
                            forceUnit={input.forceUnit}
                            hideUnitChangeButton={!!input.forceUnit}
                            locked={disabled}
                            onAmountChange={(
                                amount: string,
                                satAmount: string | number
                            ) =>
                                onChangeInput(
                                    { ...input, amount: amount || '' },
                                    satAmount
                                )
                            }
                        />
                        <View style={styles.equivalent}>
                            {input.error ? (
                                <Body small color="warning">
                                    {input.error}
                                </Body>
                            ) : (
                                equivalentUnits && (
                                    <View style={styles.equivalentRow}>
                                        {/* Amount marks a fiat amount as
                                            approximate itself */}
                                        {equivalentUnits !== 'fiat' && (
                                            <Body color="secondaryText">
                                                ≈{' '}
                                            </Body>
                                        )}
                                        <Amount
                                            sats={form.budgetSats}
                                            fixedUnits={equivalentUnits}
                                            color="secondaryText"
                                        />
                                    </View>
                                )
                            )}
                        </View>
                        <View style={styles.quickPicks}>
                            {BUDGET_QUICK_PICKS.map((pick) => {
                                const selected = form.budgetSats === pick;
                                return (
                                    <Pill
                                        key={pick}
                                        title={sats(pick)}
                                        width="31%"
                                        height={36}
                                        // larger text or a longer word for
                                        // sats would wrap and be cut off
                                        shrinkToFit
                                        borderWidth={1}
                                        borderColor={
                                            selected
                                                ? themeColor('highlight')
                                                : themeColor('secondaryText')
                                        }
                                        backgroundColor={
                                            selected
                                                ? themeColor('highlight')
                                                : undefined
                                        }
                                        textColor={
                                            selected
                                                ? themeColor('background')
                                                : canPick(pick)
                                                ? themeColor('text')
                                                : themeColor('secondaryText')
                                        }
                                        onPress={
                                            disabled || !canPick(pick)
                                                ? undefined
                                                : () => onQuickPick(pick)
                                        }
                                    />
                                );
                            })}
                        </View>
                        <View style={styles.hint}>
                            <View style={styles.balanceRow}>
                                <Body small color="secondaryText">
                                    {localeString(
                                        'views.Settings.NostrWalletConnect.availableBalance'
                                    )}
                                </Body>
                                <Body small>{sats(maxBudgetSats)}</Body>
                            </View>
                            {isEditing && form.budgetSats > 0 && (
                                <Body small color="secondaryText">
                                    {localeString(
                                        'views.Settings.NostrWalletConnect.budgetUsed',
                                        {
                                            spent: numberWithCommas(spentSats),
                                            budget: sats(form.budgetSats)
                                        }
                                    )}
                                </Body>
                            )}
                        </View>
                        {belowSpent && (
                            <Notice
                                text={localeString(
                                    form.budgetRenewal ===
                                        BudgetRenewalType.Never
                                        ? 'views.Settings.NostrWalletConnect.warning.budgetBelowSpentNoRenewal'
                                        : 'views.Settings.NostrWalletConnect.warning.budgetBelowSpent'
                                )}
                            />
                        )}
                    </View>
                ) : (
                    <View
                        style={[
                            styles.noBalance,
                            { backgroundColor: themeColor('secondary') }
                        ]}
                    >
                        <Body color="secondaryText">
                            {maxBudgetSource === 'cashu'
                                ? localeString(
                                      'views.Settings.NostrWalletConnect.noCashuBalanceAvailable'
                                  )
                                : localeString(
                                      'views.Settings.NostrWalletConnect.noBalanceAvailable'
                                  )}
                        </Body>
                        {canOfferCashuSwitch && (
                            <TouchableOpacity
                                onPress={onOpenNWCSettings}
                                style={styles.cashuLink}
                            >
                                <Body color="highlight">
                                    {localeString(
                                        'views.Settings.NostrWalletConnect.enableCashuInSettings'
                                    )}
                                </Body>
                            </TouchableOpacity>
                        )}
                    </View>
                )}
            </FormSection>

            <FormSection
                title={localeString(
                    'views.Settings.NostrWalletConnect.budgetRenewal'
                )}
            >
                <SegmentedControl
                    options={renewalOptions.map((option) => option.title)}
                    selectedIndex={renewalIndex}
                    onPress={(index) =>
                        !disabled && onChangeRenewal(renewalOptions[index].key)
                    }
                />
                {showsAmount && form.budgetSats > 0 && (
                    <View
                        style={[
                            styles.summary,
                            { backgroundColor: themeColor('secondary') }
                        ]}
                    >
                        <Icon
                            name="info-outline"
                            size={18}
                            color={themeColor('secondaryText')}
                        />
                        <View style={styles.summaryText}>
                            <Body small color="secondaryText">
                                {localeString(
                                    SUMMARY_KEYS[form.budgetRenewal],
                                    {
                                        amount: sats(form.budgetSats)
                                    }
                                )}
                            </Body>
                            {nextRenewal && (
                                <Body small color="secondaryText">
                                    {localeString(
                                        'views.Settings.NostrWalletConnect.budgetNextRenewal',
                                        {
                                            date: DateTimeUtils.formatDate(
                                                nextRenewal
                                            )
                                        }
                                    )}
                                </Body>
                            )}
                        </View>
                    </View>
                )}
            </FormSection>
        </View>
    );
}

const styles = StyleSheet.create({
    amount: {
        marginHorizontal: 10
    },
    equivalent: {
        minHeight: 22,
        marginBottom: 6
    },
    equivalentRow: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    quickPicks: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        marginTop: 10
    },
    hint: {
        marginTop: 14,
        marginHorizontal: 5,
        gap: 4
    },
    balanceRow: {
        flexDirection: 'row',
        justifyContent: 'space-between'
    },
    summary: {
        flexDirection: 'row',
        gap: 8,
        marginTop: 12,
        marginHorizontal: 10,
        padding: 12,
        borderRadius: 8
    },
    summaryText: {
        flex: 1,
        gap: 4
    },
    noBalance: {
        marginHorizontal: 10,
        padding: 20,
        alignItems: 'center',
        borderRadius: 8
    },
    cashuLink: {
        marginTop: 10
    }
});
