import * as React from 'react';
import {
    KeyboardTypeOptions,
    StyleProp,
    StyleSheet,
    Text,
    TextInput as TextInputRN,
    TextStyle,
    TouchableOpacity,
    View,
    ViewStyle
} from 'react-native';
import { placeholderColor, themeColor } from './../utils/ThemeUtils';

interface TextInputProps {
    placeholder?: string;
    value?: string;
    onChangeText?: any;
    numberOfLines?: number;
    style?: ViewStyle;
    textInputStyle?: StyleProp<TextStyle>;
    textColor?: string;
    placeholderTextColor?: string;
    locked?: boolean;
    keyboardType?: KeyboardTypeOptions;
    autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
    autoCorrect?: boolean;
    multiline?: boolean;
    autoFocus?: boolean;
    secureTextEntry?: boolean;
    maxLength?: number;
    prefix?: string | number;
    prefixStyle?: any;
    suffix?: string;
    toggleUnits?: any;
    onPressIn?: any;
    ref?: React.Ref<TextInputRN>;
    error?: boolean;
    onFocus?: any;
    onBlur?: any;
    onSubmitEditing?: () => void;
    trailing?: React.ReactNode;
}

const TextInput = React.forwardRef<TextInputRN, TextInputProps>(
    (props, ref) => {
        const {
            placeholder,
            value,
            onChangeText,
            numberOfLines,
            style,
            textInputStyle,
            textColor,
            placeholderTextColor,
            locked,
            keyboardType,
            autoCapitalize,
            autoCorrect,
            multiline,
            autoFocus,
            secureTextEntry,
            maxLength,
            prefix,
            prefixStyle,
            suffix,
            toggleUnits,
            onPressIn,
            error,
            onFocus,
            onBlur,
            trailing
        } = props;
        const defaultStyle = numberOfLines
            ? {
                  paddingTop: 10
              }
            : multiline
            ? {}
            : {
                  height: 60
              };

        const prefixElement = prefix ? (
            <Text
                style={
                    toggleUnits
                        ? {
                              ...styles.unit,
                              paddingLeft: 5,
                              paddingRight: 5,
                              marginRight: 5,
                              color: themeColor('text'),
                              backgroundColor: themeColor('background'),
                              ...prefixStyle
                          }
                        : {
                              ...styles.unit,
                              marginRight: 5,
                              color: themeColor('text'),
                              ...prefixStyle
                          }
                }
            >
                {prefix}
            </Text>
        ) : null;

        const suffixElement = suffix ? (
            <Text
                style={
                    toggleUnits
                        ? {
                              ...styles.unit,
                              flexShrink: 0,
                              marginLeft: 8,
                              paddingLeft: 5,
                              paddingRight: 5,
                              color: themeColor('text'),
                              backgroundColor: themeColor('background')
                          }
                        : {
                              ...styles.unit,
                              flexShrink: 0,
                              marginLeft: 8,
                              color: themeColor('text')
                          }
                }
            >
                {suffix}
            </Text>
        ) : null;

        return (
            <View
                style={{
                    backgroundColor: themeColor('secondary'),
                    opacity: locked ? 0.8 : 1,
                    ...defaultStyle,
                    ...styles.wrapper,
                    ...style,
                    borderWidth: error ? 1.0 : 0,
                    borderColor: error ? themeColor('error') : undefined
                }}
            >
                {prefixElement ? (
                    toggleUnits ? (
                        <TouchableOpacity
                            onPress={() => toggleUnits && toggleUnits()}
                        >
                            {prefixElement}
                        </TouchableOpacity>
                    ) : (
                        prefixElement
                    )
                ) : null}
                <TextInputRN
                    placeholder={placeholder}
                    value={value}
                    onChangeText={onChangeText}
                    numberOfLines={
                        numberOfLines != null
                            ? numberOfLines
                            : multiline
                            ? undefined
                            : 1
                    }
                    style={{
                        ...StyleSheet.flatten(textInputStyle),
                        ...styles.input,
                        flex: 1,
                        minWidth: 0,
                        color:
                            textColor ||
                            (locked
                                ? themeColor('secondaryText')
                                : themeColor('text'))
                    }}
                    placeholderTextColor={
                        placeholderTextColor || placeholderColor()
                    }
                    editable={!locked}
                    keyboardType={keyboardType}
                    autoCapitalize={autoCapitalize}
                    autoCorrect={autoCorrect}
                    multiline={multiline}
                    autoFocus={autoFocus}
                    secureTextEntry={secureTextEntry}
                    maxLength={maxLength}
                    onPressIn={onPressIn}
                    onSubmitEditing={props.onSubmitEditing}
                    ref={ref}
                    onFocus={onFocus}
                    onBlur={onBlur}
                />
                {suffixElement ? (
                    toggleUnits ? (
                        <TouchableOpacity
                            onPress={() => toggleUnits && toggleUnits()}
                        >
                            {suffixElement}
                        </TouchableOpacity>
                    ) : (
                        suffixElement
                    )
                ) : null}
                {trailing ? (
                    <View style={styles.trailing}>{trailing}</View>
                ) : null}
            </View>
        );
    }
) as React.ForwardRefExoticComponent<
    TextInputProps & React.RefAttributes<TextInputRN>
>;

const styles = StyleSheet.create({
    wrapper: {
        flexDirection: 'row',
        alignItems: 'center',
        top: 10,
        borderRadius: 6,
        marginBottom: 20,
        paddingLeft: 10,
        paddingRight: 10,
        overflow: 'hidden'
    },
    unit: {
        fontSize: 20,
        borderRadius: 6
    },
    input: {
        fontSize: 20,
        fontFamily: 'Roboto-Regular'
    },
    trailing: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        marginLeft: 8
    }
});

export default TextInput;
