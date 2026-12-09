import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Nip47Method } from '@getalby/sdk';

import DropdownSetting from '../../../../components/DropdownSetting';
import TextInput from '../../../../components/TextInput';

import { themeColor } from '../../../../utils/ThemeUtils';
import { localeString } from '../../../../utils/LocaleUtils';
import {
    CUSTOM_RELAY,
    FormContext,
    NWCConnectionForm,
    isCustomRelay,
    isValidRelayUrl
} from '../../../../utils/NWCConnectionFormUtils';

import { PermissionType } from '../../../../models/NWCConnection';

import { FormSection, Notice } from './FormParts';
import PermissionPicker from './PermissionPicker';

interface ConnectionSectionProps {
    form: NWCConnectionForm;
    context: FormContext;
    disabled?: boolean;
    // shown when an edit moves the connection to another relay
    relayChanged?: boolean;
    showSignMessage: boolean;
    scrollRef?: React.RefObject<ScrollView | null>;
    onChangeName: (name: string) => void;
    onChangeRelay: (relay: string) => void;
    onChangeCustomRelayUrl: (url: string) => void;
    onSelectPermissionType: (permissionType: PermissionType) => void;
    onTogglePermission: (permission: Nip47Method) => void;
}

/** Step 1: what the connection is called, where it listens, and what it may do. */
export default function ConnectionSection(props: ConnectionSectionProps) {
    const {
        form,
        context,
        disabled,
        relayChanged,
        showSignMessage,
        scrollRef,
        onChangeName,
        onChangeRelay,
        onChangeCustomRelayUrl,
        onSelectPermissionType,
        onTogglePermission
    } = props;

    const customRelayInvalid =
        isCustomRelay(form) &&
        form.customRelayUrl.trim().length > 0 &&
        !isValidRelayUrl(form.customRelayUrl.trim(), context);

    return (
        <View>
            <FormSection
                title={localeString(
                    'views.Settings.NostrWalletConnect.connectionName'
                )}
            >
                <TextInput
                    placeholder={localeString(
                        'views.Settings.NostrWalletConnect.enterConnectionName'
                    )}
                    value={form.name}
                    onChangeText={onChangeName}
                    locked={disabled}
                    style={styles.input}
                />
            </FormSection>

            <FormSection
                title={localeString('views.Settings.NostrWalletConnect.relay')}
            >
                <View style={styles.input}>
                    <DropdownSetting
                        title={localeString(
                            'views.Settings.NostrWalletConnect.chooseRelay'
                        )}
                        selectedValue={form.relay}
                        disabled={disabled}
                        onValueChange={onChangeRelay}
                        values={[
                            ...context.defaultRelays.map((relay) => ({
                                key: relay,
                                value: relay
                            })),
                            {
                                key: localeString('general.custom'),
                                value: CUSTOM_RELAY
                            }
                        ]}
                    />
                </View>
                {isCustomRelay(form) && (
                    <TextInput
                        placeholder={localeString(
                            'views.Settings.NostrWalletConnect.customNostrUrlPlaceholder'
                        )}
                        value={form.customRelayUrl}
                        onChangeText={onChangeCustomRelayUrl}
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="url"
                        locked={disabled}
                        style={styles.input}
                        textColor={
                            customRelayInvalid
                                ? themeColor('error')
                                : themeColor('text')
                        }
                    />
                )}
                {relayChanged && (
                    <Notice
                        text={localeString(
                            'views.Settings.NostrWalletConnect.relayChangeWarning'
                        )}
                    />
                )}
            </FormSection>

            <FormSection
                title={localeString(
                    'views.Settings.NostrWalletConnect.chooseWalletPermissions'
                )}
            >
                <PermissionPicker
                    permissions={form.permissions}
                    permissionType={form.permissionType}
                    showSignMessage={showSignMessage}
                    disabled={disabled}
                    scrollRef={scrollRef}
                    onSelectPermissionType={onSelectPermissionType}
                    onTogglePermission={onTogglePermission}
                />
            </FormSection>
        </View>
    );
}

const styles = StyleSheet.create({
    input: {
        marginHorizontal: 10
    }
});
