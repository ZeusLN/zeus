const mockStorage = new Map<string, string>();

jest.mock('../storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn(async (key: string) => mockStorage.get(key) || false),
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

import Storage from '../storage';
import NotesStore, { NOTES_KEY } from './NotesStore';

const PAYMENT_KEY = `note-${'cd'.repeat(32)}`;

const seed = (notes: { [key: string]: string }) => {
    mockStorage.set(NOTES_KEY, JSON.stringify(Object.keys(notes)));
    Object.entries(notes).forEach(([key, note]) => mockStorage.set(key, note));
};

describe('NotesStore', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockStorage.clear();
    });

    // stores/Stores.ts creates the store at import, before a pending wipe is
    // checked and while getSettings() can be migrating the keychain
    it('does not use storage before loadNoteKeys is called', () => {
        const store = new NotesStore();

        expect(store.noteKeys).toEqual([]);
        expect(Storage.getItem).not.toHaveBeenCalled();
    });

    it('loads the notes in the index and writes nothing', async () => {
        const legacyKey = `note-TransactionId(hex=${'ab'.repeat(32)})`;
        seed({ [PAYMENT_KEY]: 'coffee', 'note-empty': '', [legacyKey]: 'tea' });
        const store = new NotesStore();

        await store.loadNoteKeys();

        expect(store.noteKeys).toEqual([PAYMENT_KEY, 'note-empty', legacyKey]);
        expect(store.notes).toEqual({
            [PAYMENT_KEY]: 'coffee',
            [legacyKey]: 'tea'
        });
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(Storage.removeItem).not.toHaveBeenCalled();
    });
});
