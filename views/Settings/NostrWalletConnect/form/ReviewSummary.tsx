import React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { Icon } from '@rneui/themed';

import { Body } from '../../../../components/text/Body';

import { themeColor } from '../../../../utils/ThemeUtils';
import { localeString } from '../../../../utils/LocaleUtils';
import { numberWithCommas } from '../../../../utils/UnitsUtils';
import NostrConnectUtils from '../../../../utils/NostrConnectUtils';
import {
    FormStep,
    NWCConnectionForm,
    canPay,
    getRelayUrl
} from '../../../../utils/NWCConnectionFormUtils';

import { PermissionType } from '../../../../models/NWCConnection';

import { FormSection, InfoNote } from './FormParts';

const permissionsSummary = (form: NWCConnectionForm): string => {
    const preset = NostrConnectUtils.getPermissionTypes().find(
        (option) =>
            option.key === form.permissionType &&
            option.key !== PermissionType.Custom
    );
    const list = (permissions: typeof form.permissions) =>
        permissions
            .map((permission) =>
                NostrConnectUtils.getPermissionShortDescription(permission)
            )
            .join(', ');
    if (!preset) return list(form.permissions);
    // a preset keeps Sign Message apart from it, so name it next to it
    return form.permissions.includes('sign_message')
        ? `${preset.title}, ${list(['sign_message'])}`
        : preset.title;
};

function SummaryRow({
    label,
    value,
    disabled,
    onPress
}: {
    label: string;
    value: string;
    disabled?: boolean;
    onPress: () => void;
}) {
    return (
        <TouchableOpacity
            onPress={onPress}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${value}`}
            style={[styles.row, { borderBottomColor: themeColor('secondary') }]}
        >
            <View style={styles.rowText}>
                <Body small color="secondaryText">
                    {label}
                </Body>
                <Body>{value}</Body>
            </View>
            <Icon
                name="chevron-right"
                color={themeColor('secondaryText')}
                size={24}
            />
        </TouchableOpacity>
    );
}

/** Step 3: the choices of the earlier steps. A row opens its step again. */
export default function ReviewSummary({
    form,
    showPaymentSource,
    disabled,
    onEditStep
}: {
    form: NWCConnectionForm;
    // the budget step had a payment source to choose
    showPaymentSource?: boolean;
    // while saving: the steps cannot be opened again
    disabled?: boolean;
    onEditStep: (step: FormStep) => void;
}) {
    const renewal = NostrConnectUtils.getBudgetRenewalOptions().find(
        (option) => option.key === form.budgetRenewal
    );
    return (
        <FormSection
            title={localeString('views.Settings.NostrWalletConnect.summary')}
        >
            <View style={styles.rows}>
                <SummaryRow
                    label={localeString(
                        'views.Settings.NostrWalletConnect.connectionName'
                    )}
                    value={form.name.trim()}
                    disabled={disabled}
                    onPress={() => onEditStep('connection')}
                />
                <SummaryRow
                    label={localeString(
                        'views.Settings.NostrWalletConnect.relay'
                    )}
                    value={getRelayUrl(form)}
                    disabled={disabled}
                    onPress={() => onEditStep('connection')}
                />
                <SummaryRow
                    label={localeString(
                        'views.Settings.NostrWalletConnect.permissions'
                    )}
                    value={permissionsSummary(form)}
                    disabled={disabled}
                    onPress={() => onEditStep('connection')}
                />
                {canPay(form) && showPaymentSource && (
                    <SummaryRow
                        label={localeString(
                            'views.Settings.NostrWalletConnect.paymentSource'
                        )}
                        value={NostrConnectUtils.getPaymentSourceTitle(
                            form.paymentSource
                        )}
                        disabled={disabled}
                        onPress={() => onEditStep('budget')}
                    />
                )}
                {canPay(form) && (
                    <SummaryRow
                        label={localeString(
                            'views.Settings.NostrWalletConnect.budget'
                        )}
                        value={`${numberWithCommas(
                            form.budgetSats
                        )} ${localeString('general.sats')} · ${
                            renewal?.title ?? ''
                        }`}
                        disabled={disabled}
                        onPress={() => onEditStep('budget')}
                    />
                )}
            </View>
            {canPay(form) && (
                <InfoNote style={styles.paymentsNote}>
                    <Body small color="secondaryText">
                        {localeString(
                            'views.Settings.NostrWalletConnect.reviewPaymentsNote'
                        )}
                    </Body>
                </InfoNote>
            )}
        </FormSection>
    );
}

const styles = StyleSheet.create({
    rows: {
        marginHorizontal: 15
    },
    // lined up with the rows above
    paymentsNote: {
        marginTop: 16,
        marginHorizontal: 15
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
        gap: 10
    },
    rowText: {
        flex: 1,
        gap: 2
    }
});
