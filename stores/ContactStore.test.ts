jest.mock('../storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn(),
        setItem: jest.fn(),
        removeItem: jest.fn()
    }
}));

import Storage from '../storage';
import Contact from '../models/Contact';
import ContactStore, { CONTACTS_KEY } from './ContactStore';

const getItemMock = Storage.getItem as jest.Mock;
const setItemMock = Storage.setItem as jest.Mock;

const savedContacts = () => setItemMock.mock.calls[0][1];

describe('ContactStore', () => {
    let store: ContactStore;
    let navigation: { popTo: jest.Mock };

    beforeEach(() => {
        jest.clearAllMocks();
        store = new ContactStore();
        navigation = { popTo: jest.fn() };
    });

    describe('loadContacts', () => {
        it('keeps well-formed contacts as they are', async () => {
            const alice = {
                contactId: 'a1b2',
                lnAddress: ['alice@example.com'],
                bolt12Address: [],
                bolt12Offer: [],
                noffer: [],
                onchainAddress: [],
                pubkey: [],
                cashuPubkey: [],
                nip05: [],
                nostrNpub: [],
                name: 'Alice',
                description: 'friend',
                photo: null,
                banner: null,
                isFavourite: false
            };
            getItemMock.mockResolvedValue(JSON.stringify([alice]));

            await store.loadContacts();

            expect(store.contacts).toEqual([alice]);
            expect(store.loading).toBe(false);
        });

        it('fills in missing fields and drops values of the wrong type', async () => {
            getItemMock.mockResolvedValue(
                JSON.stringify([
                    {
                        contactId: '1',
                        name: 'Bob',
                        lnAddress: ['bob@example.com'],
                        isFavourite: true
                    },
                    {
                        contactId: '2',
                        name: [['Mallory']],
                        description: 5,
                        lnAddress: [['mallory@example.com']],
                        pubkey: 'not a list'
                    },
                    { id: 'legacy', name: 'Carol' }
                ])
            );

            await store.loadContacts();

            const [bob, mallory, carol] = store.contacts;
            expect(bob).toMatchObject({
                contactId: '1',
                name: 'Bob',
                description: '',
                lnAddress: ['bob@example.com'],
                onchainAddress: [],
                pubkey: [],
                isFavourite: true
            });
            expect(mallory).toMatchObject({
                contactId: '2',
                name: '',
                description: '',
                lnAddress: [],
                pubkey: []
            });
            expect(carol).toMatchObject({ id: 'legacy', name: 'Carol' });
            expect(
                store.contacts.find((contact: any) =>
                    contact.pubkey.includes('02abc')
                )
            ).toBeUndefined();
        });
    });

    describe('saveContact (new contact)', () => {
        it('assigns a fresh contactId even if contactDetails carries a stale one', async () => {
            // Regression for #4387: a stale prefillContact leaking its
            // contactId into a new contact created two contacts sharing
            // one ID, so deleting or editing one affected both
            const existing = [{ contactId: 'stale-id', name: 'Alice' }];
            getItemMock.mockResolvedValue(JSON.stringify(existing));

            await store.saveContact(
                { name: 'Bob', contactId: 'stale-id' },
                false,
                false,
                navigation
            );

            expect(setItemMock).toHaveBeenCalledWith(
                CONTACTS_KEY,
                expect.any(Array)
            );
            const contacts = savedContacts();
            expect(contacts).toHaveLength(2);
            const bob = contacts.find((c: any) => c.name === 'Bob');
            expect(bob.contactId).toBeDefined();
            expect(bob.contactId).not.toBe('stale-id');
            expect(navigation.popTo).toHaveBeenCalledWith('Contacts');
        });

        it('clears prefillContact after saving', async () => {
            getItemMock.mockResolvedValue(null);
            store.setPrefillContact({
                contactId: 'old-id',
                name: 'Alice'
            } as any);

            await store.saveContact({ name: 'Bob' }, false, false, navigation);

            expect(store.prefillContact).toBeNull();
        });

        it('saves when a stored contact has a non-string name', async () => {
            // Regression for #5843: sorting the raw stored list with
            // a.name.localeCompare threw on such a contact, so no contact
            // could be saved until it was removed from storage
            const existing = [
                { contactId: 'id-a', name: ['Alice'] },
                { contactId: 'id-b', name: 42 },
                { contactId: 'id-c' },
                { contactId: 'id-d', name: 'Dave' }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));

            await store.saveContact({ name: 'Bob' }, false, false, navigation);

            const contacts = savedContacts();
            expect(contacts.map((c: any) => c.contactId).slice(0, 3)).toEqual([
                'id-a',
                'id-b',
                'id-c'
            ]);
            expect(contacts.slice(3).map((c: any) => c.name)).toEqual([
                'Bob',
                'Dave'
            ]);
            expect(navigation.popTo).toHaveBeenCalledWith('Contacts');
        });
    });

    describe('saveContact (edit)', () => {
        it('saves when another stored contact has a non-string name', async () => {
            // Regression for #5843 (edit path)
            const existing = [
                { contactId: 'id-a', name: 'Alice' },
                { contactId: 'id-b', name: { first: 'Bob' } }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            store.setPrefillContact({
                contactId: 'id-a',
                name: 'Alice'
            } as any);

            await store.saveContact(
                { name: 'Alicia' },
                true,
                false,
                navigation
            );

            expect(savedContacts()).toEqual([
                { contactId: 'id-b', name: { first: 'Bob' } },
                { contactId: 'id-a', name: 'Alicia' }
            ]);
        });

        it('updates only the contact matching prefillContact.contactId and preserves its ID', async () => {
            const existing = [
                { contactId: 'id-a', name: 'Alice', description: '' },
                { contactId: 'id-b', name: 'Bob', description: '' }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            store.setPrefillContact({
                contactId: 'id-a',
                name: 'Alice'
            } as any);

            await store.saveContact(
                { name: 'Alicia', description: 'renamed' },
                true,
                false,
                navigation
            );

            const contacts = savedContacts();
            expect(contacts).toHaveLength(2);
            const alicia = contacts.find((c: any) => c.contactId === 'id-a');
            expect(alicia.name).toBe('Alicia');
            expect(alicia.description).toBe('renamed');
            const bob = contacts.find((c: any) => c.contactId === 'id-b');
            expect(bob.name).toBe('Bob');
            expect(store.prefillContact).toBeNull();
        });

        it('updates only the matching contact when contacts only have the old id field', async () => {
            // Contacts saved before 01656c594 have `id`, not `contactId`.
            // Matching on contactId alone compared undefined to undefined
            // and rewrote every one of them.
            const existing = [
                { id: 'old-a', name: 'Alice' },
                { id: 'old-b', name: 'Bob' },
                { contactId: 'new-c', name: 'Carol' }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            store.setPrefillContact(existing[1] as any);

            await store.saveContact(
                { name: 'Robert' },
                true,
                false,
                navigation
            );

            expect(savedContacts()).toEqual([
                { id: 'old-a', name: 'Alice' },
                { contactId: 'new-c', name: 'Carol' },
                { id: 'old-b', name: 'Robert' }
            ]);
        });

        it('updates an old contact passed in as a Contact model', async () => {
            // ContactDetails passes new Contact(storedContact) to
            // setPrefillContact, so the match must work on the model too
            const existing = [
                { id: 'old-a', name: 'Alice' },
                { id: 'old-b', name: 'Bob' },
                { contactId: 'new-c', name: 'Carol' }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            store.setPrefillContact(new Contact(existing[1]));

            await store.saveContact(
                { name: 'Robert' },
                true,
                false,
                navigation
            );

            expect(savedContacts()).toEqual([
                { id: 'old-a', name: 'Alice' },
                { contactId: 'new-c', name: 'Carol' },
                { id: 'old-b', name: 'Robert' }
            ]);
        });

        it('does not log the contact list', async () => {
            const logSpy = jest
                .spyOn(console, 'log')
                .mockImplementation(() => {});
            const existing = [
                {
                    contactId: 'id-a',
                    name: 'Alice',
                    lnAddress: ['alice@example.com']
                },
                {
                    contactId: 'id-b',
                    name: 'Bob',
                    onchainAddress: ['bc1qbobaddress']
                }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            store.setPrefillContact({
                contactId: 'id-a',
                name: 'Alice'
            } as any);

            try {
                await store.saveContact(
                    { name: 'Alicia', lnAddress: ['alicia@example.com'] },
                    true,
                    false,
                    navigation
                );

                expect(logSpy).toHaveBeenCalledWith(
                    'Contact updated successfully!'
                );
                const logged = JSON.stringify(logSpy.mock.calls);
                expect(logged).not.toContain('alicia@example.com');
                expect(logged).not.toContain('bc1qbobaddress');
                expect(logged).not.toContain('Bob');
            } finally {
                logSpy.mockRestore();
            }
        });
    });

    describe('deleteContact', () => {
        it('removes only the contact matching prefillContact.contactId', async () => {
            const existing = [
                { contactId: 'id-a', name: 'Alice' },
                { contactId: 'id-b', name: 'Bob' }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            store.setPrefillContact({
                contactId: 'id-a',
                name: 'Alice'
            } as any);

            await store.deleteContact(navigation);

            const contacts = savedContacts();
            expect(contacts).toHaveLength(1);
            expect(contacts[0].contactId).toBe('id-b');
            expect(store.prefillContact).toBeNull();
        });

        it('removes only the matching contact when contacts only have the old id field', async () => {
            const existing = [
                { id: 'old-a', name: 'Alice' },
                { id: 'old-b', name: 'Bob' },
                { contactId: 'new-c', name: 'Carol' }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            store.setPrefillContact(existing[0] as any);

            await store.deleteContact(navigation);

            expect(savedContacts()).toEqual([
                { id: 'old-b', name: 'Bob' },
                { contactId: 'new-c', name: 'Carol' }
            ]);
        });

        it('removes an old contact passed in as a Contact model', async () => {
            const existing = [
                { id: 'old-a', name: 'Alice' },
                { id: 'old-b', name: 'Bob' },
                { contactId: 'new-c', name: 'Carol' }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            store.setPrefillContact(new Contact(existing[0]));

            await store.deleteContact(navigation);

            expect(savedContacts()).toEqual([
                { id: 'old-b', name: 'Bob' },
                { contactId: 'new-c', name: 'Carol' }
            ]);
        });

        // loadContacts normalizes what it reads, and the list screen
        // passes one of those contacts back to be deleted
        it('removes an old contact as loadContacts returned it', async () => {
            const existing = [
                { id: 'old-a', name: 'Alice' },
                { id: 'old-b', name: 'Bob' }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            await store.loadContacts();
            store.setPrefillContact(store.contacts[0]);

            await store.deleteContact(navigation);

            expect(savedContacts()).toEqual([{ id: 'old-b', name: 'Bob' }]);
        });

        it('removes nothing when the contact has no id at all', async () => {
            const existing = [{ name: 'Alice' }, { id: 'old-b', name: 'Bob' }];
            getItemMock.mockResolvedValue(JSON.stringify(existing));
            store.setPrefillContact({ name: 'Alice' } as any);

            await store.deleteContact(navigation);

            expect(savedContacts()).toEqual(existing);
        });
    });

    describe('updateContact', () => {
        it('replaces only the matching contact when contacts only have the old id field', async () => {
            const existing = [
                { id: 'old-a', name: 'Alice', isFavourite: false },
                { id: 'old-b', name: 'Bob', isFavourite: false }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));

            await store.updateContact({ ...existing[1], isFavourite: true });

            expect(savedContacts()).toEqual([
                { id: 'old-a', name: 'Alice', isFavourite: false },
                { id: 'old-b', name: 'Bob', isFavourite: true }
            ]);
        });

        it('replaces the contact matching contactId', async () => {
            const existing = [
                { contactId: 'id-a', name: 'Alice', isFavourite: false },
                { contactId: 'id-b', name: 'Bob', isFavourite: false }
            ];
            getItemMock.mockResolvedValue(JSON.stringify(existing));

            await store.updateContact({ ...existing[0], isFavourite: true });

            expect(savedContacts()).toEqual([
                { contactId: 'id-a', name: 'Alice', isFavourite: true },
                { contactId: 'id-b', name: 'Bob', isFavourite: false }
            ]);
        });

        it('writes nothing for a contact that is not stored', async () => {
            getItemMock.mockResolvedValue(
                JSON.stringify([{ contactId: 'id-a', name: 'Alice' }])
            );

            await store.updateContact({ name: 'Nostr friend' });

            expect(setItemMock).not.toHaveBeenCalled();
        });
    });

    describe('clearPrefillContact', () => {
        it('nulls out prefillContact', () => {
            store.setPrefillContact({
                contactId: 'id-a',
                name: 'Alice'
            } as any);
            expect(store.prefillContact).not.toBeNull();

            store.clearPrefillContact();

            expect(store.prefillContact).toBeNull();
        });
    });
});
