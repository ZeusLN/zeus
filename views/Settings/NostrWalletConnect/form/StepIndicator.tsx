import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import { Body } from '../../../../components/text/Body';

import { themeColor } from '../../../../utils/ThemeUtils';
import { localeString } from '../../../../utils/LocaleUtils';
import { FormStep } from '../../../../utils/NWCConnectionFormUtils';

import { useReduceMotion } from './AnimatedEntry';

const STEP_TITLE_KEYS: Record<FormStep, string> = {
    connection: 'views.Settings.NostrWalletConnect.step.connection',
    budget: 'views.Settings.NostrWalletConnect.budget',
    review: 'views.Settings.NostrWalletConnect.step.review'
};

export const stepTitle = (step: FormStep): string =>
    localeString(STEP_TITLE_KEYS[step]);

function StepBar({ filled }: { filled: boolean }) {
    const fill = useRef(new Animated.Value(filled ? 1 : 0)).current;
    const reduceMotion = useReduceMotion();
    useEffect(() => {
        if (reduceMotion) {
            fill.setValue(filled ? 1 : 0);
            return;
        }
        Animated.timing(fill, {
            toValue: filled ? 1 : 0,
            duration: 220,
            easing: Easing.out(Easing.cubic),
            // width can't be animated on the native thread
            useNativeDriver: false
        }).start();
    }, [filled, fill, reduceMotion]);

    return (
        <View
            style={[styles.bar, { backgroundColor: themeColor('secondary') }]}
        >
            <Animated.View
                style={[
                    styles.fill,
                    {
                        backgroundColor: themeColor('highlight'),
                        width: fill.interpolate({
                            inputRange: [0, 1],
                            outputRange: ['0%', '100%']
                        })
                    }
                ]}
            />
        </View>
    );
}

/** "Step 2 of 3 · Budget", over one bar per step. */
export default function StepIndicator({
    steps,
    current
}: {
    steps: FormStep[];
    current: number;
}) {
    return (
        <View
            style={styles.container}
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 1, max: steps.length, now: current + 1 }}
        >
            <View style={styles.bars}>
                {steps.map((step, index) => (
                    <StepBar key={step} filled={index <= current} />
                ))}
            </View>
            <Body small color="secondaryText">
                {`${localeString('views.Settings.NostrWalletConnect.stepOf', {
                    current: current + 1,
                    total: steps.length
                })} · ${stepTitle(steps[current])}`}
            </Body>
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        marginHorizontal: 15,
        marginTop: 5,
        marginBottom: 10,
        gap: 8
    },
    bars: {
        flexDirection: 'row',
        gap: 6
    },
    bar: {
        flex: 1,
        height: 4,
        borderRadius: 2,
        overflow: 'hidden'
    },
    fill: {
        height: '100%',
        borderRadius: 2
    }
});
