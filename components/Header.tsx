import React, { useContext, useEffect } from 'react';
import {
    LayoutChangeEvent,
    StyleProp,
    ViewStyle,
    TouchableOpacity
} from 'react-native';
import { Header, TextProps } from '@rneui/themed';
import { initialWindowMetrics } from 'react-native-safe-area-context';
import type { IconObject } from '@rneui/base/dist/Icon/Icon';
import { NavigationRouteContext } from '@react-navigation/native';

import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';
import { clearHeaderBottom, setHeaderBottom } from '../utils/HeaderLayoutUtils';

const insets = initialWindowMetrics?.insets ?? {
    top: 0,
    left: 0,
    right: 0,
    bottom: 0
};

import ArrowLeft from '../assets/images/SVG/Arrow_left.svg';
import Close from '../assets/images/SVG/Close.svg';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

interface HeaderIcon extends IconObject {
    icon?: string;
    text?: string;
    color?: string;
    style?: StyleProp<ViewStyle>;
}

interface HeaderProps {
    leftComponent?:
        | React.ReactElement<{}>
        | TextProps
        | HeaderIcon
        | 'Back'
        | 'Close';
    centerComponent?: React.ReactElement<{}> | TextProps | HeaderIcon;
    rightComponent?: React.ReactElement<{}> | TextProps | HeaderIcon;
    containerStyle?: ViewStyle | any;
    placement?: 'left' | 'center' | 'right' | undefined;
    navigation?: NativeStackNavigationProp<any, any>;
    onBack?: () => void;
    navigateBackOnBackPress?: boolean;
}

function ZeusHeader(props: HeaderProps) {
    // report where this screen's header ends, for the error banner
    const routeKey = useContext(NavigationRouteContext)?.key;
    useEffect(
        () => () => {
            if (routeKey) clearHeaderBottom(routeKey);
        },
        [routeKey]
    );
    const onLayout = (event: LayoutChangeEvent) => {
        if (!routeKey) return;
        const { y, height } = event.nativeEvent.layout;
        const target: any = event.currentTarget;
        if (target?.measureInWindow) {
            target.measureInWindow(
                (_x: number, top: number, _w: number, h: number) =>
                    setHeaderBottom(routeKey, top + h)
            );
        } else {
            setHeaderBottom(routeKey, y + height);
        }
    };

    const BackButton = (
        onBack?: () => void,
        navigateBackOnBackPress?: boolean
    ) => (
        <TouchableOpacity
            onPress={() => {
                if (onBack) onBack();
                if (navigateBackOnBackPress) {
                    props.navigation!.goBack();
                }
            }}
            accessibilityLabel={localeString('general.goBack')}
        >
            <ArrowLeft
                fill={themeColor('text')}
                width="30"
                height="30"
                style={{ alignSelf: 'center' }}
            />
        </TouchableOpacity>
    );

    const CloseButton = (onBack?: () => void) => (
        <TouchableOpacity
            onPress={() => {
                if (onBack) onBack();
                props.navigation!.goBack();
            }}
            accessibilityLabel={localeString('general.close')}
            style={{ marginLeft: 4 }}
        >
            <Close
                fill={themeColor('text')}
                width="30"
                height="30"
                style={{ alignSelf: 'center', marginTop: 4 }}
            />
        </TouchableOpacity>
    );

    const {
        leftComponent,
        centerComponent,
        rightComponent,
        containerStyle,
        placement,
        onBack,
        navigateBackOnBackPress = true
    } = props;
    return (
        <Header
            leftComponent={
                leftComponent === 'Back'
                    ? BackButton(onBack, navigateBackOnBackPress)
                    : leftComponent === 'Close'
                    ? CloseButton(onBack)
                    : leftComponent
                    ? leftComponent
                    : undefined
            }
            centerComponent={centerComponent ? centerComponent : undefined}
            rightComponent={rightComponent ? rightComponent : undefined}
            backgroundColor="transparent"
            containerStyle={{
                borderBottomWidth: 0,
                marginTop: containerStyle?.marginTop ?? insets.top,
                height: 50
            }}
            placement={placement}
            onLayout={onLayout}
            // Disable @rneui safe area handling - we use marginTop for positioning
            // https://github.com/react-native-elements/react-native-elements/issues/3433
            edges={[]}
        />
    );
}

export default ZeusHeader;
