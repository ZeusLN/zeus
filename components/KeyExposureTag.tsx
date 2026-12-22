import * as React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { localeString } from '../utils/LocaleUtils';
import { isKeyExposed, KeyExposure } from '../utils/QuantumExposureUtils';
import { themeColor } from '../utils/ThemeUtils';

interface KeyExposureTagProps {
    exposure: KeyExposure;
}

// Shows nothing for a coin that can't be checked: the screens say so once
// instead of on every row
export default function KeyExposureTag({ exposure }: KeyExposureTagProps) {
    if (exposure === 'unknown') return null;

    const exposed = isKeyExposed(exposure);
    // not the red of an error: these coins are fine to spend
    const color = themeColor(exposed ? 'bitcoin' : 'secondaryText');

    return (
        <View style={[styles.tag, { borderColor: color }]}>
            <Text style={[styles.text, { color }]}>
                {exposed
                    ? localeString('views.UTXOs.keyExposure.exposed')
                    : localeString('views.UTXOs.keyExposure.none')}
            </Text>
        </View>
    );
}

const styles = StyleSheet.create({
    tag: {
        alignSelf: 'flex-start',
        borderWidth: 1,
        borderRadius: 4,
        marginTop: 6,
        paddingHorizontal: 6,
        paddingVertical: 2
    },
    text: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12
    }
});
