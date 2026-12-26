import * as React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { Icon } from '@rneui/themed';

import Text from './Text';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

interface QuantumTripwireBannerProps {
    hasWeakenedSettings: boolean;
    onPress: () => void;
    testID?: string;
}

export default function QuantumTripwireBanner({
    hasWeakenedSettings,
    onPress,
    testID = 'quantum-tripwire-banner'
}: QuantumTripwireBannerProps) {
    const accent = hasWeakenedSettings
        ? themeColor('warning')
        : themeColor('success');

    return (
        <TouchableOpacity
            testID={testID}
            onPress={onPress}
            style={[
                styles.container,
                {
                    borderColor: accent,
                    backgroundColor: hasWeakenedSettings
                        ? 'rgba(225, 76, 76, 0.14)'
                        : 'rgba(70, 190, 67, 0.14)'
                }
            ]}
        >
            <Icon
                name={hasWeakenedSettings ? 'warning' : 'verified-user'}
                type="material"
                size={20}
                color={accent}
                containerStyle={styles.icon}
            />
            <View style={styles.body}>
                <Text
                    style={{
                        ...styles.title,
                        color: themeColor('text')
                    }}
                >
                    {hasWeakenedSettings
                        ? localeString(
                              'views.Settings.PostQuantum.tripwire.bannerWeakenedTitle'
                          )
                        : localeString(
                              'views.Settings.PostQuantum.tripwire.bannerProtectedTitle'
                          )}
                </Text>
                <Text
                    style={{
                        ...styles.subtitle,
                        color: themeColor('secondaryText')
                    }}
                >
                    {hasWeakenedSettings
                        ? localeString(
                              'views.Settings.PostQuantum.tripwire.bannerWeakenedSubtitle'
                          )
                        : localeString(
                              'views.Settings.PostQuantum.tripwire.bannerProtectedSubtitle'
                          )}
                </Text>
            </View>
            <Icon
                name="chevron-right"
                type="material"
                size={20}
                color={themeColor('secondaryText')}
            />
        </TouchableOpacity>
    );
}

const styles = StyleSheet.create({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        marginHorizontal: 14,
        marginVertical: 8
    },
    icon: {
        marginRight: 10
    },
    body: {
        flex: 1
    },
    title: {
        fontFamily: 'Roboto-Bold',
        fontSize: 13,
        marginBottom: 2
    },
    subtitle: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        lineHeight: 16
    }
});
