import { action, observable, runInAction } from 'mobx';
import Storage from '../storage';

export const LEGACY_NOTES_KEY = 'note-Keys';
export const NOTES_KEY = 'zeus-notes-v2';
// What MigrationUtils.migrateLegacyCashuNotes decided so far, until it is done
export const RESOLVED_LEGACY_NOTES_KEY = 'zeus-resolved-legacy-notes-v1';

export default class NotesStore {
    @observable public noteKeys: string[] = [];
    @observable public notes: { [key: string]: string } = {};

    @action
    public storeNoteKeys = async (key: string, notes: string) => {
        this.notes[key] = notes;

        if (!this.noteKeys.includes(key)) {
            if (notes) {
                this.noteKeys.push(key);
            }
            await this.writeNoteKeysToLocalStorage();
        }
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
            if (storedKeys) {
                this.noteKeys = JSON.parse(storedKeys);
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
