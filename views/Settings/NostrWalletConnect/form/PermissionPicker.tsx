import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Icon } from '@rneui/themed';
import { Nip47Method } from '@getalby/sdk';

import Switch from '../../../../components/Switch';

import { themeColor } from '../../../../utils/ThemeUtils';
import { localeString } from '../../../../utils/LocaleUtils';
import NostrConnectUtils from '../../../../utils/NostrConnectUtils';

import { PermissionType } from '../../../../models/NWCConnection';

import AnimatedEntry from './AnimatedEntry';

// One icon per access level, so the options can be told apart at a glance
const ICONS: Record<PermissionType, string> = {
    [PermissionType.FullAccess]: 'account-balance-wallet',
    [PermissionType.ReadOnly]: 'visibility',
    [PermissionType.InvoiceOnly]: 'call-received',
    [PermissionType.Custom]: 'tune'
};
const SIGN_MESSAGE_ICON = 'vpn-key';

/**
 * One permission row: an optional icon, title and description, and on the right
 * a switch, or for Custom a chevron that opens its list. The whole row can
 * be tapped.
 */
function PermissionRow({
    icon,
    title,
    description,
    value,
    expanded,
    disabled,
    onPress
}: {
    icon?: string;
    title: string;
    description: string;
    // the switch's state; leave out for a row that opens a list
    value?: boolean;
    // for a row that opens a list: whether it is open
    expanded?: boolean;
    disabled?: boolean;
    onPress: () => void;
}) {
    const isSwitch = value !== undefined;
    const active = isSwitch ? value : expanded;
    return (
        <TouchableOpacity
            onPress={onPress}
            disabled={disabled}
            activeOpacity={0.7}
            accessibilityRole={isSwitch ? 'switch' : 'button'}
            accessibilityLabel={title}
            accessibilityHint={description}
            accessibilityState={
                isSwitch ? { checked: value, disabled } : { expanded, disabled }
            }
            style={styles.row}
        >
            {!!icon && (
                <View
                    style={[
                        styles.iconBadge,
                        { backgroundColor: themeColor('secondary') }
                    ]}
                >
                    <Icon
                        name={icon}
                        size={20}
                        color={
                            active
                                ? themeColor('highlight')
                                : themeColor('secondaryText')
                        }
                    />
                </View>
            )}
            <View style={styles.rowText}>
                <Text style={[styles.title, { color: themeColor('text') }]}>
                    {title}
                </Text>
                <Text
                    style={[
                        styles.description,
                        { color: themeColor('secondaryText') }
                    ]}
                >
                    {description}
                </Text>
            </View>
            {isSwitch ? (
                <Switch
                    value={value}
                    onValueChange={onPress}
                    disabled={disabled}
                />
            ) : (
                <Icon
                    name={expanded ? 'expand-less' : 'chevron-right'}
                    color={themeColor('text')}
                    size={28}
                />
            )}
        </TouchableOpacity>
    );
}

/**
 * The wallet permissions: the presets (one on at a time), Custom, which
 * opens the single permissions, and under Additional permissions, Sign
 * Message, which goes with any of them.
 */
export default function PermissionPicker({
    permissions,
    permissionType,
    showSignMessage,
    disabled,
    onSelectPermissionType,
    onTogglePermission
}: {
    permissions: Nip47Method[];
    permissionType: PermissionType | null;
    showSignMessage: boolean;
    disabled?: boolean;
    onSelectPermissionType: (permissionType: PermissionType) => void;
    onTogglePermission: (permission: Nip47Method) => void;
}) {
    const [customOpen, setCustomOpen] = useState(
        permissionType === PermissionType.Custom
    );
    const presets = NostrConnectUtils.getPermissionTypes().filter(
        (option) => option.key !== PermissionType.Custom
    );
    const custom = NostrConnectUtils.getPermissionTypes().find(
        (option) => option.key === PermissionType.Custom
    )!;
    const signMessage = NostrConnectUtils.getSignMessagePermission();

    return (
        <View style={styles.container}>
            {presets.map((option) => (
                <PermissionRow
                    key={option.key}
                    icon={ICONS[option.key]}
                    title={option.title}
                    description={option.description}
                    value={permissionType === option.key}
                    disabled={disabled}
                    onPress={() => onSelectPermissionType(option.key)}
                />
            ))}

            <PermissionRow
                icon={ICONS[PermissionType.Custom]}
                title={custom.title}
                description={custom.description}
                expanded={customOpen}
                disabled={disabled}
                onPress={() => setCustomOpen(!customOpen)}
            />
            {customOpen && (
                <AnimatedEntry animationKey="custom" fromY={-8} animateOnMount>
                    <View style={styles.customList}>
                        <Text
                            style={[
                                styles.description,
                                { color: themeColor('secondaryText') }
                            ]}
                        >
                            {localeString(
                                'views.Settings.NostrWalletConnect.authorizeAppTo'
                            )}
                        </Text>
                        {NostrConnectUtils.getWalletPermissionOptions().map(
                            (option) => (
                                <PermissionRow
                                    key={option.key}
                                    title={option.title}
                                    description={option.description}
                                    value={permissions.includes(option.key)}
                                    disabled={disabled}
                                    onPress={() =>
                                        onTogglePermission(option.key)
                                    }
                                />
                            )
                        )}
                    </View>
                </AnimatedEntry>
            )}

            {showSignMessage && (
                <>
                    <Text
                        style={[
                            styles.heading,
                            { color: themeColor('secondaryText') }
                        ]}
                    >
                        {localeString(
                            'views.Settings.NostrWalletConnect.additionalPermissions'
                        )}
                    </Text>
                    <PermissionRow
                        icon={SIGN_MESSAGE_ICON}
                        title={signMessage.title}
                        description={signMessage.description}
                        value={permissions.includes(signMessage.key)}
                        disabled={disabled}
                        onPress={() => onTogglePermission(signMessage.key)}
                    />
                </>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        marginHorizontal: 15
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 10
    },
    rowText: {
        flex: 1,
        gap: 4
    },
    title: {
        fontSize: 17,
        fontFamily: 'Roboto-Regular'
    },
    description: {
        fontSize: 14,
        fontFamily: 'Roboto-Regular'
    },
    iconBadge: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center'
    },
    // under the Custom row, lined up with its text
    customList: {
        marginLeft: 48,
        paddingBottom: 5
    },
    heading: {
        marginTop: 20,
        marginBottom: 2,
        fontSize: 13,
        fontFamily: 'Roboto-Medium',
        textTransform: 'uppercase',
        letterSpacing: 0.5
    }
});
