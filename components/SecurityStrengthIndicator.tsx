import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { Icon } from '@rneui/themed';

import Text from './Text';
import type {
    SecurityCueSpec,
    SecurityCueTone
} from '../utils/QuantumTripwireUtils';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

interface SecurityStrengthIndicatorProps {
    cue: SecurityCueSpec;
    testID?: string;
    compact?: boolean;
}

export function resolveSecurityCueColor(tone: SecurityCueTone): string {
    switch (tone) {
        case 'green':
            return themeColor('success');
        case 'gold':
        case 'amber':
            return themeColor('highlight');
        case 'danger':
            return themeColor('warning');
        default:
            return themeColor('secondaryText');
    }
}

export default function SecurityStrengthIndicator({
    cue,
    testID,
    compact = false
}: SecurityStrengthIndicatorProps) {
    const activeColor = resolveSecurityCueColor(cue.tone);
    const emptyColor = 'rgba(167, 169, 172, 0.28)';

    return (
        <View
            style={[styles.row, compact && styles.rowCompact]}
            testID={testID}
        >
            <Icon
                name={cue.iconName}
                type="material"
                size={15}
                color={activeColor}
                containerStyle={styles.icon}
            />
            <View style={styles.bars}>
                {Array.from({ length: cue.total }).map((_, idx) => (
                    <View
                        key={idx}
                        style={[
                            styles.bar,
                            {
                                backgroundColor:
                                    idx < cue.filled ? activeColor : emptyColor
                            }
                        ]}
                    />
                ))}
            </View>
            <Text
                style={{
                    ...styles.label,
                    color: activeColor
                }}
            >
                {localeString(cue.labelKey)}
            </Text>
        </View>
    );
}

const styles = StyleSheet.create({
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        marginTop: 3,
        marginBottom: 4,
        flexWrap: 'wrap'
    },
    rowCompact: {
        marginTop: 0,
        marginBottom: 0
    },
    icon: {
        marginRight: 5
    },
    bars: {
        flexDirection: 'row',
        alignItems: 'center',
        marginRight: 7
    },
    bar: {
        width: 12,
        height: 4,
        borderRadius: 2,
        marginRight: 3
    },
    label: {
        fontFamily: 'Roboto-Medium',
        fontSize: 11
    }
});
