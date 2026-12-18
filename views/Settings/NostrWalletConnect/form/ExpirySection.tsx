import React from 'react';
import { StyleSheet, View } from 'react-native';

import DropdownSetting from '../../../../components/DropdownSetting';
import TextInput from '../../../../components/TextInput';
import { Body } from '../../../../components/text/Body';

import { localeString } from '../../../../utils/LocaleUtils';
import DateTimeUtils from '../../../../utils/DateTimeUtils';
import NostrConnectUtils from '../../../../utils/NostrConnectUtils';
import {
    CUSTOM_EXPIRY_MAX,
    CUSTOM_EXPIRY_MIN,
    NWCConnectionForm,
    isCustomExpiry
} from '../../../../utils/NWCConnectionFormUtils';

import { TimeUnit } from '../../../../models/NWCConnection';

import { FormSection, SegmentedControl } from './FormParts';

interface ExpirySectionProps {
    form: NWCConnectionForm;
    // the date the connection expires. The presets count from when they are
    // picked, so the selected one does not tell it when editing.
    showDate?: boolean;
    disabled?: boolean;
    onSelectPreset: (index: number) => void;
    onChangeCustomExpiry: (change: { value?: string; unit?: TimeUnit }) => void;
}

/** When the connection stops working: shown on Review, for every connection. */
export default function ExpirySection(props: ExpirySectionProps) {
    const { form, showDate, disabled, onSelectPreset, onChangeCustomExpiry } =
        props;
    const { expiresAt } = form;
    const expired = !!expiresAt && expiresAt.getTime() <= Date.now();

    return (
        <FormSection
            title={localeString(
                'views.Settings.NostrWalletConnect.connectionExpiration'
            )}
            description={localeString(
                'views.Settings.NostrWalletConnect.connectionExpirationDescription'
            )}
        >
            <SegmentedControl
                options={NostrConnectUtils.getExpiryPresetButtons()}
                selectedIndex={form.expiryPresetIndex}
                onPress={(index) => !disabled && onSelectPreset(index)}
            />

            {isCustomExpiry(form) && (
                <View style={styles.custom}>
                    <TextInput
                        placeholder={`${CUSTOM_EXPIRY_MIN}-${CUSTOM_EXPIRY_MAX}`}
                        value={form.customExpiryValue?.toString() ?? ''}
                        onChangeText={(value: string) =>
                            onChangeCustomExpiry({ value })
                        }
                        keyboardType="numeric"
                        locked={disabled}
                        style={styles.customField}
                    />
                    <View style={styles.customField}>
                        <DropdownSetting
                            selectedValue={form.customExpiryUnit}
                            disabled={disabled}
                            values={NostrConnectUtils.TIME_UNITS.map(
                                (unit) => ({
                                    key: unit,
                                    translateKey:
                                        NostrConnectUtils.TIME_UNIT_LABEL_KEYS[
                                            unit
                                        ],
                                    value: unit
                                })
                            )}
                            onValueChange={(unit: TimeUnit) =>
                                onChangeCustomExpiry({ unit })
                            }
                        />
                    </View>
                </View>
            )}

            {showDate && expiresAt && (
                <View style={styles.date}>
                    <Body small color="secondaryText">
                        {`${localeString(
                            expired
                                ? 'channel.expirationStatus.expired'
                                : 'general.expiresAt'
                        )}: ${DateTimeUtils.formatDateTime(expiresAt)}`}
                    </Body>
                </View>
            )}
        </FormSection>
    );
}

const styles = StyleSheet.create({
    custom: {
        flexDirection: 'row',
        gap: 8,
        marginHorizontal: 10,
        marginTop: 10
    },
    customField: {
        flex: 1
    },
    date: {
        marginHorizontal: 15,
        marginTop: 10
    }
});
