import { action, observable, runInAction } from 'mobx';
import Storage from '../storage';

export const LEGACY_NOTES_KEY = 'note-Keys';
export const NOTES_KEY = 'zeus-notes-v2';
// What MigrationUtils.migrateLegacyCashuNotes decided so far, until it is done
export const RESOLVED_LEGACY_NOTES_KEY = 'zeus-resolved-legacy-notes-v1';

export default class NotesStore {
    @observable public noteKeys: string[] = [];
    @observable public notes: { [key: string]: string } = {};
    private indexLoaded = false;

    @action
    public storeNoteKeys = async (key: string, notes: string) => {
        // The index is written back whole below, so a save without it would
        // drop every other note from it
        if (!this.indexLoaded) await this.loadNoteKeys();
        if (!this.indexLoaded) {
            throw new Error('The note index could not be read');
        }

        // The index first, so that Clear All Data finds every stored note
        if (!this.noteKeys.includes(key)) {
            const noteKeys = [...this.noteKeys, key];
            if (!(await Storage.setItem(NOTES_KEY, noteKeys))) {
                throw new Error('The note index could not be saved');
            }
            runInAction(() => (this.noteKeys = noteKeys));
        }
        if (!(await Storage.setItem(key, notes))) {
            throw new Error('The note could not be saved');
        }
        runInAction(() => (this.notes[key] = notes));
    };

    @action
    public removeNoteKeys = async (key: string) => {
        const index = this.noteKeys.indexOf(key);
        if (index !== -1) {
            this.noteKeys.splice(index, 1);
            delete this.notes[key];
            await this.writeNoteKeysToLocalStorage();
        }
    };

    public async loadNoteKeys() {
        console.log('Loading notes...');
        try {
            const storedKeys: any = await Storage.getItem(NOTES_KEY);
            if (storedKeys) this.noteKeys = JSON.parse(storedKeys);
            // Before the notes: one that cannot be read must not block saves
            this.indexLoaded = true;
            if (storedKeys) {
                // Load all notes
                const loadedNotes = await Promise.all(
                    this.noteKeys.map(async (key) => {
                        const note: any = await Storage.getItem(key);
                        return { key, note };
                    })
                );
                runInAction(() => {
                    loadedNotes
                        .filter((n) => n.note)
                        .forEach(({ key, note }) => (this.notes[key] = note!));
                });
            }
        } catch (error) {
            console.error(
                'Error loading note keys from encrypted storage',
                error
            );
        }
    }

    private writeNoteKeysToLocalStorage = async () => {
        try {
            await Storage.setItem(NOTES_KEY, this.noteKeys);
        } catch (error) {
            console.error('Error saving to encrypted storage');
        }
    };
}
