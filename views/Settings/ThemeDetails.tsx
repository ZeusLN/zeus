import * as React from 'react';
import {
    FlatList,
    GestureResponderEvent,
    LayoutChangeEvent,
    NativeScrollEvent,
    NativeSyntheticEvent,
    StyleSheet,
    Text,
    View
} from 'react-native';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';

import Button from '../../components/Button';
import Header from '../../components/Header';
import Screen from '../../components/Screen';
import { ErrorMessage } from '../../components/SuccessErrorMessage';
import { switchThemeWithTransition } from '../../components/ThemeTransition';
import ThemePreview, {
    PREVIEW_ASPECT_RATIO,
    THEME_PREVIEW_VIEWS,
    ThemePreviewView
} from '../../components/ThemePreview';

import SettingsStore from '../../stores/SettingsStore';

import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';
import { applySystemNavigationBarTheme } from '../../utils/SystemNavigationBarUtils';

import { themeLabel } from './ThemePicker';

// Space under the preview for its caption
const CAPTION_HEIGHT = 40;

const VIEW_LABELS: { [view in ThemePreviewView]: string } = {
    balance: 'views.Settings.Display.DefaultView.balance',
    keypad: 'views.Settings.Display.DefaultView.keypad',
    channels: 'views.Wallet.Wallet.channels',
    receive: 'views.Receive.title'
};

interface ThemeDetailsProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: RouteProp<{ ThemeDetails: { theme: string } }, 'ThemeDetails'>;
    SettingsStore: SettingsStore;
}

interface ThemeDetailsState {
    width: number;
    height: number;
    page: number;
    applying: boolean;
    saveError: boolean;
}

@inject('SettingsStore')
@observer
export default class ThemeDetails extends React.Component<
    ThemeDetailsProps,
    ThemeDetailsState
> {
    state = {
        width: 0,
        height: 0,
        page: 0,
        applying: false,
        saveError: false
    };

    private applying = false;
    private unmounted = false;

    componentWillUnmount() {
        this.unmounted = true;
    }

    onLayout = (event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        this.setState({ width, height });
    };

    onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        const { width } = this.state;
        if (width <= 0) return;
        const page = Math.min(
            Math.max(Math.round(event.nativeEvent.contentOffset.x / width), 0),
            THEME_PREVIEW_VIEWS.length - 1
        );
        if (page !== this.state.page) {
            this.setState({ page });
        }
    };

    applyTheme = async (event?: GestureResponderEvent) => {
        if (this.applying) return;
        this.applying = true;
        this.setState({ applying: true, saveError: false });

        const { navigation, route, SettingsStore } = this.props;
        const { theme } = route.params;

        // The new theme opens out from where the button was tapped
        const origin = event?.nativeEvent
            ? { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY }
            : undefined;

        try {
            await switchThemeWithTransition(async () => {
                const settings = await SettingsStore.updateSettingsGroup(
                    'display',
                    { theme }
                );
                if (settings?.display?.theme !== theme) {
                    throw new Error('Theme setting was not saved');
                }
                applySystemNavigationBarTheme();
            }, origin);
            if (!this.unmounted) {
                navigation.goBack();
            }
        } catch (error) {
            console.error('Failed to save theme', error);
            if (!this.unmounted) {
                this.setState({ saveError: true });
            }
        } finally {
            this.applying = false;
            if (!this.unmounted) {
                this.setState({ applying: false });
            }
        }
    };

    render() {
        const { navigation, route, SettingsStore } = this.props;
        const { theme } = route.params;
        const { width, height, page, applying, saveError } = this.state;
        const selected = SettingsStore.settings.display?.theme === theme;

        // Largest preview that fits the page with room for its caption
        const previewWidth = Math.min(
            width * 0.8,
            (height - CAPTION_HEIGHT) / PREVIEW_ASPECT_RATIO
        );

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: themeLabel(theme),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                {saveError && (
                    <View style={styles.error}>
                        <ErrorMessage
                            message={localeString(
                                'views.Settings.Theme.saveFailed'
                            )}
                        />
                    </View>
                )}
                <View style={styles.pager} onLayout={this.onLayout}>
                    {previewWidth > 0 && (
                        <FlatList
                            data={THEME_PREVIEW_VIEWS}
                            keyExtractor={(view) => view}
                            horizontal
                            pagingEnabled
                            showsHorizontalScrollIndicator={false}
                            onScroll={this.onScroll}
                            scrollEventThrottle={16}
                            getItemLayout={(_, index) => ({
                                length: width,
                                offset: width * index,
                                index
                            })}
                            renderItem={({ item: view }) => (
                                <View style={[styles.page, { width }]}>
                                    <ThemePreview
                                        theme={theme}
                                        view={view}
                                        width={previewWidth}
                                    />
                                    <Text
                                        style={[
                                            styles.caption,
                                            {
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }
                                        ]}
                                    >
                                        {localeString(VIEW_LABELS[view])}
                                    </Text>
                                </View>
                            )}
                        />
                    )}
                </View>
                <View style={styles.dots}>
                    {THEME_PREVIEW_VIEWS.map((view, index) => (
                        <View
                            key={view}
                            style={[
                                styles.dot,
                                {
                                    backgroundColor:
                                        index === page
                                            ? themeColor('highlight')
                                            : themeColor('secondaryText')
                                }
                            ]}
                        />
                    ))}
                </View>
                <View style={styles.button}>
                    <Button
                        title={
                            selected
                                ? localeString('views.Settings.Theme.current')
                                : localeString('views.Settings.Theme.apply')
                        }
                        onPress={this.applyTheme}
                        disabled={
                            selected ||
                            applying ||
                            SettingsStore.settingsUpdateInProgress
                        }
                    />
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    error: {
        paddingHorizontal: 15
    },
    pager: {
        flex: 1
    },
    page: {
        alignItems: 'center',
        justifyContent: 'center'
    },
    caption: {
        height: CAPTION_HEIGHT - 10,
        marginTop: 10,
        fontSize: 16,
        fontFamily: 'Roboto-Regular'
    },
    dots: {
        flexDirection: 'row',
        justifyContent: 'center',
        gap: 8,
        marginVertical: 15
    },
    dot: {
        width: 8,
        height: 8,
        borderRadius: 4
    },
    button: {
        paddingBottom: 20
    }
});
