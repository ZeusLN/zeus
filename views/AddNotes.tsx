import * as React from 'react';
import { TouchableOpacity, View } from 'react-native';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Header from '../components/Header';
import Screen from '../components/Screen';
import Button from '../components/Button';
import { ErrorMessage } from '../components/SuccessErrorMessage';

import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

import Storage from '../storage';

import NotesStore from '../stores/NotesStore';
import TextInput from '../components/TextInput';

import SaveIcon from '../assets/images/SVG/Save.svg';

interface AddNotesProps {
    navigation: NativeStackNavigationProp<any, any>;
    NotesStore: NotesStore;
    route: Route<'AddNotes', { noteKey: string; context?: string }>;
}

interface AddNotesState {
    notes?: string;
    noteKey?: string;
    isNoteStored?: boolean;
    saveError?: boolean;
}

@inject('NotesStore')
@observer
export default class AddNotes extends React.Component<
    AddNotesProps,
    AddNotesState
> {
    constructor(props: any) {
        super(props);
        const { noteKey } = this.props.route.params ?? {};

        this.state = {
            notes: '',
            noteKey,
            isNoteStored: false,
            saveError: false
        };
    }
    async componentDidMount() {
        const { noteKey } = this.state;
        const storedNotes = await Storage.getItem(noteKey!);
        if (storedNotes) {
            this.setState({ notes: storedNotes, isNoteStored: true });
        }
    }

    render() {
        const { navigation, NotesStore } = this.props;
        const { storeNoteKeys, removeNoteKeys } = NotesStore;
        const { noteKey, isNoteStored, saveError } = this.state;
        const { notes } = this.state;
        const { context } = this.props.route.params;

        const saveNote = async () => {
            this.setState({ saveError: false });
            try {
                if (noteKey && notes?.trim() === '') {
                    await Storage.removeItem(noteKey);
                    await removeNoteKeys(noteKey);
                } else if (noteKey) {
                    await storeNoteKeys(noteKey, notes || '');
                }
            } catch (error) {
                console.error('Could not save the note', error);
                this.setState({ saveError: true });
                return;
            }

            navigation.goBack();
        };

        const saveButton = () => (
            <TouchableOpacity onPress={() => saveNote()}>
                <SaveIcon
                    stroke={themeColor('text')}
                    fill={themeColor('text')}
                    height={40}
                    width={40}
                />
            </TouchableOpacity>
        );
        return (
            <Screen>
                <View
                    style={{
                        flexDirection: 'column',
                        height: '100%'
                    }}
                >
                    <Header
                        leftComponent="Back"
                        centerComponent={{
                            text: isNoteStored
                                ? context === 'label'
                                    ? localeString('views.UTXOs.updateLabel')
                                    : localeString(
                                          'views.SendingLightning.UpdateNote'
                                      )
                                : context === 'label'
                                ? localeString('views.UTXOs.addLabel')
                                : localeString(
                                      'views.SendingLightning.AddANote'
                                  ),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular',
                                fontSize: 20
                            }
                        }}
                        rightComponent={saveButton()}
                        navigation={navigation}
                    />
                    {saveError && (
                        <ErrorMessage
                            message={localeString(
                                'views.Settings.Security.saveFailed'
                            )}
                        />
                    )}
                    <TextInput
                        onChangeText={(text: string) => {
                            this.setState({ notes: text });
                            if (!text) {
                                removeNoteKeys(noteKey!);
                            }
                        }}
                        multiline
                        numberOfLines={0}
                        style={{
                            paddingHorizontal: 20,
                            flexGrow: 1,
                            flexShrink: 1,
                            backgroundColor: 'none'
                        }}
                        textInputStyle={{
                            height: '100%',
                            textAlignVertical: 'top'
                        }}
                        value={notes}
                        placeholder={
                            context === 'label'
                                ? localeString('views.UTXOs.writeLabel')
                                : localeString('views.Payment.writeNote')
                        }
                    />
                    <View
                        style={{
                            marginHorizontal: 20,
                            marginBottom: 20,
                            marginTop: 10
                        }}
                    >
                        <Button
                            title={localeString(
                                'views.Settings.SetPassword.save'
                            )}
                            onPress={() => saveNote()}
                            buttonStyle={{
                                padding: 15
                            }}
                        />
                    </View>
                </View>
            </Screen>
        );
    }
}
