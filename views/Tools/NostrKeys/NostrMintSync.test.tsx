jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
// mobx-react's main entry needs react-dom; the store arrives as a prop here
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../../stores/CashuStore', () => ({}));
// Imports the stores, which load react-native-blob-util
jest.mock('../../../utils/DateTimeUtils', () => ({
    formatDateTime: jest.fn(() => 'date')
}));
jest.mock('../../../components/Header', () => () => null);
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Button', () => {
    const { Text, TouchableOpacity } = require('react-native');
    return ({ title, onPress }: any) => (
        <TouchableOpacity onPress={onPress}>
            <Text>{title}</Text>
        </TouchableOpacity>
    );
});
jest.mock('../../../components/KeyValue', () => () => null);
jest.mock('../../../components/LoadingIndicator', () => () => null);
jest.mock('../../../components/Text', () => {
    const { Text } = require('react-native');
    return ({ children }: any) => <Text>{children}</Text>;
});
jest.mock('../../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        SuccessMessage: ({ message }: any) => (
            <Text>{`success: ${message}`}</Text>
        ),
        WarningMessage: ({ message }: any) => (
            <Text>{`warning: ${message}`}</Text>
        ),
        ErrorMessage: ({ message }: any) => <Text>{`error: ${message}`}</Text>
    };
});

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import NostrMintSync from './NostrMintSync';

const KEY = 'views.Tools.NostrKeys';

const pressBackup = async (nostrBackupMints: jest.Mock) => {
    const CashuStore: any = {
        mintUrls: ['https://mint.example'],
        nostrBackupMints
    };
    await render(
        <NostrMintSync navigation={{} as any} CashuStore={CashuStore} />
    );
    await act(async () => {
        fireEvent.press(screen.getByText(`${KEY}.backupNow`));
    });
};

describe('NostrMintSync backup', () => {
    it('reports success when the backup was published', async () => {
        await pressBackup(jest.fn().mockResolvedValue('published'));

        expect(screen.getByText(`success: ${KEY}.backupSuccess`)).toBeTruthy();
        expect(screen.queryByText(/^error: /)).toBeNull();
    });

    it('reports the backup as paused while the existing backup is unread', async () => {
        await pressBackup(jest.fn().mockResolvedValue('heldBack'));

        expect(screen.getByText(`warning: ${KEY}.backupHeldBack`)).toBeTruthy();
        expect(screen.queryByText(/^success: /)).toBeNull();
        expect(screen.queryByText(/^error: /)).toBeNull();
    });

    it('reports the missing seed instead of success', async () => {
        await pressBackup(jest.fn().mockResolvedValue('noSeed'));

        expect(screen.getByText(`error: ${KEY}.noSeed`)).toBeTruthy();
        expect(screen.queryByText(/^success: /)).toBeNull();
    });

    it('reports an error when no relay accepted the backup', async () => {
        await pressBackup(
            jest
                .fn()
                .mockRejectedValue(
                    new Error('Failed to publish mint backup to any relay')
                )
        );

        expect(screen.getByText(`error: ${KEY}.backupError`)).toBeTruthy();
        expect(screen.queryByText(/^success: /)).toBeNull();
    });
});
