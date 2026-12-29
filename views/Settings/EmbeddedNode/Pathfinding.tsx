import * as React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../../../components/Button';
import Header from '../../../components/Header';
import Screen from '../../../components/Screen';
import Switch from '../../../components/Switch';

import SettingsStore from '../../../stores/SettingsStore';

import { localeString } from '../../../utils/LocaleUtils';
import { restartNeeded } from '../../../utils/RestartUtils';
import { themeColor } from '../../../utils/ThemeUtils';

import { resetMissionControl } from '../../../lndmobile';

interface PathfindingProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface PathfindingState {
    bimodalPathfinding: boolean | undefined;
    resetMissionControlLoading: boolean;
    resetMissionControlSuccess: boolean;
    resetMissionControlError: string | null;
}

@inject('SettingsStore')
@observer
export default class Pathfinding extends React.Component<
    PathfindingProps,
    PathfindingState
> {
    private resetMissionControlTimer?: ReturnType<typeof setTimeout>;

    state = {
        bimodalPathfinding:
            this.props.SettingsStore.settings.bimodalPathfinding ?? false,
        resetMissionControlLoading: false,
        resetMissionControlSuccess: false,
        resetMissionControlError: null
    };

    componentWillUnmount() {
        clearTimeout(this.resetMissionControlTimer);
    }

    render() {
        const { navigation, SettingsStore } = this.props;
        const {
            bimodalPathfinding,
            resetMissionControlLoading,
            resetMissionControlSuccess,
            resetMissionControlError
        } = this.state;
        const { updateSettings }: any = SettingsStore;

        return (
            <Screen>
                <View style={{ flex: 1 }}>
                    <Header
                        leftComponent="Back"
                        centerComponent={{
                            text: localeString(
                                'views.Settings.EmbeddedNode.Pathfinding.title'
                            ),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }
                        }}
                        navigation={navigation}
                    />
                    <ScrollView>
                        <>
                            <ListItem
                                containerStyle={{
                                    borderBottomWidth: 0,
                                    backgroundColor: 'transparent'
                                }}
                            >
                                <ListItem.Title
                                    style={{
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.EmbeddedNode.bimodalPathfinding'
                                    )}
                                </ListItem.Title>
                                <View
                                    style={{
                                        flex: 1,
                                        flexDirection: 'row',
                                        justifyContent: 'flex-end'
                                    }}
                                >
                                    <Switch
                                        value={bimodalPathfinding}
                                        onValueChange={async () => {
                                            this.setState({
                                                bimodalPathfinding:
                                                    !bimodalPathfinding
                                            });
                                            await updateSettings({
                                                bimodalPathfinding:
                                                    !bimodalPathfinding
                                            });
                                            restartNeeded();
                                        }}
                                    />
                                </View>
                            </ListItem>
                            <View
                                style={{
                                    margin: 10
                                }}
                            >
                                <Text
                                    style={{
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.EmbeddedNode.bimodalPathfinding.subtitle'
                                    )}
                                </Text>
                            </View>
                        </>
                        <>
                            <View style={{ margin: 10 }}>
                                <Button
                                    title={
                                        resetMissionControlLoading
                                            ? localeString('general.loading')
                                            : resetMissionControlSuccess
                                            ? localeString('general.success')
                                            : localeString(
                                                  'views.Settings.EmbeddedNode.resetMissionControl'
                                              )
                                    }
                                    disabled={resetMissionControlLoading}
                                    onPress={async () => {
                                        clearTimeout(
                                            this.resetMissionControlTimer
                                        );
                                        this.setState({
                                            resetMissionControlLoading: true,
                                            resetMissionControlSuccess: false,
                                            resetMissionControlError: null
                                        });
                                        try {
                                            await resetMissionControl();
                                            this.setState({
                                                resetMissionControlLoading:
                                                    false,
                                                resetMissionControlSuccess: true
                                            });

                                            this.resetMissionControlTimer =
                                                setTimeout(() => {
                                                    this.setState({
                                                        resetMissionControlSuccess:
                                                            false
                                                    });
                                                }, 5000);
                                        } catch (e: any) {
                                            console.log(
                                                'Error on resetMissionControl:',
                                                e
                                            );
                                            this.setState({
                                                resetMissionControlLoading:
                                                    false,
                                                resetMissionControlError:
                                                    e?.message ||
                                                    localeString(
                                                        'general.error'
                                                    )
                                            });
                                        }
                                    }}
                                />
                            </View>
                            {resetMissionControlError && (
                                <View
                                    style={{
                                        margin: 10,
                                        marginTop: 5
                                    }}
                                >
                                    <Text
                                        style={{
                                            color: themeColor('error')
                                        }}
                                    >
                                        {resetMissionControlError}
                                    </Text>
                                </View>
                            )}
                            <View
                                style={{
                                    margin: 10
                                }}
                            >
                                <Text
                                    style={{
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.EmbeddedNode.resetMissionControl.subtitle'
                                    )}
                                </Text>
                            </View>
                        </>
                    </ScrollView>
                </View>
            </Screen>
        );
    }
}
