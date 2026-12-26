const mockStorage = new Map<string, string>();
const mockUnreadable = { key: '', times: 0 };

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../components/Header', () => 'Header');
jest.mock('../components/Button', () => 'Button');
jest.mock('../components/TextInput', () => 'TextInput');
jest.mock('../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage'
}));
jest.mock('../assets/images/SVG/Save.svg', () => 'SaveIcon');
jest.mock('../utils/ThemeUtils', () => ({ themeColor: () => '#ffffff' }));
jest.mock('../utils/LocaleUtils');
jest.mock('../storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn(async (key: string) => {
            if (key === mockUnreadable.key && mockUnreadable.times-- > 0) {
                throw new Error('keychain error');
            }
            return mockStorage.get(key) || false;
        }),
        setItem: jest.fn(async (key: string, value: any) => {
            mockStorage.set(
                key,
                typeof value === 'string' ? value : JSON.stringify(value)
            );
            return true;
        }),
        removeItem: jest.fn(async (key: string) => mockStorage.delete(key))
    }
}));

import * as React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import AddNotes from './AddNotes';
import NotesStore, { NOTES_KEY } from '../stores/NotesStore';

const OTHER_KEY = `note-${'ab'.repeat(32)}`;
const KEY = `note-${'cd'.repeat(32)}`;

const only = (type: string) => {
    const [node] = screen.container.queryAll((n) => n.type === type);
    return node;
};
const type = (text: string) =>
    act(async () => only('TextInput').props.onChangeText(text));
const save = () => act(async () => only('Button').props.onPress());

describe('AddNotes', () => {
    it('stays open with an error when the note index cannot be read, and saves on the next try', async () => {
        mockStorage.set(NOTES_KEY, JSON.stringify([OTHER_KEY]));
        mockStorage.set(OTHER_KEY, 'coffee');
        const stored = new Map(mockStorage);
        // the load on connect and the one the save does
        Object.assign(mockUnreadable, { key: NOTES_KEY, times: 2 });
        const store = new NotesStore();
        await store.loadNoteKeys();
        const navigation = { goBack: jest.fn() };
        await render(
            <AddNotes
                {...({
                    navigation,
                    NotesStore: store,
                    route: { params: { noteKey: KEY } }
                } as any)}
            />
        );

        await type('tea');
        await save();

        expect(only('ErrorMessage').props.message).toBe(
            'views.Settings.Security.saveFailed'
        );
        expect(only('TextInput').props.value).toBe('tea');
        expect(navigation.goBack).not.toHaveBeenCalled();
        expect(mockStorage).toEqual(stored);

        await save();

        expect(navigation.goBack).toHaveBeenCalledTimes(1);
        expect(only('ErrorMessage')).toBeUndefined();
        expect(JSON.parse(mockStorage.get(NOTES_KEY)!)).toEqual([
            OTHER_KEY,
            KEY
        ]);
        expect(mockStorage.get(KEY)).toBe('tea');
        expect(mockStorage.get(OTHER_KEY)).toBe('coffee');
    });
});
