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

// time for the fill to cross one bar; a jump of several steps takes longer,
// so the line moves at the same speed however far it goes
const MS_PER_STEP = 140;

/**
 * One bar, filled by its part of the shared progress: bar i fills as the
 * progress goes from i to i + 1.
 */
function StepBar({
    index,
    progress
}: {
    index: number;
    progress: Animated.Value;
}) {
    return (
        <View
            style={[styles.bar, { backgroundColor: themeColor('secondary') }]}
        >
            <Animated.View
                style={[
                    styles.fill,
                    {
                        backgroundColor: themeColor('highlight'),
                        width: progress.interpolate({
                            inputRange: [index, index + 1],
                            outputRange: ['0%', '100%'],
                            extrapolate: 'clamp'
                        })
                    }
                ]}
            />
        </View>
    );
}

/**
 * "Step 2 of 3 · Budget", over one bar per step. The bars fill as one line,
 * so going back from Review to Connection empties the last bar, then the
 * one before it.
 */
export default function StepIndicator({
    steps,
    current
}: {
    steps: FormStep[];
    current: number;
}) {
    // how many bars are filled: up to and including the current step
    const filledBars = current + 1;
    const progress = useRef(new Animated.Value(filledBars)).current;
    const shownBars = useRef(filledBars);
    const reduceMotion = useReduceMotion();

    useEffect(() => {
        const distance = Math.abs(filledBars - shownBars.current);
        shownBars.current = filledBars;
        if (reduceMotion || distance === 0) {
            progress.setValue(filledBars);
            return;
        }
        const animation = Animated.timing(progress, {
            toValue: filledBars,
            duration: MS_PER_STEP * distance,
            // even speed, so the line doesn't pause between bars
            easing: distance > 1 ? Easing.linear : Easing.out(Easing.cubic),
            // width can't be animated on the native thread
            useNativeDriver: false
        });
        animation.start();
        return () => animation.stop();
    }, [filledBars, progress, reduceMotion]);

    return (
        <View
            style={styles.container}
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 1, max: steps.length, now: current + 1 }}
        >
            <View style={styles.bars}>
                {steps.map((step, index) => (
                    <StepBar key={step} index={index} progress={progress} />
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
