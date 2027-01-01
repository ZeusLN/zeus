import * as React from 'react';
import {
    Platform,
    StyleSheet,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';

import type { OnchainAddressIssue } from '../utils/AddressUtils';
import { localeString } from '../utils/LocaleUtils';
import { addressGroupColors, themeColor } from '../utils/ThemeUtils';
import { showCopiedToast } from './CopiedToast';

export function AddressIssue({ issue }: { issue?: OnchainAddressIssue }) {
    if (!issue) return null;
    return (
        <Text
            accessibilityLiveRegion="polite"
            style={[styles.issue, { color: themeColor('text') }]}
        >
            {localeString(`views.Send.addressIssue.${issue}`)}
        </Text>
    );
}

interface Props {
    address: string;
    issue?: OnchainAddressIssue;
    label?: string;
    small?: boolean;
    // Offered next to the label, to replace the address
    onChange?: () => void;
}

export default function OnchainDestination({
    address,
    issue,
    label,
    small,
    onChange
}: Props) {
    const colors = addressGroupColors(themeColor('secondary'));

    const copy = () => {
        Clipboard.setString(address);
        showCopiedToast();
    };

    // The groups are for display only: the clipboard and screen readers get
    // the address as it is
    const groups = address.match(/[\s\S]{1,4}/g) || [];

    return (
        <View style={styles.container}>
            <View style={styles.header}>
                <Text
                    style={[
                        styles.label,
                        { color: themeColor('secondaryText') }
                    ]}
                >
                    {label || localeString('general.destination')}
                </Text>
                {onChange && (
                    <TouchableOpacity
                        accessibilityRole="button"
                        hitSlop={12}
                        onPress={onChange}
                    >
                        <Text
                            style={[
                                styles.change,
                                { color: themeColor('highlight') }
                            ]}
                        >
                            {localeString('general.change')}
                        </Text>
                    </TouchableOpacity>
                )}
            </View>
            <TouchableOpacity
                accessible
                accessibilityRole="text"
                accessibilityLabel={address}
                accessibilityActions={[
                    { name: 'copy', label: localeString('general.copy') }
                ]}
                onAccessibilityAction={(event) => {
                    if (event.nativeEvent.actionName === 'copy') copy();
                }}
                activeOpacity={1}
                onLongPress={copy}
                style={[
                    styles.card,
                    {
                        backgroundColor: themeColor('secondary'),
                        borderColor: issue ? themeColor('error') : 'transparent'
                    }
                ]}
            >
                {groups.map((group, index) => {
                    const strong = index % 2 === 0;
                    return (
                        <Text
                            key={index}
                            style={[
                                styles.group,
                                small && styles.groupSmall,
                                {
                                    color: colors[strong ? 0 : 1],
                                    fontWeight: strong ? 'bold' : 'normal'
                                }
                            ]}
                        >
                            {group}
                        </Text>
                    );
                })}
            </TouchableOpacity>
            <AddressIssue issue={issue} />
        </View>
    );
}

const styles = StyleSheet.create({
    container: { marginBottom: 12 },
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 8
    },
    label: { fontSize: 16 },
    change: { fontSize: 14 },
    // An address reads left to right in every language
    card: {
        direction: 'ltr',
        flexDirection: 'row',
        flexWrap: 'wrap',
        columnGap: 10,
        rowGap: 6,
        borderRadius: 10,
        borderWidth: 1,
        padding: 14
    },
    group: {
        fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
        fontSize: 18,
        writingDirection: 'ltr'
    },
    groupSmall: { fontSize: 15 },
    issue: { fontSize: 14, marginTop: 8 }
});
