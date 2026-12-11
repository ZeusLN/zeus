import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { Icon } from '@rneui/themed';

import AmountInput from '../../../../components/AmountInput';
import Pill from '../../../../components/Pill';
import { Body } from '../../../../components/text/Body';

import { themeColor } from '../../../../utils/ThemeUtils';
import { localeString } from '../../../../utils/LocaleUtils';
import { numberWithCommas } from '../../../../utils/UnitsUtils';
import { getRawAmountFromSats, RawAmount } from '../../../../utils/AmountUtils';
import NostrConnectUtils from '../../../../utils/NostrConnectUtils';
import {
    BUDGET_QUICK_PICKS,
    NWCConnectionForm
} from '../../../../utils/NWCConnectionFormUtils';

import { BudgetRenewalType } from '../../../../models/NWCConnection';

import { FormSection, Notice, SegmentedControl } from './FormParts';

/**
 * What the amount input shows: the digits in the display unit, or in sats
 * (pinned, with the reason) when the unit is fiat and there is no rate.
 */
export type BudgetInput = RawAmount;

export const budgetInputFromSats = (
    sats: number,
    previous?: BudgetInput
): BudgetInput =>
    sats > 0
        ? getRawAmountFromSats(sats, previous?.forceUnit)
        : {
              amount: '',
              forceUnit: previous?.forceUnit,
              error: previous?.error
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
    canOfferCashuSwitch?: boolean;
    disabled?: boolean;
    onChangeInput: (input: BudgetInput, satAmount: string | number) => void;
    onQuickPick: (sats: number) => void;
    onChangeRenewal: (renewal: BudgetRenewalType) => void;
    onShowInfo: () => void;
    onOpenNWCSettings: () => void;
    // called before the amount keypad opens
    onNavigateAway?: () => void;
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
        canOfferCashuSwitch,
        disabled,
        onChangeInput,
        onQuickPick,
        onChangeRenewal,
        onShowInfo,
        onOpenNWCSettings,
        onNavigateAway
    } = props;

    const renewalOptions = NostrConnectUtils.getBudgetRenewalOptions();
    const renewalIndex = renewalOptions.findIndex(
        (option) => option.key === form.budgetRenewal
    );
    const sats = (value: number) =>
        `${numberWithCommas(value)} ${localeString('general.sats')}`;

    const hasBalance = maxBudgetSats > 0;
    const canPick = (pick: number) =>
        pick <= maxBudgetSats ||
        (!!originalBudgetSats && pick <= originalBudgetSats);
    const isEditing = spentSats !== undefined;
    const belowSpent =
        isEditing && form.budgetSats > 0 && form.budgetSats <= spentSats;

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
                {hasBalance || isEditing ? (
                    <View style={styles.amount}>
                        <AmountInput
                            amount={input.amount}
                            forceUnit={input.forceUnit}
                            hideUnitChangeButton={!!input.forceUnit}
                            fiatError={input.error}
                            locked={disabled}
                            onNavigateAway={onNavigateAway}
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
                        <View style={styles.quickPicks}>
                            {BUDGET_QUICK_PICKS.map((pick) => (
                                <Pill
                                    key={pick}
                                    title={numberWithCommas(pick)}
                                    width="31%"
                                    height={36}
                                    borderWidth={1}
                                    borderColor={
                                        form.budgetSats === pick
                                            ? themeColor('highlight')
                                            : themeColor('secondaryText')
                                    }
                                    textColor={
                                        canPick(pick)
                                            ? themeColor('text')
                                            : themeColor('secondaryText')
                                    }
                                    onPress={
                                        disabled || !canPick(pick)
                                            ? undefined
                                            : () => onQuickPick(pick)
                                    }
                                />
                            ))}
                        </View>
                        <View style={styles.hint}>
                            <Body small color="secondaryText">
                                {localeString(
                                    'views.Settings.NostrWalletConnect.budgetAvailable',
                                    { amount: sats(maxBudgetSats) }
                                )}
                            </Body>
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
            </FormSection>
        </View>
    );
}

const styles = StyleSheet.create({
    amount: {
        marginHorizontal: 10
    },
    quickPicks: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        marginTop: 10
    },
    hint: {
        marginTop: 10,
        marginHorizontal: 5,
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
