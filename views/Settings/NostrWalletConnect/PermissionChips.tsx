import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Icon } from '@rneui/themed';
import { Nip47Method } from '@getalby/sdk';

import { themeColor } from '../../../utils/ThemeUtils';
import { localeString } from '../../../utils/LocaleUtils';
import NostrConnectUtils, {
    IndividualPermissionOption
} from '../../../utils/NostrConnectUtils';

function PermissionChip({
    label,
    description,
    allowed,
    onPress
}: {
    label: string;
    description: string;
    allowed: boolean;
    onPress?: () => void;
}) {
    const color = allowed ? themeColor('text') : themeColor('secondaryText');
    return (
        <TouchableOpacity
            style={[styles.chip, { backgroundColor: themeColor('secondary') }]}
            onPress={onPress}
            disabled={!onPress}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={description}
            accessibilityState={{ checked: allowed }}
        >
            <Icon
                name={allowed ? 'check' : 'close'}
                size={16}
                color={
                    allowed
                        ? themeColor('success')
                        : themeColor('secondaryText')
                }
            />
            <Text style={[styles.label, { color }]}>{label}</Text>
        </TouchableOpacity>
    );
}

/**
 * What a connection may do: "Permissions · 6 of 7", then one chip per
 * permission, the allowed ones first with a check, the others with a cross.
 * Tapping a chip calls `onPressPermission`, to explain the permission.
 */
export default function PermissionChips({
    permissions,
    onPressPermission
}: {
    permissions: Nip47Method[];
    onPressPermission?: (permission: IndividualPermissionOption) => void;
}) {
    const options = NostrConnectUtils.getAvailablePermissions();
    const allowed = options.filter((option) =>
        permissions.includes(option.key)
    );
    const notAllowed = options.filter(
        (option) => !permissions.includes(option.key)
    );

    return (
        <View>
            <View style={styles.header}>
                <Text style={[styles.title, { color: themeColor('text') }]}>
                    {localeString(
                        'views.Settings.NostrWalletConnect.permissions'
                    )}
                </Text>
                <Text
                    style={[
                        styles.count,
                        { color: themeColor('secondaryText') }
                    ]}
                >
                    {localeString(
                        'views.Settings.NostrWalletConnect.permissionsCount',
                        { count: allowed.length, total: options.length }
                    )}
                </Text>
            </View>
            <View style={styles.chips}>
                {allowed.map((option) => (
                    <PermissionChip
                        key={option.key}
                        label={option.title}
                        description={option.description}
                        allowed
                        onPress={
                            onPressPermission &&
                            (() => onPressPermission(option))
                        }
                    />
                ))}
                {notAllowed.map((option) => (
                    <PermissionChip
                        key={option.key}
                        label={option.title}
                        description={option.description}
                        allowed={false}
                        onPress={
                            onPressPermission &&
                            (() => onPressPermission(option))
                        }
                    />
                ))}
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 12
    },
    title: {
        fontSize: 16,
        fontFamily: 'Roboto-Medium'
    },
    count: {
        fontSize: 14,
        fontFamily: 'Roboto-Regular'
    },
    chips: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8
    },
    chip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        height: 36,
        paddingHorizontal: 14,
        borderRadius: 18
    },
    label: {
        fontSize: 14,
        fontFamily: 'Roboto-Regular'
    }
});
