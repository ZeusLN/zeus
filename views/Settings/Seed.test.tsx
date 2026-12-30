jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../stores/Stores');
jest.mock('@rneui/themed', () => ({ Icon: 'Icon' }));
jest.mock('@react-native-documents/picker', () => ({
    errorCodes: {},
    isErrorWithCode: () => false
}));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) =>
        key === 'views.Swaps.rescueKey.deleteUnfinishedSwaps'
            ? 'Unfinished swaps: {{swaps}}'
            : key
}));
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../../utils/MigrationUtils', () => ({
    IS_BACKED_UP_KEY: 'backed-up'
}));
jest.mock('../../utils/ChannelMigrationUtils', () => ({
    graphDataExists: jest.fn(async () => false),
    handleExportChannels: jest.fn()
}));
const mockStored: { [key: string]: string | undefined } = {};
jest.mock('../../storage', () => ({
    getItem: jest.fn(async (key: string) => mockStored[key]),
    removeItem: jest.fn(async () => {})
}));
jest.mock('../../utils/SwapUtils', () => ({
    SWAPS_KEY: 'swaps',
    REVERSE_SWAPS_KEY: 'reverse-swaps',
    SWAPS_LAST_USED_KEY: 'swaps-last-used-key',
    SWAPS_RESCUE_KEY: 'swaps-rescue-key',
    purgeLegacyRescueKeyFiles: jest.fn(async () => {}),
    saveRescueKeyFile: jest.fn(),
    unlinkRescueKeyStagingFile: jest.fn(async () => {})
}));
// Latest onPress per button title, so a test can start a press without
// waiting for its handler to finish.
const mockOnPress: { [title: string]: () => any } = {};
jest.mock('../../components/Button', () => {
    const { Text, TouchableOpacity } = require('react-native');
    return ({ title, onPress }: any) => {
        mockOnPress[title] = onPress;
        return (
            <TouchableOpacity accessibilityRole="button" onPress={onPress}>
                <Text>{title}</Text>
            </TouchableOpacity>
        );
    };
});
jest.mock('../../components/ModalBox', () => {
    const { View } = require('react-native');
    return ({ isOpen, children }: any) =>
        isOpen ? <View>{children}</View> : null;
});
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/CopyButton', () => 'CopyButton');
jest.mock('../../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage'
}));
jest.mock(
    '../../components/Modals/ChannelBackupLoadingModal',
    () => 'ChannelBackupLoadingModal'
);
jest.mock('../../assets/images/SVG/Skull.svg', () => 'Skull');
jest.mock('../../assets/images/SVG/QR.svg', () => 'QR');

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import Storage from '../../storage';
import { graphDataExists } from '../../utils/ChannelMigrationUtils';
import Seed from './Seed';

const removeItem = Storage.removeItem as jest.Mock;
const getItem = Storage.getItem as jest.Mock;

// Holds the next read, which confirmDelete makes for the submarine swap
// list, until the returned function is called.
const deferSwapsRead = () => {
    let resolve: (value: string | undefined) => void = () => {};
    getItem.mockImplementationOnce(
        () =>
            new Promise<string | undefined>((res) => {
                resolve = res;
            })
    );
    return (value: string | undefined) => resolve(value);
};

const RESCUE_KEY = 'abandon '.repeat(11).concat('about').split(' ');

const mountRescueKey = async () => {
    const navigation = { popTo: jest.fn(), navigate: jest.fn() };
    await render(
        <Seed
            navigation={navigation as any}
            SettingsStore={{ getSettings: jest.fn() } as any}
            NodeInfoStore={{ nodeInfo: {} } as any}
            SyncStore={{ isSyncing: false } as any}
            ChannelsStore={
                {
                    channels: [],
                    pendingChannels: [],
                    closedChannels: []
                } as any
            }
            route={
                {
                    params: { seedPhrase: RESCUE_KEY, skipWarning: true }
                } as any
            }
        />
    );
    await fireEvent.press(screen.getByText('views.Swaps.rescueKey.delete'));
    return navigation;
};

const pressConfirm = () => fireEvent.press(screen.getByText('general.confirm'));

// Starts Confirm without waiting for its swap check to finish.
const startConfirm = (): Promise<void> =>
    act(async () => {
        mockOnPress['general.confirm']();
    });

describe('Seed rescue key deletion', () => {
    beforeEach(() => {
        for (const key of Object.keys(mockStored)) delete mockStored[key];
        removeItem.mockClear();
        getItem.mockReset();
        getItem.mockImplementation(async (key: string) => mockStored[key]);
    });

    it('deletes on the first confirmation when every swap is finished', async () => {
        mockStored.swaps = JSON.stringify([
            { id: 'sub1', type: 'Submarine', status: 'transaction.claimed' }
        ]);
        mockStored['reverse-swaps'] = JSON.stringify([
            {
                id: 'rev1',
                type: 'Reverse',
                status: 'invoice.settled',
                claimTxid: 'tx1'
            }
        ]);
        const navigation = await mountRescueKey();

        await pressConfirm();

        expect(removeItem).toHaveBeenCalledWith('swaps-rescue-key');
        expect(removeItem).toHaveBeenCalledWith('swaps');
        expect(removeItem).toHaveBeenCalledWith('reverse-swaps');
        expect(navigation.popTo).toHaveBeenCalledWith('Swaps');
    });

    it('asks again and names the swaps when a swap is unfinished', async () => {
        mockStored.swaps = JSON.stringify([
            { id: 'sub1', type: 'Submarine', status: 'swap.expired' }
        ]);
        mockStored['reverse-swaps'] = JSON.stringify([
            { id: 'rev1', type: 'Reverse', status: 'transaction.mempool' },
            {
                id: 'rev2',
                type: 'Reverse',
                status: 'invoice.settled',
                claimTxid: 'tx2'
            }
        ]);
        const navigation = await mountRescueKey();

        await pressConfirm();

        expect(removeItem).not.toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
        expect(screen.getByText('Unfinished swaps: sub1, rev1')).toBeTruthy();

        await pressConfirm();

        expect(removeItem).toHaveBeenCalledWith('swaps-rescue-key');
        expect(removeItem).toHaveBeenCalledWith('swaps');
        expect(removeItem).toHaveBeenCalledWith('reverse-swaps');
        expect(navigation.popTo).toHaveBeenCalledWith('Swaps');
    });

    it('asks again when a settled reverse swap has no recorded claim', async () => {
        mockStored['reverse-swaps'] = JSON.stringify([
            { id: 'rev1', type: 'Reverse', status: 'invoice.settled' }
        ]);
        const navigation = await mountRescueKey();

        await pressConfirm();

        expect(removeItem).not.toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
        expect(screen.getByText('Unfinished swaps: rev1')).toBeTruthy();
    });

    it('asks again after a cancel', async () => {
        mockStored.swaps = JSON.stringify([
            { id: 'sub1', type: 'Submarine', status: 'invoice.pending' }
        ]);
        await mountRescueKey();

        await pressConfirm();
        await fireEvent.press(screen.getByText('general.cancel'));
        await fireEvent.press(screen.getByText('views.Swaps.rescueKey.delete'));
        await pressConfirm();

        expect(removeItem).not.toHaveBeenCalled();
    });

    it('asks again when the stored swaps cannot be read', async () => {
        mockStored.swaps = '{';
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const navigation = await mountRescueKey();

        await pressConfirm();

        expect(removeItem).not.toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
        expect(
            screen.getByText('views.Swaps.rescueKey.deleteSwapsUnreadable')
        ).toBeTruthy();
        expect(
            screen.getByText('views.Swaps.rescueKey.deleteConfirmation')
        ).toBeTruthy();

        await pressConfirm();

        expect(removeItem).toHaveBeenCalledWith('swaps-rescue-key');
        expect(navigation.popTo).toHaveBeenCalledWith('Swaps');
        (console.warn as jest.Mock).mockRestore();
    });

    it('does not delete when cancelled during the swap check', async () => {
        const resolveSwaps = deferSwapsRead();
        const navigation = await mountRescueKey();

        await startConfirm();
        await fireEvent.press(screen.getByText('general.cancel'));
        await act(async () => resolveSwaps(undefined));

        expect(removeItem).not.toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('does not carry a cancelled swap check into the next prompt', async () => {
        const resolveSwaps = deferSwapsRead();
        await mountRescueKey();

        await startConfirm();
        await fireEvent.press(screen.getByText('general.cancel'));
        await act(async () =>
            resolveSwaps(
                JSON.stringify([
                    {
                        id: 'sub1',
                        type: 'Submarine',
                        status: 'invoice.pending'
                    }
                ])
            )
        );
        await fireEvent.press(screen.getByText('views.Swaps.rescueKey.delete'));

        expect(
            screen.getByText('views.Swaps.rescueKey.deleteConfirmation')
        ).toBeTruthy();
        expect(screen.queryByText(/Unfinished swaps/)).toBeNull();
        expect(removeItem).not.toHaveBeenCalled();
    });

    it('checks only once when Confirm is pressed twice', async () => {
        const resolveSwaps = deferSwapsRead();
        const navigation = await mountRescueKey();

        const first = mockOnPress['general.confirm']();
        const second = mockOnPress['general.confirm']();
        await act(async () => {
            resolveSwaps(undefined);
            await first;
            await second;
        });

        expect(getItem).toHaveBeenCalledTimes(2);
        expect(
            removeItem.mock.calls.filter(([k]) => k === 'swaps-rescue-key')
        ).toHaveLength(1);
        expect(navigation.popTo).toHaveBeenCalledTimes(1);
    });
});

describe('Seed channel export', () => {
    // An existing wallet always has graph data on disk
    it.each([
        [
            'is hidden while the node starts',
            { connecting: true },
            {},
            [],
            false
        ],
        [
            'is offered when the node did not start',
            { connecting: false },
            {},
            [],
            true
        ],
        [
            'is offered when the start timed out',
            { connecting: true, connectTimedOut: true },
            {},
            [],
            true
        ],
        [
            'is offered once the node has channels, before the connect ends',
            { connecting: true },
            { identity_pubkey: '02ab' },
            [{}],
            true
        ]
    ])('%s', async (_, connection, nodeInfo, channels, offered) => {
        (graphDataExists as jest.Mock).mockResolvedValueOnce(true);

        await render(
            <Seed
                navigation={{} as any}
                SettingsStore={
                    {
                        getSettings: jest.fn(),
                        implementation: 'embedded-lnd',
                        seedPhrase: RESCUE_KEY,
                        ...connection
                    } as any
                }
                NodeInfoStore={{ nodeInfo } as any}
                SyncStore={{ isSyncing: false } as any}
                ChannelsStore={
                    {
                        channels,
                        pendingChannels: [],
                        closedChannels: []
                    } as any
                }
                route={{ params: { skipWarning: true } } as any}
            />
        );

        expect(
            screen.getByText('views.Settings.Seed.backupComplete')
        ).toBeTruthy();
        expect(
            screen.queryAllByText('views.Tools.migration.export')
        ).toHaveLength(offered ? 1 : 0);
    });
});
