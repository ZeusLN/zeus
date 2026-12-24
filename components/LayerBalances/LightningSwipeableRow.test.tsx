jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
// the request fetchLnurlParams sends for each hop
const mockFetch = jest.fn();
jest.mock('react-native-blob-util', () => ({
    config: () => ({ fetch: (...args: any[]) => mockFetch(...args) })
}));
// every lookup goes through the redirect-checking fetch, which also sends
// it over Tor when Use Tor is on (covered in LnurlFetchUtils.test.ts)
const mockFetchLnurlUrl = jest.fn();
// the lnurl resolve behind getLnurlParams
const mockFetchLnurlParams = jest.fn();
jest.mock('../../utils/LnurlFetchUtils', () => ({
    ...jest.requireActual('../../utils/LnurlFetchUtils'),
    fetchLnurlUrl: (...args: any[]) => mockFetchLnurlUrl(...args),
    fetchLnurlParams: (...args: any[]) => mockFetchLnurlParams(...args)
}));
jest.mock('../../utils/BackendUtils', () => ({
    supportsCashuWallet: () => false
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#ffffff' }));
jest.mock('../../stores/Stores', () => ({
    modalStore: {},
    nodeInfoStore: {},
    settingsStore: {}
}));
jest.mock('../../stores/SyncStore', () => ({}));
jest.mock('./SwipeableRowAction', () => 'SwipeableRowAction');
jest.mock('./SwipeableRowContainer', () => 'SwipeableRowContainer');

import * as React from 'react';
import { Alert, Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { bech32 } from 'bech32';
import Base64Utils from '../../utils/Base64Utils';
import { settingsStore } from '../../stores/Stores';
import { unsafeLnurlError } from '../../utils/LnurlFetchUtils';
import LightningSwipeableRow from './LightningSwipeableRow';

const mockSettingsStore = settingsStore as {
    enableTor?: boolean;
    settings?: any;
};

const ONION = 'zeuspayzeuspayzeuspayzeuspayzeuspayzeuspayzeuspayzeus.onion';

const asLnurl = (target: string) =>
    bech32.encode(
        'lnurl',
        bech32.toWords(Base64Utils.utf8ToBytes(target)),
        20000
    );

// A locked row pays its destination when tapped
const tapRow = (lightningAddress?: string, lightning?: string) =>
    tapRowWith({ lightningAddress, lightning });

const tapRowWith = async (destination: any) => {
    const navigation = { navigate: jest.fn() };
    await render(
        <LightningSwipeableRow
            {...({
                ...destination,
                locked: true,
                navigation,
                SyncStore: { isSyncing: false }
            } as any)}
        >
            <Text>Pay</Text>
        </LightningSwipeableRow>
    );
    await fireEvent.press(screen.getByText('Pay'));
    // the lookup is started but not awaited by the press handler
    await new Promise(setImmediate);
    return navigation;
};

describe('LightningSwipeableRow payment request', () => {
    // PaymentRequest decodes the request in its route params itself
    it('opens PaymentRequest with the invoice', async () => {
        const navigation = await tapRowWith({ lightning: 'lnbc1invoice' });

        expect(navigation.navigate).toHaveBeenCalledTimes(1);
        expect(navigation.navigate).toHaveBeenCalledWith('PaymentRequest', {
            paymentRequest: 'lnbc1invoice'
        });
    });
});

describe('LightningSwipeableRow Lightning Address lookup', () => {
    beforeEach(() => {
        mockFetchLnurlUrl.mockReset();
        mockFetchLnurlUrl.mockResolvedValue({
            info: () => ({ status: 200 }),
            json: () => ({ callback: 'https://example.com/callback' })
        });
        mockSettingsStore.enableTor = false;
        mockSettingsStore.settings = {};
    });

    it('lowercases an uppercase domain and username', async () => {
        const navigation = await tapRow('SATOSHI@BLINK.SV');

        expect(mockFetchLnurlUrl).toHaveBeenCalledWith(
            'https://blink.sv/.well-known/lnurlp/satoshi'
        );
        expect(navigation.navigate).toHaveBeenCalledWith(
            'LnurlPay',
            expect.objectContaining({ lightningAddress: 'SATOSHI@BLINK.SV' })
        );
    });

    it('keeps the username casing for cryptoqr.net', async () => {
        const username = 'https%3A%2F%2Fpay.cryptoqr.net%2F3458967';

        await tapRow(`${username}@cryptoqr.net`);

        expect(mockFetchLnurlUrl).toHaveBeenCalledWith(
            `https://cryptoqr.net/.well-known/lnurlp/${username}`
        );
    });

    it('looks up an uppercase .onion address through fetchLnurlUrl with Tor on', async () => {
        mockSettingsStore.enableTor = true;

        const navigation = await tapRow(`SATOSHI@${ONION.toUpperCase()}`);

        expect(mockFetchLnurlUrl).toHaveBeenCalledWith(
            `http://${ONION}/.well-known/lnurlp/satoshi`
        );
        expect(navigation.navigate).toHaveBeenCalledWith(
            'LnurlPay',
            expect.anything()
        );
    });

    it('looks up an .onion address through fetchLnurlUrl with Tor off', async () => {
        await tapRow(`satoshi@${ONION}`);

        expect(mockFetchLnurlUrl).toHaveBeenCalledWith(
            `http://${ONION}/.well-known/lnurlp/satoshi`
        );
    });

    it('refuses an address on a private host without fetching it', async () => {
        const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation();

        const navigation = await tapRow('user@192.168.1.1');

        expect(alertSpy).toHaveBeenCalledWith(
            'general.error',
            'utils.lnurl.unsafeLightningAddress',
            expect.anything(),
            expect.anything()
        );
        expect(mockFetchLnurlUrl).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
        alertSpy.mockRestore();
    });

    it('fetches a clearnet domain with an .onion label over https', async () => {
        mockSettingsStore.enableTor = true;

        await tapRow('satoshi@pay.onion.example.com');

        expect(mockFetchLnurlUrl).toHaveBeenCalledWith(
            'https://pay.onion.example.com/.well-known/lnurlp/satoshi'
        );
    });

    describe('lookup failures', () => {
        let alertSpy: jest.SpyInstance;
        beforeEach(() => {
            alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        });
        afterEach(() => alertSpy.mockRestore());

        const alertedMessage = () => alertSpy.mock.calls[0]?.[1];

        it('alerts when the response has no callback', async () => {
            mockFetchLnurlUrl.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({})
            });

            const navigation = await tapRow('satoshi@domain.com');

            expect(alertedMessage()).toBe(
                'utils.handleAnything.lightningAddressError'
            );
            expect(navigation.navigate).not.toHaveBeenCalled();
        });

        it('alerts on a non-200 response', async () => {
            mockFetchLnurlUrl.mockResolvedValue({
                info: () => ({ status: 404 }),
                json: () => ({ callback: 'https://example.com/callback' })
            });

            const navigation = await tapRow('satoshi@domain.com');

            expect(alertedMessage()).toBe(
                'utils.handleAnything.lightningAddressError'
            );
            expect(navigation.navigate).not.toHaveBeenCalled();
        });

        it('alerts when the redirect limit is hit', async () => {
            mockFetchLnurlUrl.mockRejectedValue(
                new Error('utils.lnurl.tooManyRedirects')
            );

            const navigation = await tapRow('satoshi@domain.com');

            expect(alertedMessage()).toBe('utils.lnurl.tooManyRedirects');
            expect(navigation.navigate).not.toHaveBeenCalled();
        });

        it('alerts when a redirect is refused by the host policy', async () => {
            mockFetchLnurlUrl.mockRejectedValue(
                unsafeLnurlError('utils.lnurl.unsafeRedirect')
            );

            const navigation = await tapRow('satoshi@domain.com');

            expect(alertedMessage()).toBe('utils.lnurl.unsafeRedirect');
            expect(navigation.navigate).not.toHaveBeenCalled();
        });

        it('alerts when the request fails', async () => {
            mockFetchLnurlUrl.mockRejectedValue(new Error('network down'));

            const navigation = await tapRow('satoshi@domain.com');

            expect(alertedMessage()).toBe('network down');
            expect(navigation.navigate).not.toHaveBeenCalled();
        });

        it('alerts when an .onion response has no callback with Tor on', async () => {
            mockSettingsStore.enableTor = true;
            mockFetchLnurlUrl.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({})
            });

            const navigation = await tapRow(`satoshi@${ONION}`);

            expect(alertedMessage()).toBe(
                'utils.handleAnything.lightningAddressError'
            );
            expect(navigation.navigate).not.toHaveBeenCalled();
        });

        // the lookup can reject with a non-Error value
        it('falls back to the generic message for a rejection without a message', async () => {
            mockSettingsStore.enableTor = true;
            mockFetchLnurlUrl.mockRejectedValue('socks failure');

            const navigation = await tapRow(`satoshi@${ONION}`);

            expect(alertedMessage()).toBe(
                'utils.handleAnything.lightningAddressError'
            );
            expect(navigation.navigate).not.toHaveBeenCalled();
        });
    });
});

// A BIP21 lightning= lnurl reaches the row without passing through
// handleAnything, so the row's own resolve is the only policy check
describe('LightningSwipeableRow lnurl resolve', () => {
    let alertSpy: jest.SpyInstance;

    beforeEach(() => {
        mockFetchLnurlParams.mockReset();
        alertSpy = jest.spyOn(Alert, 'alert').mockImplementation();
    });

    afterEach(() => alertSpy.mockRestore());

    const expectAlert = (message: string) =>
        expect(alertSpy).toHaveBeenCalledWith(
            'general.error',
            message,
            expect.anything(),
            expect.anything()
        );

    it('opens Receive for a public withdraw', async () => {
        const params = {
            tag: 'withdrawRequest',
            k1: 'k1',
            callback: 'https://example.com/cb'
        };
        mockFetchLnurlParams.mockResolvedValue(params);

        const navigation = await tapRow(
            undefined,
            asLnurl('https://example.com/lnurl')
        );

        expect(navigation.navigate).toHaveBeenCalledWith('Receive', {
            lnurlParams: params
        });
        expect(alertSpy).not.toHaveBeenCalled();
    });

    it('refuses an lnurl on a private host without resolving it', async () => {
        const navigation = await tapRow(
            undefined,
            asLnurl('https://192.168.1.1/lnurl')
        );

        expectAlert('utils.lnurl.unsafeEndpoint');
        expect(mockFetchLnurlParams).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('refuses a withdraw whose callback is on a private host', async () => {
        mockFetchLnurlParams.mockResolvedValue({
            tag: 'withdrawRequest',
            k1: 'k1',
            callback: 'https://10.0.0.1/cb'
        });

        const navigation = await tapRow(
            undefined,
            asLnurl('https://example.com/lnurl')
        );

        expectAlert('utils.lnurl.unsafeCallback');
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    // js-lnurl throws this for a withdraw link with a repeated callback=
    it('shows the generic message, not the raw error, for a malformed link', async () => {
        mockFetchLnurlParams.mockRejectedValue(
            new TypeError('url.split is not a function')
        );

        const navigation = await tapRow(
            undefined,
            asLnurl('https://example.com/lnurl')
        );

        expectAlert('utils.handleAnything.invalidLnurlParams');
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('names the host the LNURL error came from', async () => {
        mockFetchLnurlParams.mockResolvedValue({
            status: 'ERROR',
            reason: 'Claim your refund',
            // js-lnurl's getDomain reads shop.example out of this URL
            domain: 'shop.example',
            url: 'https://other.example\\@shop.example/lnurl'
        });

        await tapRow(undefined, asLnurl('https://example.com/lnurl'));

        expect(alertSpy).toHaveBeenCalledWith(
            'general.error',
            'other.example says: Claim your refund',
            expect.any(Array),
            { cancelable: false }
        );
    });
});

describe('LightningSwipeableRow LNURL errors', () => {
    let alertSpy: jest.SpyInstance;
    beforeEach(() => {
        mockFetch.mockReset();
        // resolve for real, over the mocked request
        mockFetchLnurlParams.mockImplementation(
            jest.requireActual('../../utils/LnurlFetchUtils').fetchLnurlParams
        );
        mockSettingsStore.enableTor = false;
        alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    });
    afterEach(() => alertSpy.mockRestore());

    const alertedMessage = () => alertSpy.mock.calls[0]?.[1];

    // #5060: this error used to end up as an unhandled rejection
    it('alerts on an .onion LNURL error response', async () => {
        const navigation = await tapRowWith({
            // js-lnurl's error responses carry the request URL, which the
            // row names the host from
            lnurlParams: {
                status: 'ERROR',
                domain: ONION,
                url: `http://${ONION}/lnurl`,
                reason: 'unreachable'
            }
        });

        expect(alertedMessage()).toBe(`${ONION} says: unreachable`);
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    // an ERROR next to a tag is still an error, named by the host the
    // request went to, whatever host the callback is on
    it.each([
        ['payRequest', `http://${ONION}/cb`],
        ['payRequest', 'https://pay.example/cb'],
        ['withdrawRequest', `http://${ONION}/cb`],
        ['withdrawRequest', 'https://pay.example/cb']
    ])(
        'alerts an LNURL error with a %s tag and the callback %s',
        async (tag, callback) => {
            mockFetch.mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({
                    status: 'ERROR',
                    reason: 'Claim your refund',
                    tag,
                    callback,
                    k1: 'k1'
                })
            });

            const navigation = await tapRowWith({
                lightning: 'lnurlw://example.com/lnurl'
            });

            expect(alertedMessage()).toBe(
                'example.com says: Claim your refund'
            );
            expect(navigation.navigate).not.toHaveBeenCalled();
        }
    );

    // decode-uri-component's `$\`` / `$'` blowup (#4553). The resolve
    // refuses the query before any request; the row shows the same message
    // handleAnything does, not the raw URIError.
    it('alerts that a LNURL with an undecodable query is invalid', async () => {
        const query = '%24%60x%24%27y'.repeat(100) + '%';

        const navigation = await tapRowWith({
            lightning: `lnurlp://example.com/pay?x=${query}`
        });

        expect(alertedMessage()).toBe(
            'utils.handleAnything.invalidLnurlParams'
        );
        expect(mockFetch).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('keeps the host policy message for a refused LNURL', async () => {
        const navigation = await tapRowWith({
            lightning: 'lnurlp://192.168.1.1/pay'
        });

        expect(alertedMessage()).toBe('utils.lnurl.unsafeEndpoint');
        expect(mockFetch).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('opens LnurlPay for a valid LNURL', async () => {
        mockFetch.mockResolvedValue({
            info: () => ({ status: 200 }),
            json: () => ({
                tag: 'payRequest',
                callback: 'https://example.com/callback',
                metadata: '[]'
            })
        });
        const lightning = 'lnurlp://example.com/pay';

        const navigation = await tapRowWith({ lightning });

        expect(navigation.navigate).toHaveBeenCalledWith(
            'LnurlPay',
            expect.objectContaining({
                lnurlParams: expect.objectContaining({ lnurlText: lightning })
            })
        );
        expect(alertSpy).not.toHaveBeenCalled();
    });
});

describe('LightningSwipeableRow LNURL requests', () => {
    const mountRow = async (lnurlParams?: any) => {
        const ref = React.createRef<any>();
        const navigation = { navigate: jest.fn() };
        await render(
            <LightningSwipeableRow
                {...({
                    ref,
                    lightning: asLnurl('https://example.com/lnurl'),
                    lnurlParams,
                    locked: true,
                    navigation,
                    SyncStore: { isSyncing: false }
                } as any)}
            >
                <Text>Pay</Text>
            </LightningSwipeableRow>
        );
        return { ref, navigation };
    };

    let alertSpy: jest.SpyInstance;
    beforeEach(() => {
        mockFetchLnurlParams.mockReset();
        alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    });
    afterEach(() => alertSpy.mockRestore());

    it('alerts an LNURL error from an onion host named by the request host', async () => {
        // An onion host's error takes the same path as any other host's.
        // Pressing the row would alert a rejection the same way (see LNURL
        // errors), so call the handler directly to check that it resolves
        const { ref, navigation } = await mountRow();

        await expect(
            ref.current.handleLnurlRequest(
                undefined,
                {
                    status: 'ERROR',
                    reason: 'Claim your refund',
                    domain: 'shop.example',
                    url: 'http://abc.onion\\@shop.example/lnurl'
                },
                navigation
            )
        ).resolves.toBeUndefined();
        expect(alertSpy).toHaveBeenCalledWith(
            'general.error',
            'abc.onion says: Claim your refund',
            expect.any(Array),
            { cancelable: false }
        );
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    // the resolve refuses these callbacks too; params handed to the row
    // already resolved are checked here
    it.each(['https:///a.example/cb', 'https://\\a.example/cb'])(
        'refuses a withdraw whose callback %s has no host',
        async (callback) => {
            const { navigation } = await mountRow({
                tag: 'withdrawRequest',
                callback,
                k1: 'k1'
            });
            await fireEvent.press(screen.getByText('Pay'));
            await new Promise(setImmediate);

            expect(mockFetchLnurlParams).not.toHaveBeenCalled();
            expect(navigation.navigate).not.toHaveBeenCalled();
            expect(alertSpy).toHaveBeenCalledWith(
                'general.error',
                'utils.handleAnything.invalidLnurlParams'
            );
        }
    );
});
