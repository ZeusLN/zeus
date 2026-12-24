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
        (Storage.getItem as jest.Mock).mockImplementation(
            async (key: string) => mockStorage.get(key) || false
        );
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

    // A wallet connect is the only time the notes are loaded, and a save
    // writes the whole index back
    it('keeps the other notes in the index when a note is saved after a failed load', async () => {
        seed({ [PAYMENT_KEY]: 'coffee' });
        (Storage.getItem as jest.Mock).mockRejectedValueOnce(
            new Error('keychain error')
        );
        const store = new NotesStore();
        await store.loadNoteKeys();

        await store.storeNoteKeys('note-new', 'tea');

        expect(JSON.parse(mockStorage.get(NOTES_KEY)!)).toEqual([
            PAYMENT_KEY,
            'note-new'
        ]);
        expect(store.notes).toEqual({
            [PAYMENT_KEY]: 'coffee',
            'note-new': 'tea'
        });

        // that load succeeded, so the next save does not repeat it
        (Storage.getItem as jest.Mock).mockClear();
        await store.storeNoteKeys('note-other', 'juice');
        expect(Storage.getItem).not.toHaveBeenCalled();
    });

    it('saves nothing while the index cannot be read', async () => {
        seed({ [PAYMENT_KEY]: 'coffee' });
        const stored = new Map(mockStorage);
        (Storage.getItem as jest.Mock)
            .mockRejectedValueOnce(new Error('keychain error'))
            .mockRejectedValueOnce(new Error('keychain error'));
        const store = new NotesStore();
        await store.loadNoteKeys();

        await expect(store.storeNoteKeys('note-new', 'tea')).rejects.toThrow();

        expect(mockStorage).toEqual(stored);
        expect(store.notes).toEqual({});

        await store.storeNoteKeys('note-new', 'tea');
        expect(JSON.parse(mockStorage.get(NOTES_KEY)!)).toEqual([
            PAYMENT_KEY,
            'note-new'
        ]);
        expect(mockStorage.get('note-new')).toBe('tea');
    });

    it('stores no note when the index write is refused, and lists it on a retry', async () => {
        seed({ [PAYMENT_KEY]: 'coffee' });
        const stored = new Map(mockStorage);
        const store = new NotesStore();
        await store.loadNoteKeys();
        (Storage.setItem as jest.Mock).mockResolvedValueOnce(false);

        await expect(store.storeNoteKeys('note-new', 'tea')).rejects.toThrow();

        expect(mockStorage).toEqual(stored);
        expect(store.noteKeys).toEqual([PAYMENT_KEY]);

        await store.storeNoteKeys('note-new', 'tea');
        expect(JSON.parse(mockStorage.get(NOTES_KEY)!)).toEqual([
            PAYMENT_KEY,
            'note-new'
        ]);
        expect(mockStorage.get('note-new')).toBe('tea');
    });

    it('keeps the old text when the note write is refused', async () => {
        seed({ [PAYMENT_KEY]: 'coffee' });
        const store = new NotesStore();
        await store.loadNoteKeys();
        (Storage.setItem as jest.Mock).mockResolvedValueOnce(false);

        await expect(store.storeNoteKeys(PAYMENT_KEY, 'tea')).rejects.toThrow();

        expect(store.notes).toEqual({ [PAYMENT_KEY]: 'coffee' });
    });

    it('saves a note while another one cannot be read', async () => {
        seed({ [PAYMENT_KEY]: 'coffee', 'note-unreadable': 'x' });
        (Storage.getItem as jest.Mock).mockImplementation(
            async (key: string) => {
                if (key === 'note-unreadable')
                    throw new Error('keychain error');
                return mockStorage.get(key) || false;
            }
        );
        const store = new NotesStore();
        await store.loadNoteKeys();

        await store.storeNoteKeys('note-new', 'tea');

        expect(JSON.parse(mockStorage.get(NOTES_KEY)!)).toEqual([
            PAYMENT_KEY,
            'note-unreadable',
            'note-new'
        ]);
        expect(mockStorage.get('note-new')).toBe('tea');
    });

    it('keeps the saved text when that save loads the notes first', async () => {
        seed({ [PAYMENT_KEY]: 'coffee' });
        const store = new NotesStore();

        await store.storeNoteKeys(PAYMENT_KEY, 'tea');

        expect(store.notes).toEqual({ [PAYMENT_KEY]: 'tea' });
    });
});
