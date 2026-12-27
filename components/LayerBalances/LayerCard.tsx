import React, { useCallback, useEffect, useState } from 'react';
import {
    LayoutChangeEvent,
    Platform,
    StyleSheet,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import Animated, {
    Easing,
    Extrapolation,
    interpolate,
    useAnimatedReaction,
    useAnimatedStyle,
    useDerivedValue,
    useSharedValue,
    withTiming
} from 'react-native-reanimated';

import LinearGradient from '../LinearGradient';
import { LayerCardPalette } from './layerCardTheme';

import Add from '../../assets/images/SVG/Add.svg';
import CaretDown from '../../assets/images/SVG/Caret Down.svg';

const EXPAND_DURATION_MS = 260;
const COLLAPSE_DURATION_MS = 220;
const CHEVRON_DURATION_MS = 200;
const CARD_EASING = Easing.bezier(0.25, 0.1, 0.25, 1);

export interface QuickActionItem {
    key: string;
    label: string;
    icon: React.ReactNode;
    onPress: () => void;
}

export interface LayerCardFooterProps {
    label: string;
    onPress: () => void;
    palette: LayerCardPalette;
}

export interface LayerCardSectionProps {
    title: string;
    meta?: string;
    expanded: boolean;
    onToggle: () => void;
    palette: LayerCardPalette;
    showTopDivider?: boolean;
    children: React.ReactNode;
}

export interface LayerCardItemRowProps {
    title: string;
    meta?: string;
    leadingDotColor?: string;
    rightContent?: React.ReactNode;
    trailingAvatar?: React.ReactNode;
    onPress?: () => void;
    palette: LayerCardPalette;
}

export interface LayerCardProps {
    palette: LayerCardPalette;
    expanded: boolean;
    expandable?: boolean;
    compact?: boolean;
    disabled?: boolean;
    dimmed?: boolean;
    onHeaderPress?: () => void;
    headerLeft: React.ReactNode;
    headerRight?: React.ReactNode;
    accessibilityLabel?: string;
    children?: React.ReactNode;
}

function AnimatedChevron({
    expanded,
    color,
    size = 13
}: {
    expanded: boolean;
    color: string;
    size?: number;
}) {
    const isExpanded = useSharedValue(expanded);

    useEffect(() => {
        isExpanded.value = expanded;
    }, [expanded, isExpanded]);

    const rotation = useDerivedValue(() =>
        withTiming(isExpanded.value ? 180 : 0, {
            duration: CHEVRON_DURATION_MS,
            easing: CARD_EASING
        })
    );

    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{ rotate: `${rotation.value}deg` }]
    }));

    return (
        <Animated.View style={animatedStyle}>
            <CaretDown fill={color} width={size} height={size} />
        </Animated.View>
    );
}

function AnimatedCollapsible({
    expanded,
    children
}: {
    expanded: boolean;
    children: React.ReactNode;
}) {
    const [shouldRender, setShouldRender] = useState(expanded);
    const isOpen = useSharedValue(expanded);
    const snapOnFirstLayout = useSharedValue(expanded);
    const measuredHeight = useSharedValue(0);
    const animatedHeight = useSharedValue(0);

    useEffect(() => {
        if (expanded) {
            setShouldRender(true);
            isOpen.value = true;
            return;
        }
        snapOnFirstLayout.value = false;
        isOpen.value = false;
        const timer = setTimeout(() => {
            setShouldRender(false);
        }, COLLAPSE_DURATION_MS + 30);
        return () => clearTimeout(timer);
    }, [expanded, isOpen, snapOnFirstLayout]);

    useAnimatedReaction(
        () => ({ open: isOpen.value, h: measuredHeight.value }),
        (current, previous) => {
            if (current.h === 0) return;

            if (!previous || previous.h === 0) {
                if (current.open && snapOnFirstLayout.value) {
                    animatedHeight.value = current.h;
                    snapOnFirstLayout.value = false;
                } else {
                    animatedHeight.value = current.open
                        ? withTiming(current.h, {
                              duration: EXPAND_DURATION_MS,
                              easing: CARD_EASING
                          })
                        : 0;
                }
                return;
            }

            if (current.open !== previous.open) {
                animatedHeight.value = withTiming(
                    current.open ? current.h : 0,
                    {
                        duration: current.open
                            ? EXPAND_DURATION_MS
                            : COLLAPSE_DURATION_MS,
                        easing: CARD_EASING
                    }
                );
            } else if (current.h !== previous.h && current.open) {
                animatedHeight.value = withTiming(current.h, {
                    duration: CHEVRON_DURATION_MS,
                    easing: CARD_EASING
                });
            }
        }
    );

    const containerStyle = useAnimatedStyle(() => {
        const h = Math.max(measuredHeight.value, 1);
        const ah = animatedHeight.value;
        return {
            height: ah,
            opacity:
                measuredHeight.value === 0
                    ? 0
                    : interpolate(
                          ah,
                          [0, h * 0.35, h],
                          [0, 0.85, 1],
                          Extrapolation.CLAMP
                      )
        };
    });

    const handleLayout = useCallback(
        (event: LayoutChangeEvent) => {
            const h = event.nativeEvent.layout.height;
            if (h > 0) {
                measuredHeight.value = h;
            }
        },
        [measuredHeight]
    );

    if (!shouldRender) return null;

    return (
        <Animated.View style={[styles.collapsibleOuter, containerStyle]}>
            <View onLayout={handleLayout} style={styles.collapsibleInner}>
                {children}
            </View>
        </Animated.View>
    );
}

export const LayerCardQuickActions: React.FC<{
    actions: QuickActionItem[];
    palette: LayerCardPalette;
}> = ({ actions, palette }) => {
    if (actions.length === 0) return null;

    return (
        <View
            style={[
                styles.quickActionsRow,
                { backgroundColor: palette.cardSurface }
            ]}
        >
            {actions.map((action) => (
                <TouchableOpacity
                    key={action.key}
                    style={[
                        styles.quickActionPill,
                        {
                            backgroundColor: palette.quickActionBg,
                            borderColor: palette.quickActionBorder
                        }
                    ]}
                    onPress={action.onPress}
                    activeOpacity={0.75}
                    accessibilityRole="button"
                    accessibilityLabel={action.label}
                >
                    <View style={styles.quickActionIconWrap}>
                        {action.icon}
                    </View>
                    <Text
                        style={[
                            styles.quickActionLabel,
                            { color: palette.quickActionText }
                        ]}
                        numberOfLines={1}
                    >
                        {action.label}
                    </Text>
                </TouchableOpacity>
            ))}
        </View>
    );
};

export const LayerCardSection: React.FC<LayerCardSectionProps> = ({
    title,
    meta,
    expanded,
    onToggle,
    palette,
    showTopDivider = true,
    children
}) => {
    return (
        <View
            style={[
                styles.sectionContainer,
                {
                    backgroundColor: expanded
                        ? palette.sectionExpandedBg
                        : palette.cardSurface,
                    borderTopWidth: showTopDivider
                        ? StyleSheet.hairlineWidth
                        : 0,
                    borderTopColor: palette.divider
                }
            ]}
        >
            <TouchableOpacity
                style={styles.sectionHeader}
                onPress={onToggle}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                accessibilityLabel={meta ? `${title} ${meta}` : title}
            >
                <View style={styles.sectionTitleRow}>
                    <Text
                        style={[
                            styles.sectionTitle,
                            { color: palette.sectionHeaderText }
                        ]}
                        numberOfLines={1}
                    >
                        {title}
                    </Text>
                    {!!meta && (
                        <Text
                            style={[
                                styles.sectionMeta,
                                { color: palette.sectionMetaText }
                            ]}
                            numberOfLines={1}
                        >
                            {` · ${meta}`}
                        </Text>
                    )}
                </View>
                <AnimatedChevron
                    expanded={expanded}
                    color={palette.sectionHeaderText}
                    size={12}
                />
            </TouchableOpacity>

            <AnimatedCollapsible expanded={expanded}>
                <View style={styles.sectionBody}>{children}</View>
            </AnimatedCollapsible>
        </View>
    );
};

export const LayerCardItemRow: React.FC<LayerCardItemRowProps> = ({
    title,
    meta,
    leadingDotColor,
    rightContent,
    trailingAvatar,
    onPress,
    palette
}) => {
    const content = (
        <View style={styles.itemRow}>
            <View style={styles.itemRowLeft}>
                {leadingDotColor && (
                    <View
                        style={[
                            styles.statusDot,
                            { backgroundColor: leadingDotColor }
                        ]}
                    />
                )}
                <View style={styles.itemTitleWrap}>
                    <Text
                        style={[
                            styles.itemTitle,
                            { color: palette.rowTitleText }
                        ]}
                        numberOfLines={1}
                    >
                        {title}
                    </Text>
                    {!!meta && (
                        <Text
                            style={[
                                styles.itemMeta,
                                { color: palette.rowMetaText }
                            ]}
                            numberOfLines={1}
                        >
                            {` · ${meta}`}
                        </Text>
                    )}
                </View>
            </View>

            <View style={styles.itemRowRight}>
                {rightContent}
                {trailingAvatar && (
                    <View style={styles.trailingAvatarWrap}>
                        {trailingAvatar}
                    </View>
                )}
            </View>
        </View>
    );

    if (!onPress) return content;

    return (
        <TouchableOpacity
            onPress={onPress}
            activeOpacity={0.65}
            accessibilityRole="button"
            accessibilityLabel={title}
        >
            {content}
        </TouchableOpacity>
    );
};

export const LayerCardFooter: React.FC<LayerCardFooterProps> = ({
    label,
    onPress,
    palette
}) => (
    <TouchableOpacity
        style={[
            styles.footerBar,
            {
                backgroundColor: palette.footerBg,
                borderTopColor: palette.divider
            }
        ]}
        onPress={onPress}
        activeOpacity={0.75}
        accessibilityRole="button"
        accessibilityLabel={label}
    >
        <Text style={[styles.footerText, { color: palette.footerText }]}>
            {label}
        </Text>
        <Add fill={palette.footerText} width={16} height={16} />
    </TouchableOpacity>
);

export const LayerCard: React.FC<LayerCardProps> = ({
    palette,
    expanded,
    expandable = true,
    compact = false,
    disabled = false,
    dimmed = false,
    onHeaderPress,
    headerLeft,
    headerRight,
    accessibilityLabel,
    children
}) => {
    const shadowStyle =
        Platform.OS === 'ios'
            ? {
                  shadowColor: '#000',
                  shadowOffset: { width: 0, height: expanded ? 6 : 2 },
                  shadowOpacity: palette.isLight
                      ? expanded
                          ? 0.14
                          : 0.1
                      : expanded
                      ? 0.35
                      : 0.2,
                  shadowRadius: expanded ? 14 : 6
              }
            : {
                  elevation: expanded ? 5 : 2
              };

    const headerBody = (
        <LinearGradient
            colors={palette.headerColors}
            style={[styles.headerGradient, compact && styles.headerCompact]}
        >
            <View style={styles.headerLeft}>{headerLeft}</View>
            <View style={styles.headerRight}>
                {headerRight}
                {expandable && (
                    <View style={styles.headerChevron}>
                        <AnimatedChevron
                            expanded={expanded}
                            color={palette.headerText}
                            size={12}
                        />
                    </View>
                )}
            </View>
        </LinearGradient>
    );

    return (
        <View
            style={[
                styles.cardShadowWrap,
                shadowStyle,
                dimmed && styles.dimmed
            ]}
        >
            <View
                style={[
                    styles.cardClip,
                    {
                        backgroundColor: palette.cardSurface,
                        borderColor: palette.cardBorder
                    }
                ]}
            >
                {onHeaderPress ? (
                    <TouchableOpacity
                        onPress={onHeaderPress}
                        disabled={disabled}
                        activeOpacity={0.88}
                        accessibilityRole="button"
                        accessibilityLabel={accessibilityLabel}
                        accessibilityState={
                            expandable ? { expanded, disabled } : { disabled }
                        }
                    >
                        {headerBody}
                    </TouchableOpacity>
                ) : (
                    headerBody
                )}

                {expandable && children && (
                    <AnimatedCollapsible expanded={expanded}>
                        {children}
                    </AnimatedCollapsible>
                )}
            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    cardShadowWrap: {
        marginHorizontal: 16,
        borderRadius: 16
    },
    dimmed: {
        opacity: 0.35
    },
    cardClip: {
        borderRadius: 16,
        borderWidth: 1,
        overflow: 'hidden'
    },
    headerGradient: {
        minHeight: 64,
        paddingLeft: 10,
        paddingRight: 14,
        paddingVertical: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between'
    },
    headerCompact: {
        minHeight: 46,
        paddingVertical: 10
    },
    headerLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        flex: 1,
        marginRight: 12
    },
    headerRight: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end'
    },
    headerChevron: {
        marginLeft: 8,
        opacity: 0.8
    },
    collapsibleOuter: {
        width: '100%',
        overflow: 'hidden'
    },
    collapsibleInner: {
        width: '100%',
        position: 'absolute'
    },
    quickActionsRow: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 8
    },
    quickActionPill: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 9,
        paddingHorizontal: 6,
        borderRadius: 11,
        borderWidth: 1
    },
    quickActionIconWrap: {
        marginBottom: 4
    },
    quickActionLabel: {
        fontSize: 11,
        fontFamily: 'Roboto-Medium'
    },
    sectionContainer: {
        width: '100%'
    },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 12
    },
    sectionTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flex: 1,
        marginRight: 8
    },
    sectionTitle: {
        fontSize: 13,
        fontFamily: 'Roboto-Medium'
    },
    sectionMeta: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular'
    },
    sectionBody: {
        paddingHorizontal: 16,
        paddingBottom: 12
    },
    itemRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingVertical: 7
    },
    itemRowLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        flex: 1,
        marginRight: 12
    },
    statusDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
        marginRight: 10
    },
    itemTitleWrap: {
        flexDirection: 'row',
        alignItems: 'center',
        flex: 1
    },
    itemTitle: {
        fontSize: 14,
        fontFamily: 'Roboto-Medium',
        flexShrink: 1
    },
    itemMeta: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular'
    },
    itemRowRight: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    trailingAvatarWrap: {
        marginLeft: 10
    },
    footerBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 13,
        borderTopWidth: StyleSheet.hairlineWidth
    },
    footerText: {
        fontSize: 13,
        fontFamily: 'Roboto-Medium'
    }
});

export default LayerCard;
