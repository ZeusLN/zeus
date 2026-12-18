jest.mock('./LocaleUtils', () => ({
    localeString: jest.fn((key: string) => key)
}));
jest.mock('./BackendUtils', () => ({
    __esModule: true,
    default: { supportsMessageSigning: jest.fn(() => true) }
}));
jest.mock('react-native-notifications', () => ({
    Notifications: { postLocalNotification: jest.fn() }
}));
jest.mock('../stores/Stores', () => ({
    settingsStore: { settings: {}, implementation: 'lnd' },
    fiatStore: {},
    unitsStore: { units: 'sats' },
    notesStore: {},
    // set by each test's store()
    nostrWalletConnectStore: {}
}));

import { BackHandler } from 'react-native';

import NostrConnectUtils from './NostrConnectUtils';
import * as Form from './NWCConnectionFormUtils';
import {
    blockNavigationWhileSaving,
    checkConnectionDetails,
    saveConnection
} from './NWCConnectionSaveUtils';

const RELAYS = ['wss://relay.one', 'wss://relay.two'];
const NAME_EXISTS = 'stores.NostrWalletConnectStore.error.connectionNameExists';

const form = (overrides: Partial<Form.NWCConnectionForm> = {}) => ({
    ...Form.createDefaultForm(RELAYS),
    name: 'Tip jar',
    permissions: ['make_invoice' as const],
    ...overrides
});
const customRelay = (url: string) =>
    form({ relay: Form.CUSTOM_RELAY, customRelayUrl: url });

// the app's NostrWalletConnectStore, as the helpers see it
const store = (overrides: Record<string, unknown> = {}) => {
    const fake = {
        getConnection: jest.fn(() => ({ connection: undefined })),
        createConnection: jest.fn(async () => 'nostr+walletconnect://new'),
        updateConnection: jest.fn(async () => ({ success: true })),
        connections: [{ id: 'new-id' }],
        errorMessage: '',
        ...overrides
    };
    jest.requireMock('../stores/Stores').nostrWalletConnectStore = fake;
    return fake as any;
};

let pingRelay: jest.SpyInstance;
beforeEach(() => {
    store();
    pingRelay = jest
        .spyOn(NostrConnectUtils, 'pingRelay')
        .mockResolvedValue({ status: true } as any);
});
afterEach(() => pingRelay.mockRestore());

describe('checkConnectionDetails', () => {
    it('rejects a name another connection has', async () => {
        store({
            getConnection: jest.fn(() => ({ connection: { id: 'other' } }))
        });
        expect(
            await checkConnectionDetails(form(), { connectionId: 'mine' })
        ).toBe(NAME_EXISTS);
    });

    it("allows the edited connection's own name", async () => {
        store({
            getConnection: jest.fn(() => ({ connection: { id: 'mine' } }))
        });
        expect(
            await checkConnectionDetails(form(), { connectionId: 'mine' })
        ).toBeUndefined();
    });

    it('rejects a new custom relay that does not answer', async () => {
        pingRelay.mockResolvedValue({ status: false, error: 'no answer' });
        expect(
            await checkConnectionDetails(customRelay('wss://down.example'), {})
        ).toBe('no answer');
        expect(pingRelay).toHaveBeenCalledWith('wss://down.example');
    });

    it('does not ping an unchanged custom relay when editing', async () => {
        const original = customRelay('wss://mine.example');
        expect(
            await checkConnectionDetails(original, {
                connectionId: 'mine',
                original
            })
        ).toBeUndefined();
        expect(pingRelay).not.toHaveBeenCalled();
    });
});

describe('saveConnection', () => {
    it('creates a connection and returns its pairing URL', async () => {
        const s = store();
        expect(await saveConnection(form(), {})).toEqual({
            connectionId: 'new-id',
            nostrUrl: 'nostr+walletconnect://new'
        });
        expect(s.updateConnection).not.toHaveBeenCalled();
    });

    it("throws the store's error when creating fails", async () => {
        store({
            createConnection: jest.fn(async () => undefined),
            errorMessage: 'relay refused'
        });
        await expect(saveConnection(form(), {})).rejects.toThrow(
            'relay refused'
        );
    });

    it('still says something when creating fails without an error', async () => {
        store({
            createConnection: jest.fn(async () => undefined),
            errorMessage: ''
        });
        await expect(saveConnection(form(), {})).rejects.toThrow(
            'stores.NostrWalletConnectStore.error.failedToCreateConnection'
        );
    });

    it('updates an edited connection, with no new URL unless the relay changed', async () => {
        const s = store();
        expect(await saveConnection(form(), { connectionId: 'mine' })).toEqual({
            connectionId: 'mine',
            nostrUrl: undefined
        });
        expect(s.updateConnection).toHaveBeenCalledWith(
            'mine',
            expect.any(Object)
        );
        expect(s.createConnection).not.toHaveBeenCalled();
    });

    it('does not update when the edited name is taken', async () => {
        const s = store({
            getConnection: jest.fn(() => ({ connection: { id: 'other' } }))
        });
        await expect(
            saveConnection(form(), { connectionId: 'mine' })
        ).rejects.toThrow(NAME_EXISTS);
        expect(s.updateConnection).not.toHaveBeenCalled();
    });
});

describe('blockNavigationWhileSaving', () => {
    it('blocks leaving until released, then restores swipe-back', () => {
        const remove = jest.fn();
        const addBack = jest
            .spyOn(BackHandler, 'addEventListener')
            .mockReturnValue({ remove } as any);
        let beforeRemove: (e: any) => void = () => undefined;
        const removeBeforeRemove = jest.fn();
        const navigation = {
            setOptions: jest.fn(),
            addListener: jest.fn((_event, callback) => {
                beforeRemove = callback;
                return removeBeforeRemove;
            })
        };

        const release = blockNavigationWhileSaving(navigation, () => true);
        expect(navigation.setOptions).toHaveBeenCalledWith({
            gestureEnabled: false
        });
        const [, onBack] = addBack.mock.calls[0];
        expect((onBack as () => boolean)()).toBe(true);
        const event = { preventDefault: jest.fn() };
        beforeRemove(event);
        expect(event.preventDefault).toHaveBeenCalled();

        release();
        expect(navigation.setOptions).toHaveBeenLastCalledWith({
            gestureEnabled: true
        });
        expect(remove).toHaveBeenCalled();
        expect(removeBeforeRemove).toHaveBeenCalled();
        addBack.mockRestore();
    });
});
