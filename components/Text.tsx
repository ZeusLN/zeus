import * as React from 'react';
import {
    StyleProp,
    StyleSheet,
    Text,
    TextStyle,
    TouchableOpacity,
    ViewStyle
} from 'react-native';
import { inject, observer } from 'mobx-react';

import { themeColor } from './../utils/ThemeUtils';
import { fontScaledSize } from './InfoButton';

import Info from '../assets/images/SVG/Info.svg';

import ModalStore from '../stores/ModalStore';

const TEXT_STYLE_KEYS = new Set<string>([
    'color',
    'fontFamily',
    'fontSize',
    'fontStyle',
    'fontVariant',
    'fontWeight',
    'includeFontPadding',
    'letterSpacing',
    'lineHeight',
    'textAlign',
    'textAlignVertical',
    'textDecorationColor',
    'textDecorationLine',
    'textDecorationStyle',
    'textShadowColor',
    'textShadowOffset',
    'textShadowRadius',
    'textTransform',
    'userSelect',
    'verticalAlign',
    'writingDirection'
]);

function splitTextAndContainerStyle(style?: StyleProp<TextStyle>): {
    containerStyle: ViewStyle;
    textStyle: TextStyle;
} {
    const flat = StyleSheet.flatten(style);
    const containerStyle: Record<string, any> = {};
    const textStyle: Record<string, any> = {};
    if (flat) {
        for (const [key, value] of Object.entries(flat)) {
            if (TEXT_STYLE_KEYS.has(key)) {
                textStyle[key] = value;
            } else {
                containerStyle[key] = value;
            }
        }
    }
    return {
        containerStyle: containerStyle as ViewStyle,
        textStyle: textStyle as TextStyle
    };
}

interface TextProps {
    ModalStore?: ModalStore;
    style?: StyleProp<TextStyle>;
    children?: string;
    numberOfLines?: number;
    ellipsizeMode?: 'head' | 'middle' | 'tail' | 'clip';
    adjustsFontSizeToFit?: boolean;
    minimumFontScale?: number;
    infoModalText?: string | Array<string>;
    infoModalLink?: string;
    infoModalAdditionalButtons?: Array<{
        title: string;
        callback?: () => void;
    }>;
}

@inject('ModalStore')
@observer
export default class ZeusText extends React.Component<TextProps, {}> {
    render() {
        const {
            children,
            style,
            numberOfLines,
            ellipsizeMode,
            adjustsFontSizeToFit,
            minimumFontScale,
            infoModalText,
            infoModalLink,
            infoModalAdditionalButtons,
            ModalStore
        } = this.props;
        const { toggleInfoModal } = ModalStore!;

        if (infoModalText) {
            const { containerStyle, textStyle } =
                splitTextAndContainerStyle(style);
            const labelColor =
                (textStyle.color as string) || themeColor('text');
            const baseIconSize =
                typeof textStyle.fontSize === 'number'
                    ? textStyle.fontSize
                    : 16;
            const iconSize = fontScaledSize(baseIconSize);

            return (
                <TouchableOpacity
                    style={[styles.infoContainer, containerStyle]}
                    onPress={() =>
                        toggleInfoModal({
                            text: infoModalText,
                            link: infoModalLink,
                            buttons: infoModalAdditionalButtons
                        })
                    }
                    hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    accessibilityRole="button"
                >
                    <Text
                        numberOfLines={numberOfLines}
                        ellipsizeMode={ellipsizeMode}
                        adjustsFontSizeToFit={adjustsFontSizeToFit}
                        minimumFontScale={minimumFontScale}
                        style={[
                            styles.baseText,
                            { color: labelColor },
                            textStyle,
                            styles.infoText
                        ]}
                    >
                        {children}
                    </Text>
                    <Info
                        width={iconSize}
                        height={iconSize}
                        color={labelColor}
                        style={styles.infoIcon}
                    />
                </TouchableOpacity>
            );
        }

        return (
            <Text
                numberOfLines={numberOfLines}
                ellipsizeMode={ellipsizeMode}
                adjustsFontSizeToFit={adjustsFontSizeToFit}
                minimumFontScale={minimumFontScale}
                style={[styles.baseText, { color: themeColor('text') }, style]}
            >
                {children}
            </Text>
        );
    }
}

const styles = StyleSheet.create({
    baseText: {
        fontFamily: 'Roboto-Regular'
    },
    infoContainer: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    infoText: {
        flexShrink: 1
    },
    infoIcon: {
        marginLeft: 6
    }
});
