import React from 'react';

import { localeString } from '../../../../utils/LocaleUtils';

import { ConnectionPaymentSourceType } from '../../../../models/NWCConnection';

import { FormSection, SegmentedControl } from './FormParts';

const PAYMENT_SOURCES: ConnectionPaymentSourceType[] = ['lightning', 'cashu'];

export const paymentSourceTitle = (
    source?: ConnectionPaymentSourceType
): string =>
    source === 'cashu'
        ? localeString('general.cashu')
        : localeString('general.lightning');

/** Which balance the connection spends from and receives to. */
export default function PaymentSourceSection({
    selected,
    disabled,
    onSelect
}: {
    selected: ConnectionPaymentSourceType;
    disabled?: boolean;
    onSelect: (source: ConnectionPaymentSourceType) => void;
}) {
    return (
        <FormSection
            title={localeString(
                'views.Settings.NostrWalletConnect.paymentSource'
            )}
            description={localeString(
                'views.Settings.NostrWalletConnect.paymentSourceDescription'
            )}
        >
            <SegmentedControl
                options={PAYMENT_SOURCES.map(paymentSourceTitle)}
                selectedIndex={PAYMENT_SOURCES.indexOf(selected)}
                onPress={(index) =>
                    !disabled && onSelect(PAYMENT_SOURCES[index])
                }
            />
        </FormSection>
    );
}
