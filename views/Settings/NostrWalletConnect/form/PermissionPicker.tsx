import React, { useEffect, useState } from 'react';
import {
    ScrollView,
    StyleSheet,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import { Icon } from '@rneui/themed';
import { Nip47Method } from '@getalby/sdk';

import Accordion from '../../../../components/Accordion';
import Switch from '../../../../components/Switch';

import { themeColor } from '../../../../utils/ThemeUtils';
import { localeString } from '../../../../utils/LocaleUtils';
import NostrConnectUtils from '../../../../utils/NostrConnectUtils';

import { PermissionType } from '../../../../models/NWCConnection';

// Every row is the text and, on the right, a slot as wide as a switch for
// the switch or the chevron, so the controls line up down the list.
const CONTROL_SLOT = 56;
// how far the single permissions under Custom are set in
const NESTED_INSET = 16;

/**
 * What a permission row shows: the title and description, a line above it
 * when it follows another row, and on the right the control (a switch, or
 * Custom's chevron) in a slot as wide as a switch.
 */
function RowContent({
    title,
    description,
    nested,
    divider,
    control
}: {
    title: string;
    description: string;
    // a single permission under Custom: set in and smaller
    nested?: boolean;
    divider?: boolean;
    control: React.ReactNode;
}) {
    return (
        <View style={[styles.row, nested && styles.nestedRow]}>
            {divider && (
                <View
                    style={[
                        styles.divider,
                        { backgroundColor: themeColor('separator') }
                    ]}
                />
            )}
            <View style={styles.rowText}>
                <Text
                    style={[
                        nested ? styles.nestedTitle : styles.title,
                        { color: themeColor('text') }
                    ]}
                >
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
            <View style={styles.controlSlot}>{control}</View>
        </View>
    );
}

/** A permission row with a switch; the whole row can be tapped. */
function PermissionRow({
    title,
    description,
    value,
    nested,
    divider,
    disabled,
    onPress
}: {
    title: string;
    description: string;
    value: boolean;
    nested?: boolean;
    divider?: boolean;
    disabled?: boolean;
    onPress: () => void;
}) {
    return (
        <TouchableOpacity
            onPress={onPress}
            disabled={disabled}
            activeOpacity={0.7}
            accessibilityRole="switch"
            accessibilityLabel={title}
            accessibilityHint={description}
            accessibilityState={{ checked: value, disabled }}
        >
            <RowContent
                title={title}
                description={description}
                nested={nested}
                divider={divider}
                control={
                    // the row is the switch for screen readers: without
                    // this TalkBack and VoiceOver can stop on both
                    <View
                        importantForAccessibility="no-hide-descendants"
                        accessibilityElementsHidden
                    >
                        <Switch
                            value={value}
                            onValueChange={onPress}
                            disabled={disabled}
                        />
                    </View>
                }
            />
        </TouchableOpacity>
    );
}

/**
 * The wallet permissions: the presets (one on at a time) and Custom, which
 * opens the single permissions; then under Additional permissions, Sign
 * Message, which goes with any of them.
 */
export default function PermissionPicker({
    permissions,
    permissionType,
    showSignMessage,
    disabled,
    scrollRef,
    onSelectPermissionType,
    onTogglePermission
}: {
    permissions: Nip47Method[];
    permissionType: PermissionType | null;
    showSignMessage: boolean;
    disabled?: boolean;
    // the screen's scroll view, so the opened Custom list scrolls into view
    scrollRef?: React.RefObject<ScrollView | null>;
    onSelectPermissionType: (permissionType: PermissionType) => void;
    onTogglePermission: (permission: Nip47Method) => void;
}) {
    const isCustom = permissionType === PermissionType.Custom;
    const [customOpen, setCustomOpen] = useState(isCustom);
    // opens it whenever the permissions turn custom while this is shown
    useEffect(() => {
        if (isCustom) setCustomOpen(true);
    }, [isCustom]);
    const presets = NostrConnectUtils.getPermissionTypes().filter(
        (option) => option.key !== PermissionType.Custom
    );
    const custom = NostrConnectUtils.getPermissionTypes().find(
        (option) => option.key === PermissionType.Custom
    )!;
    const signMessage = NostrConnectUtils.getSignMessagePermission();

    return (
        <View style={styles.container}>
            <View>
                {presets.map((option, index) => (
                    <PermissionRow
                        key={option.key}
                        title={option.title}
                        description={option.description}
                        value={permissionType === option.key}
                        divider={index > 0}
                        disabled={disabled}
                        onPress={() => onSelectPermissionType(option.key)}
                    />
                ))}
                <Accordion
                    id="nwc-custom-permissions"
                    title={custom.title}
                    embedded
                    open={customOpen}
                    onToggle={setCustomOpen}
                    disabled={disabled}
                    scrollRef={scrollRef}
                    renderHeader={(open) => (
                        <RowContent
                            title={custom.title}
                            description={custom.description}
                            divider
                            control={
                                <Icon
                                    name={open ? 'expand-less' : 'expand-more'}
                                    color={themeColor('secondaryText')}
                                    size={28}
                                />
                            }
                        />
                    )}
                >
                    <Text
                        style={[
                            styles.caption,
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
                                nested
                                disabled={disabled}
                                onPress={() => onTogglePermission(option.key)}
                            />
                        )
                    )}
                </Accordion>
            </View>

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
                    <View>
                        <PermissionRow
                            title={signMessage.title}
                            description={signMessage.description}
                            value={permissions.includes(signMessage.key)}
                            disabled={disabled}
                            onPress={() => onTogglePermission(signMessage.key)}
                        />
                    </View>
                </>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        marginHorizontal: 15,
        marginTop: 5
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        paddingVertical: 14
    },
    nestedRow: {
        marginLeft: NESTED_INSET,
        paddingVertical: 10
    },
    divider: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        height: StyleSheet.hairlineWidth
    },
    rowText: {
        flex: 1,
        gap: 3
    },
    title: {
        fontSize: 16,
        fontFamily: 'Roboto-Medium'
    },
    nestedTitle: {
        fontSize: 15,
        fontFamily: 'Roboto-Regular'
    },
    description: {
        fontSize: 13,
        lineHeight: 18,
        fontFamily: 'Roboto-Regular'
    },
    controlSlot: {
        width: CONTROL_SLOT,
        alignItems: 'flex-end',
        justifyContent: 'center'
    },
    caption: {
        marginLeft: NESTED_INSET,
        marginTop: 2,
        marginBottom: 2,
        fontSize: 13,
        fontFamily: 'Roboto-Regular'
    },
    heading: {
        marginTop: 24,
        marginBottom: 2,
        fontSize: 13,
        fontFamily: 'Roboto-Medium',
        textTransform: 'uppercase',
        letterSpacing: 0.5
    }
});
