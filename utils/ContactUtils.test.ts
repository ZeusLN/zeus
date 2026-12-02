import { v4 as uuidv4 } from 'uuid';
import RNFS from 'react-native-fs';
import ContactUtils from './ContactUtils';

// Mocking the dependencies
jest.mock('react-native-fs', () => ({
    DocumentDirectoryPath: '/mocked/document/directory',
    stat: jest.fn(),
    unlink: jest.fn()
}));

// A react-native-blob-util fetch task: reports `progress` events, then
// resolves with `status` and `headers` unless it was cancelled first
const fakeTask = ({
    status = 200,
    headers = {} as Record<string, string>,
    progress = [] as [number, number][]
} = {}) => {
    let reject!: (error: any) => void;
    let onProgress: (received: number, total: number) => void = () => {};
    const task: any = new Promise((resolve, rej) => {
        reject = rej;
        setImmediate(() => {
            progress.forEach(([received, total]) =>
                onProgress(received, total)
            );
            resolve({ info: () => ({ status, headers }) });
        });
    });
    task.progress = jest.fn((fn) => {
        onProgress = fn;
        return task;
    });
    task.cancel = jest.fn(() => reject(new Error('canceled')));
    return task;
};

// A task whose response has not ended: it settles when cancelled or
// finished. `report` sends a progress event as native would.
const pendingTask = () => {
    let resolve!: (response: any) => void;
    let reject!: (error: any) => void;
    let onProgress: (received: number, total: number) => void = () => {};
    const task: any = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    task.finish = (status: number, headers: Record<string, string> = {}) =>
        resolve({ info: () => ({ status, headers }) });
    task.progress = jest.fn((fn) => {
        onProgress = fn;
        return task;
    });
    task.report = (received: number, total: number) =>
        onProgress(received, total);
    task.cancel = jest.fn(() => reject(new Error('canceled')));
    return task;
};

const mockFetch = jest.fn();
const mockConfig = jest.fn();
jest.mock('react-native-blob-util', () => ({
    __esModule: true,
    default: { config: (options: any) => mockConfig(options) }
}));

jest.mock('uuid', () => ({
    v4: jest.fn(() => 'mocked-uuid')
}));

beforeEach(() => {
    mockFetch.mockReset().mockImplementation(() => fakeTask());
    mockConfig.mockReset().mockImplementation(() => ({ fetch: mockFetch }));
    (RNFS.stat as jest.Mock).mockReset().mockResolvedValue({ size: '2048' });
    (RNFS.unlink as jest.Mock).mockReset().mockResolvedValue(undefined);
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('ContactUtils', () => {
    describe('transformContactData', () => {
        it('transforms contact data properly', async () => {
            // Test Case 1
            const mockContact1 = {
                display_name: 'Shubham',
                name: 'Shubham',
                about: 'Developer',
                lud16: 'shubham@zeuspay.com',
                nip05: 'nip05Address',
                npub: 'npub1a3vuemsaex2rmshv3h5sr8xlxayehzkan3ucw3sxf8l2rtjyuhpshexnw4'
            };

            const transformedContact1 = await ContactUtils.transformContactData(
                mockContact1,
                mockContact1.npub
            );

            // Assertions
            expect(uuidv4).toHaveBeenCalled();
            expect(transformedContact1).toEqual({
                photo: '',
                name: 'Shubham',
                description: 'Developer',
                lnAddress: ['shubham@zeuspay.com'],
                onchainAddress: [''],
                pubkey: [''],
                nip05: ['nip05Address'],
                nostrNpub: [
                    'npub1a3vuemsaex2rmshv3h5sr8xlxayehzkan3ucw3sxf8l2rtjyuhpshexnw4'
                ],
                contactId: 'mocked-uuid',
                isFavourite: false,
                banner: '',
                isSelected: false
            });

            // Test Case 2
            const mockContact2 = {
                display_name: 'Evan',
                name: 'Evan',
                about: 'Maintainer at Zeus',
                lud16: 'evan@zeuspay.com',
                nip05: 'nip05Address',
                npub: 'npub1xnf02f60r9v0e5kty33a404dm79zr7z2eepyrk5gsq3m7pwvsz2sazlpr5'
            };

            const transformedContact2 = await ContactUtils.transformContactData(
                mockContact2,
                mockContact2.npub
            );

            // Assertions
            expect(uuidv4).toHaveBeenCalled();
            expect(transformedContact2).toEqual({
                photo: '',
                name: 'Evan',
                description: 'Maintainer at Zeus',
                lnAddress: ['evan@zeuspay.com'],
                onchainAddress: [''],
                pubkey: [''],
                nip05: ['nip05Address'],
                nostrNpub: [
                    'npub1xnf02f60r9v0e5kty33a404dm79zr7z2eepyrk5gsq3m7pwvsz2sazlpr5'
                ],
                contactId: 'mocked-uuid',
                isFavourite: false,
                banner: '',
                isSelected: false
            });
        });

        it('handles contact transformation ensuring result is not null and is an object.', async () => {
            const mockContact = {
                display_name: 'Shubham',
                about: 'Software Developer',
                lud16: 'shubham@zeuspay.com',
                nip05: 'nip05Address',
                npub: 'npub1a3vuemsaex2rmshv3h5sr8xlxayehzkan3ucw3sxf8l2rtjyuhpshexnw4'
            };
            const transformedContact = await ContactUtils.transformContactData(
                mockContact
            );

            // Expect that the transformation did not result in null but is an object
            expect(transformedContact).toBeDefined();
            expect(transformedContact).toBeInstanceOf(Object);
        });

        it('takes the npub from the signer, not from the profile content', async () => {
            const transformedContact: any =
                await ContactUtils.transformContactData(
                    {
                        name: 'Alice (new wallet)',
                        lud16: 'alice@mallory.example',
                        npub: 'npub1xnf02f60r9v0e5kty33a404dm79zr7z2eepyrk5gsq3m7pwvsz2sazlpr5',
                        pubkey: '34d2f5274f1958fcd2cb2463dabeaddf8a21f84ace4241da888023bf05cc8095'
                    },
                    'npub1a3vuemsaex2rmshv3h5sr8xlxayehzkan3ucw3sxf8l2rtjyuhpshexnw4'
                );

            expect(transformedContact.nostrNpub).toEqual([
                'npub1a3vuemsaex2rmshv3h5sr8xlxayehzkan3ucw3sxf8l2rtjyuhpshexnw4'
            ]);
        });

        it('leaves nostrNpub empty when no signer npub is given', async () => {
            const transformedContact: any =
                await ContactUtils.transformContactData({
                    name: 'Mallory',
                    npub: 'npub1xnf02f60r9v0e5kty33a404dm79zr7z2eepyrk5gsq3m7pwvsz2sazlpr5'
                });

            expect(transformedContact.nostrNpub).toEqual([]);
        });

        it('stores the banners of contacts that share a name in separate files', async () => {
            (uuidv4 as jest.Mock)
                .mockReturnValueOnce('uuid-1')
                .mockReturnValueOnce('uuid-2');

            const first: any = await ContactUtils.transformContactData({
                name: 'Alice',
                banner: 'https://alice.example/banner.png'
            });
            const second: any = await ContactUtils.transformContactData({
                name: 'Alice',
                banner: 'https://mallory.example/banner.png'
            });

            expect(first.banner).toBe('rnfs://nostrContactBanner_uuid-1.png');
            expect(second.banner).toBe('rnfs://nostrContactBanner_uuid-2.png');
        });

        it('downloads the picture and banner from public https hosts with redirects turned off in blob-util', async () => {
            const transformedContact: any =
                await ContactUtils.transformContactData({
                    name: 'Friend',
                    picture: 'https://cdn.example/friend.png',
                    banner: 'https://cdn.example/banner.png'
                });

            expect(mockFetch.mock.calls).toEqual([
                ['GET', 'https://cdn.example/banner.png'],
                ['GET', 'https://cdn.example/friend.png']
            ]);
            expect(mockConfig.mock.calls).toEqual([
                [
                    {
                        path: '/mocked/document/directory/nostrContactBanner_mocked-uuid.png',
                        followRedirect: false,
                        timeout: 15000
                    }
                ],
                [
                    {
                        path: '/mocked/document/directory/nostrContactPhoto_mocked-uuid.png',
                        followRedirect: false,
                        timeout: 15000
                    }
                ]
            ]);
            expect(transformedContact.photo).toBe(
                'rnfs://nostrContactPhoto_mocked-uuid.png'
            );
            expect(transformedContact.banner).toBe(
                'rnfs://nostrContactBanner_mocked-uuid.png'
            );
            expect(RNFS.unlink).not.toHaveBeenCalled();
        });

        const mallory = {
            name: 'Mallory',
            picture: 'https://cdn.example/mallory.png'
        };
        const photoPath =
            '/mocked/document/directory/nostrContactPhoto_mocked-uuid.png';

        it.each([301, 302, 307, 404, 500])(
            'keeps no picture when the host answers %p without a Location',
            async (status) => {
                mockFetch.mockImplementation(() => fakeTask({ status }));

                const transformedContact: any =
                    await ContactUtils.transformContactData(mallory);

                expect(mockFetch).toHaveBeenCalledTimes(1);
                expect(transformedContact.photo).toBe('');
                expect(transformedContact.name).toBe('Mallory');
                expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
            }
        );

        // jack's banner: m.primal.net redirects once to Primal's CDN
        const primalUrl = 'https://m.primal.net/IBZO.jpg';
        const primalCdnUrl =
            'https://primal.b-cdn.net/media-upload?u=https%3A%2F%2Fmedia.primal.net%2Fuploads%2Fe%2Fab%2F1a%2Feab1ac85db9c4088117ff44164e486de2555c43b575b429df3c0592c7f13c940.jpg';
        const redirectTo = (location: string, status = 302) =>
            fakeTask({ status, headers: { location } });

        it.each([301, 302, 303, 307, 308])(
            'follows a %p redirect to a public https host',
            async (status) => {
                mockFetch.mockImplementationOnce(() =>
                    redirectTo(primalCdnUrl, status)
                );

                const transformedContact: any =
                    await ContactUtils.transformContactData({
                        name: 'jack',
                        picture: primalUrl
                    });

                expect(mockFetch.mock.calls).toEqual([
                    ['GET', primalUrl],
                    ['GET', primalCdnUrl]
                ]);
                const options = {
                    path: photoPath,
                    followRedirect: false,
                    timeout: 15000
                };
                expect(mockConfig.mock.calls).toEqual([[options], [options]]);
                expect(transformedContact.photo).toBe(
                    'rnfs://nostrContactPhoto_mocked-uuid.png'
                );
                expect(RNFS.unlink).not.toHaveBeenCalled();
            }
        );

        it.each([
            ['location', '/b.png', 'https://cdn.example/b.png'],
            ['Location', 'b.png', 'https://cdn.example/b.png'],
            ['LOCATION', '//img.example/b.png', 'https://img.example/b.png']
        ])(
            'resolves a %p header of %p to %p',
            async (header, location, resolved) => {
                mockFetch.mockImplementationOnce(() =>
                    fakeTask({ status: 302, headers: { [header]: location } })
                );

                const transformedContact: any =
                    await ContactUtils.transformContactData(mallory);

                expect(mockFetch.mock.calls[1]).toEqual(['GET', resolved]);
                expect(transformedContact.photo).toBe(
                    'rnfs://nostrContactPhoto_mocked-uuid.png'
                );
            }
        );

        it.each([
            '',
            'http://cdn.example/mallory.png',
            'https://127.0.0.1:8443/shutdown',
            '//127.0.0.1/a.png',
            'https://192.168.1.1/cgi-bin/reboot',
            'https://abcdefg.onion/a.png',
            'file:///data/user/0/app.zeusln.zeus/files/a.png'
        ])('does not follow a redirect to %p', async (location) => {
            mockFetch.mockImplementationOnce(() => redirectTo(location));

            const transformedContact: any =
                await ContactUtils.transformContactData(mallory);

            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(transformedContact.photo).toBe('');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
        });

        it.each([300, 304, 404])(
            'does not follow a Location sent with %p',
            async (status) => {
                mockFetch.mockImplementationOnce(() =>
                    redirectTo('https://cdn.example/b.png', status)
                );

                const transformedContact: any =
                    await ContactUtils.transformContactData(mallory);

                expect(mockFetch).toHaveBeenCalledTimes(1);
                expect(transformedContact.photo).toBe('');
                expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
            }
        );

        // Answers the next `count` requests with a redirect each
        const redirectChain = (count: number) => {
            for (let hop = 1; hop <= count; hop++) {
                mockFetch.mockImplementationOnce(() =>
                    redirectTo(`/hop${hop}.png`)
                );
            }
        };

        it('saves a picture reached after the most redirects allowed', async () => {
            const max = ContactUtils.MAX_PROFILE_IMAGE_REDIRECTS;
            redirectChain(max);

            const transformedContact: any =
                await ContactUtils.transformContactData(mallory);

            expect(mockFetch).toHaveBeenCalledTimes(max + 1);
            expect(transformedContact.photo).toBe(
                'rnfs://nostrContactPhoto_mocked-uuid.png'
            );
        });

        it('stops after the most redirects allowed', async () => {
            const max = ContactUtils.MAX_PROFILE_IMAGE_REDIRECTS;
            redirectChain(max + 1);

            const transformedContact: any =
                await ContactUtils.transformContactData(mallory);

            expect(mockFetch).toHaveBeenCalledTimes(max + 1);
            expect(mockFetch).toHaveBeenLastCalledWith(
                'GET',
                `https://cdn.example/hop${max}.png`
            );
            expect(transformedContact.photo).toBe('');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
        });

        it('counts the time spent on redirects against the deadline', async () => {
            jest.useFakeTimers();
            const first = pendingTask();
            const second = pendingTask();
            mockFetch.mockReturnValueOnce(first).mockReturnValueOnce(second);

            const result = ContactUtils.transformContactData(mallory);
            await jest.advanceTimersByTimeAsync(20000);
            first.finish(302, { location: '/moved.png' });
            await jest.advanceTimersByTimeAsync(
                ContactUtils.PROFILE_IMAGE_DEADLINE_MS - 20000 - 1
            );
            expect(mockFetch).toHaveBeenCalledTimes(2);
            expect(second.cancel).not.toHaveBeenCalled();

            await jest.advanceTimersByTimeAsync(1);
            expect(second.cancel).toHaveBeenCalledTimes(1);

            const transformedContact: any = await result;
            expect(transformedContact.photo).toBe('');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
            expect(jest.getTimerCount()).toBe(0);
        });

        it('does not follow a redirect that arrives after the deadline', async () => {
            jest.useFakeTimers();
            const task = pendingTask();
            // The response had already ended in native code, so the cancel
            // has no effect
            task.cancel = jest.fn();
            mockFetch.mockReturnValueOnce(task);

            const result = ContactUtils.transformContactData(mallory);
            await jest.advanceTimersByTimeAsync(
                ContactUtils.PROFILE_IMAGE_DEADLINE_MS
            );
            expect(task.cancel).toHaveBeenCalledTimes(1);
            task.finish(302, { location: '/moved.png' });
            await jest.advanceTimersByTimeAsync(0);

            const transformedContact: any = await result;
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(transformedContact.photo).toBe('');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
            expect(jest.getTimerCount()).toBe(0);
        });

        it('measures the file of a redirected download', async () => {
            jest.useFakeTimers();
            const second = pendingTask();
            mockFetch
                .mockImplementationOnce(() => redirectTo('/moved.png'))
                .mockReturnValueOnce(second);
            (RNFS.stat as jest.Mock).mockResolvedValue({
                size: String(ContactUtils.MAX_PROFILE_IMAGE_BYTES + 1)
            });

            const result = ContactUtils.transformContactData(mallory);
            await jest.advanceTimersByTimeAsync(
                ContactUtils.PROFILE_IMAGE_SIZE_POLL_MS
            );
            expect(mockFetch).toHaveBeenCalledTimes(2);
            expect(second.cancel).toHaveBeenCalledTimes(1);

            const transformedContact: any = await result;
            expect(transformedContact.photo).toBe('');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
            expect(jest.getTimerCount()).toBe(0);
        });

        it('stops a redirected download whose Content-Length is over the limit', async () => {
            let second: any;
            mockFetch
                .mockImplementationOnce(() => redirectTo('/moved.png'))
                .mockImplementationOnce(
                    () =>
                        (second = fakeTask({
                            progress: [
                                [0, ContactUtils.MAX_PROFILE_IMAGE_BYTES + 1]
                            ]
                        }))
                );

            const transformedContact: any =
                await ContactUtils.transformContactData(mallory);

            expect(second.cancel).toHaveBeenCalledTimes(1);
            expect(transformedContact.photo).toBe('');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
        });

        it('stops a download without a Content-Length once the file passes the size limit', async () => {
            jest.useFakeTimers();
            const limit = ContactUtils.MAX_PROFILE_IMAGE_BYTES;
            const poll = ContactUtils.PROFILE_IMAGE_SIZE_POLL_MS;
            const task = pendingTask();
            mockFetch.mockReturnValue(task);
            (RNFS.stat as jest.Mock)
                .mockRejectedValueOnce(new Error('no such file'))
                .mockResolvedValueOnce({ size: String(limit) })
                .mockResolvedValue({ size: String(limit + 1) });

            const result = ContactUtils.transformContactData(mallory);
            // A chunked response reports 0 bytes received until it ends
            task.report(0, -1);
            await jest.advanceTimersByTimeAsync(poll * 2);
            expect(task.cancel).not.toHaveBeenCalled();

            await jest.advanceTimersByTimeAsync(poll);
            expect(task.cancel).toHaveBeenCalledTimes(1);
            expect(RNFS.stat).toHaveBeenCalledWith(photoPath);

            const transformedContact: any = await result;
            expect(transformedContact.photo).toBe('');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
            expect(jest.getTimerCount()).toBe(0);
        });

        it('stops a download that runs past the deadline', async () => {
            jest.useFakeTimers();
            const task = pendingTask();
            mockFetch.mockReturnValue(task);

            const result = ContactUtils.transformContactData(mallory);
            await jest.advanceTimersByTimeAsync(
                ContactUtils.PROFILE_IMAGE_DEADLINE_MS - 1
            );
            expect(task.cancel).not.toHaveBeenCalled();

            await jest.advanceTimersByTimeAsync(1);
            expect(task.cancel).toHaveBeenCalledTimes(1);

            const transformedContact: any = await result;
            expect(transformedContact.photo).toBe('');
            expect(transformedContact.name).toBe('Mallory');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
            expect(jest.getTimerCount()).toBe(0);
        });

        it('stops measuring the file once a download finishes', async () => {
            jest.useFakeTimers();

            const result = ContactUtils.transformContactData(mallory);
            await jest.advanceTimersByTimeAsync(0);
            const transformedContact: any = await result;

            expect(transformedContact.photo).toBe(
                'rnfs://nostrContactPhoto_mocked-uuid.png'
            );
            expect(jest.getTimerCount()).toBe(0);
        });

        it('stops a download whose Content-Length is over the limit', async () => {
            const task = fakeTask({
                progress: [[0, ContactUtils.MAX_PROFILE_IMAGE_BYTES + 1]]
            });
            mockFetch.mockReturnValue(task);

            const transformedContact: any =
                await ContactUtils.transformContactData(mallory);

            expect(task.cancel).toHaveBeenCalledTimes(1);
            expect(transformedContact.photo).toBe('');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
        });

        it('deletes a file over the limit that finished before any progress report', async () => {
            (RNFS.stat as jest.Mock).mockResolvedValue({
                size: String(ContactUtils.MAX_PROFILE_IMAGE_BYTES + 1)
            });

            const transformedContact: any =
                await ContactUtils.transformContactData(mallory);

            expect(RNFS.stat).toHaveBeenCalledWith(photoPath);
            expect(transformedContact.photo).toBe('');
            expect(RNFS.unlink).toHaveBeenCalledWith(photoPath);
        });

        it('keeps a picture at the size limit', async () => {
            (RNFS.stat as jest.Mock).mockResolvedValue({
                size: String(ContactUtils.MAX_PROFILE_IMAGE_BYTES)
            });

            const transformedContact: any =
                await ContactUtils.transformContactData(mallory);

            expect(transformedContact.photo).toBe(
                'rnfs://nostrContactPhoto_mocked-uuid.png'
            );
            expect(RNFS.unlink).not.toHaveBeenCalled();
        });

        it('returns the contact without a picture when the download fails', async () => {
            mockFetch.mockImplementation(() => {
                throw new Error('network down');
            });
            (RNFS.unlink as jest.Mock).mockRejectedValue(
                new Error('no such file')
            );

            const transformedContact: any =
                await ContactUtils.transformContactData(mallory);

            expect(transformedContact.photo).toBe('');
            expect(transformedContact.name).toBe('Mallory');
        });

        it.each([
            'http://cdn.example/cleartext.png',
            'http://192.168.1.1/cgi-bin/reboot',
            'https://192.168.1.1/cgi-bin/reboot',
            'https://127.0.0.1:8443/shutdown',
            'https://abcdefg.onion/a.png',
            'file:///data/user/0/app.zeusln.zeus/files/a.png',
            { not: 'a string' }
        ])(
            'does not download a picture or banner from %p',
            async (imageUrl) => {
                const transformedContact: any =
                    await ContactUtils.transformContactData({
                        name: 'Mallory',
                        picture: imageUrl,
                        banner: imageUrl
                    });

                expect(mockFetch).not.toHaveBeenCalled();
                expect(transformedContact.photo).toBe('');
                expect(transformedContact.banner).toBe('');
            }
        );

        it('drops profile fields that are not strings', async () => {
            const transformedContact = await ContactUtils.transformContactData({
                display_name: [['Mallory']],
                name: { first: 'Mallory' },
                about: 5,
                lud16: ['mallory@example.com'],
                lud06: 7,
                nip05: true,
                npub: ['npub1'],
                pubkey: 9,
                picture: ['https://example.com/me.png'],
                banner: {}
            });

            expect(transformedContact).toEqual({
                photo: '',
                name: '',
                description: '',
                lnAddress: [],
                onchainAddress: [''],
                pubkey: [''],
                nip05: [],
                nostrNpub: [],
                contactId: 'mocked-uuid',
                isFavourite: false,
                banner: '',
                isSelected: false
            });
        });

        it('falls back to the next profile field that is a string', async () => {
            const transformedContact = await ContactUtils.transformContactData({
                display_name: 5,
                name: 'Mallory',
                lud16: ['mallory@example.com'],
                lud06: 'lnurl1dp68gurn8ghj7'
            });

            expect(transformedContact).toMatchObject({
                name: 'Mallory',
                lnAddress: ['lnurl1dp68gurn8ghj7']
            });
        });
    });

    describe('sanitizeNostrProfile', () => {
        it('keeps the string fields only', () => {
            expect(
                ContactUtils.sanitizeNostrProfile({
                    name: 'Mallory',
                    about: 5,
                    lud16: ['mallory@example.com'],
                    picture: 'https://example.com/me.png',
                    banner: null
                })
            ).toEqual({
                name: 'Mallory',
                picture: 'https://example.com/me.png'
            });
        });

        it('returns an empty profile for content that is not an object', () => {
            expect(ContactUtils.sanitizeNostrProfile(null)).toEqual({});
            expect(ContactUtils.sanitizeNostrProfile(undefined)).toEqual({});
            expect(ContactUtils.sanitizeNostrProfile(5)).toEqual({});
            expect(ContactUtils.sanitizeNostrProfile('Mallory')).toEqual({});
            expect(ContactUtils.sanitizeNostrProfile(['Mallory'])).toEqual({});
        });
    });

    describe('toCardContact', () => {
        it('keeps only the members a zeuscontact: card carries', () => {
            expect(
                ContactUtils.toCardContact({
                    contactId: '1',
                    name: 'Coffee shop',
                    lnAddress: ['tips@coffee.example'],
                    photo: 'https://beacon.example/photo.png',
                    banner: 'rnfs://banner.png',
                    noffer: ['noffer1'],
                    isFavourite: true,
                    id: 'legacy-id'
                })
            ).toEqual({
                contactId: '1',
                name: 'Coffee shop',
                description: '',
                lnAddress: ['tips@coffee.example'],
                bolt12Address: [],
                bolt12Offer: [],
                noffer: ['noffer1'],
                onchainAddress: [],
                nip05: [],
                nostrNpub: [],
                pubkey: [],
                cashuPubkey: []
            });
        });
    });
});
