import React from 'react';
import { StyleSheet, StyleProp, Text, View, ViewStyle } from 'react-native';
import { Icon } from '@rneui/themed';
import ButtonGroup from '../../../../components/GlassButtonGroup';

import { Body } from '../../../../components/text/Body';

import { themeColor } from '../../../../utils/ThemeUtils';

/**
 * Small building blocks shared by the sections of the NWC connection form,
 * so each section only says what it shows.
 */

export function FormSection({
    title,
    description,
    accessory,
    children
}: {
    title: string;
    description?: string;
    // shown after the title, e.g. an info icon
    accessory?: React.ReactNode;
    children?: React.ReactNode;
}) {
    return (
        <View style={styles.section}>
            <View style={styles.titleRow}>
                <Body bold>{title}</Body>
                {accessory}
            </View>
            {!!description && (
                <View style={styles.description}>
                    <Body small color="secondaryText">
                        {description}
                    </Body>
                </View>
            )}
            <View style={styles.content}>{children}</View>
        </View>
    );
}

export function SegmentedControl({
    options,
    selectedIndex,
    onPress
}: {
    options: string[];
    // -1 for none selected
    selectedIndex: number;
    onPress: (index: number) => void;
}) {
    const buttons: any = options.map((option, index) => ({
        // translated labels can be long: shrink to fit one line
        element: () => (
            <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
                style={[
                    styles.segmentText,
                    {
                        color:
                            selectedIndex === index
                                ? themeColor('background')
                                : themeColor('text')
                    }
                ]}
            >
                {option}
            </Text>
        )
    }));
    return (
        <ButtonGroup
            onPress={onPress}
            selectedIndex={selectedIndex}
            buttons={buttons}
            selectedButtonStyle={{
                backgroundColor: themeColor('highlight'),
                borderRadius: 8
            }}
            containerStyle={[
                styles.segmentContainer,
                {
                    backgroundColor: themeColor('secondary'),
                    borderColor: themeColor('secondary')
                }
            ]}
            innerBorderStyle={{ color: themeColor('secondary') }}
        />
    );
}

/** Something worth knowing, not a warning: an info icon by the text. */
export function InfoNote({
    children,
    style
}: {
    children: React.ReactNode;
    style?: StyleProp<ViewStyle>;
}) {
    return (
        <View
            style={[
                styles.infoNote,
                { backgroundColor: themeColor('secondary') },
                style
            ]}
        >
            <Icon
                name="info-outline"
                size={18}
                color={themeColor('secondaryText')}
            />
            <View style={styles.infoNoteText}>{children}</View>
        </View>
    );
}

export function Notice({ text }: { text: string }) {
    return (
        <View
            style={[
                styles.notice,
                { backgroundColor: themeColor('secondary') }
            ]}
            accessibilityRole="alert"
        >
            <Body small color="warning">
                {text}
            </Body>
        </View>
    );
}

const styles = StyleSheet.create({
    infoNote: {
        flexDirection: 'row',
        gap: 8,
        marginTop: 12,
        marginHorizontal: 10,
        padding: 12,
        borderRadius: 8
    },
    infoNoteText: {
        flex: 1,
        gap: 4
    },
    section: {
        marginTop: 10,
        marginBottom: 10
    },
    titleRow: {
        marginHorizontal: 15,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5
    },
    description: {
        marginHorizontal: 15,
        marginTop: 5
    },
    content: {
        marginTop: 5
    },
    segmentText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13,
        paddingHorizontal: 2
    },
    segmentContainer: {
        borderRadius: 8,
        marginHorizontal: 10,
        marginTop: 10,
        height: 40
    },
    notice: {
        marginHorizontal: 10,
        marginTop: 10,
        padding: 10,
        borderRadius: 8
    }
});
