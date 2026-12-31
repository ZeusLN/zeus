import * as React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Header from '../../../components/Header';
import Screen from '../../../components/Screen';
import Switch from '../../../components/Switch';

import SettingsStore from '../../../stores/SettingsStore';

import { localeString } from '../../../utils/LocaleUtils';
import { restartNeeded } from '../../../utils/RestartUtils';
import { themeColor } from '../../../utils/ThemeUtils';

import ResetMissionControlButton from './ResetMissionControlButton';

interface PathfindingProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface PathfindingState {
    bimodalPathfinding: boolean | undefined;
}

@inject('SettingsStore')
@observer
export default class Pathfinding extends React.Component<
    PathfindingProps,
    PathfindingState
> {
    state = {
        bimodalPathfinding:
            this.props.SettingsStore.settings.bimodalPathfinding ?? false
    };

    render() {
        const { navigation, SettingsStore } = this.props;
        const { bimodalPathfinding } = this.state;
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
                        <ResetMissionControlButton
                            subtitleContainerStyle={{ margin: 10 }}
                        />
                    </ScrollView>
                </View>
            </Screen>
        );
    }
}
