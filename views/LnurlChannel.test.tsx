import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// mobx-react's main entry needs react-dom; the stores arrive as props here
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../components/Header', () => () => null);
// the props of the last rendered Button, so a test can call its onPress
// twice before React re-renders
const mockButton: { props?: any } = {};
jest.mock('../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return (props: any) => {
        mockButton.props = props;
        const { title, onPress, disabled } = props;
        return (
            <Pressable role="button" onPress={onPress} disabled={disabled}>
                <Text>{title}</Text>
            </Pressable>
        );
    };
});
jest.mock('../components/LoadingIndicator', () => () => null);
jest.mock('../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        SuccessMessage: ({ message }: any) => <Text>{message}</Text>,
        ErrorMessage: ({ message }: any) => <Text>{message}</Text>
    };
});
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: jest.fn((key: string) => `theme:${key}`)
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/BackendUtils', () => ({
    connectPeer: jest.fn()
}));
jest.mock('../utils/LnurlFetchUtils', () => ({
    fetchLnurlUrl: jest.fn()
}));

import { fetchLnurlUrl } from '../utils/LnurlFetchUtils';
import BackendUtils from '../utils/BackendUtils';
import LnurlChannel from './LnurlChannel';

const PUBKEY =
    '03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f';
const lnurlParams = {
    domain: 'lnurl.example.com',
    k1: 'abc123',
    callback: 'https://lnurl.example.com/channel',
    uri: `${PUBKEY}@3.33.236.230:9735`
};

const connectPeer = BackendUtils.connectPeer as jest.Mock;
const lnurlFetch = fetchLnurlUrl as jest.Mock;

const viewFor = (params: any) => (
    <LnurlChannel
        navigation={{} as any}
        route={{ params: { lnurlParams: params } } as any}
        NodeInfoStore={{ nodeInfo: { getPubkey: 'localpubkey' } } as any}
    />
);

const renderView = (params: any = lnurlParams) => render(viewFor(params));

const connectButton = () =>
    screen.getByRole('button', { name: 'views.LnurlChannel.connect' });

const pressConnect = () => fireEvent.press(connectButton());

// Lets the act() inside an unawaited fireEvent finish. Another act() here
// would overlap it.
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const callbackQuery = () => {
    const [url] = lnurlFetch.mock.calls[0];
    return new URL(url).searchParams;
};

const jsonResponse = (body: any, status = 200) => ({
    info: () => ({ status }),
    text: () => JSON.stringify(body),
    json: () => body
});

describe('LnurlChannel', () => {
    beforeEach(() => {
        connectPeer.mockReset().mockResolvedValue(undefined);
        lnurlFetch
            .mockReset()
            .mockResolvedValue(jsonResponse({ status: 'OK' }));
        jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('enables Connect when the peer is already connected', async () => {
        (BackendUtils.connectPeer as jest.Mock).mockRejectedValueOnce(
            new Error('already connected to peer')
        );
        await renderView();
        expect(connectButton()).toBeEnabled();
        await fireEvent.press(connectButton());
        expect(fetchLnurlUrl).toHaveBeenCalledTimes(1);
    });

    it('renders the themed Switch for the announced toggle, off', async () => {
        await renderView();
        const toggle = screen.getByRole('switch');
        expect(toggle).not.toBeChecked();
        expect(toggle).toHaveProp('thumbTintColor', 'theme:disabled');
        expect(toggle).toHaveProp('tintColor', 'theme:disabled');
        expect(toggle).toHaveProp('onTintColor', 'theme:highlight');
    });

    it('names the host the callback is sent to', async () => {
        await renderView({
            ...lnurlParams,
            // what js-lnurl's getDomain makes of this callback
            domain: 'lnurl.example.com',
            callback: 'https://other.example\\@lnurl.example.com/channel'
        });

        expect(screen.getByText('other.example')).toBeOnTheScreen();
        expect(screen.queryByText('lnurl.example.com')).toBeNull();

        await pressConnect();
        const [url] = lnurlFetch.mock.calls[0];
        expect(new URL(url).hostname).toBe('other.example');
    });

    it('requests a private channel by default', async () => {
        await renderView();
        await pressConnect();
        expect(callbackQuery().get('private')).toBe('1');
        expect(callbackQuery().get('k1')).toBe('abc123');
        expect(callbackQuery().get('remoteid')).toBe('localpubkey');
    });

    it('requests an announced channel after the toggle is switched on', async () => {
        await renderView();
        await fireEvent(screen.getByRole('switch'), 'change', {
            nativeEvent: { value: true }
        });
        expect(screen.getByRole('switch')).toBeChecked();
        expect(screen.getByRole('switch')).toHaveProp(
            'thumbTintColor',
            'theme:highlight'
        );

        await pressConnect();
        expect(callbackQuery().get('private')).toBe('0');
    });

    describe('Connect', () => {
        it('does not contact the peer until Connect is pressed', async () => {
            await renderView();
            expect(connectPeer).not.toHaveBeenCalled();
            expect(lnurlFetch).not.toHaveBeenCalled();
            expect(connectButton()).toBeEnabled();
        });

        it('connects without persisting, sends the callback, then persists the peer', async () => {
            await renderView();
            await pressConnect();

            expect(connectPeer.mock.calls).toEqual([
                [
                    {
                        addr: { pubkey: PUBKEY, host: '3.33.236.230:9735' },
                        perm: false
                    }
                ],
                [
                    {
                        addr: { pubkey: PUBKEY, host: '3.33.236.230:9735' },
                        perm: true
                    }
                ]
            ]);
            expect(lnurlFetch).toHaveBeenCalledTimes(1);
            expect(
                screen.getByText('views.LnurlChannel.success')
            ).toBeOnTheScreen();
            // the request succeeded, so Connect stays disabled
            expect(connectButton()).toBeDisabled();
        });

        it('keeps Connect disabled and sends nothing while the connect is pending', async () => {
            let connected!: () => void;
            connectPeer.mockReturnValueOnce(
                new Promise<void>((resolve) => {
                    connected = resolve;
                })
            );
            await renderView();
            // fireEvent waits for the press handler, which waits on the
            // connect, so the press is not awaited until it is released
            const press = pressConnect();
            await tick();

            expect(connectButton()).toBeDisabled();
            await fireEvent.press(connectButton());
            expect(connectPeer).toHaveBeenCalledTimes(1);
            expect(lnurlFetch).not.toHaveBeenCalled();

            connected();
            await press;
            expect(lnurlFetch).toHaveBeenCalledTimes(1);
        });

        it('treats an already-connected error as a successful connect', async () => {
            connectPeer.mockRejectedValueOnce(
                new Error('already connected to peer')
            );
            await renderView();
            await pressConnect();

            expect(lnurlFetch).toHaveBeenCalledTimes(1);
        });

        it('does not treat an unrelated "already" connect error as connected', async () => {
            connectPeer.mockRejectedValueOnce(
                new Error('connection already in progress')
            );
            await renderView();
            await pressConnect();

            expect(lnurlFetch).not.toHaveBeenCalled();
            expect(connectPeer).toHaveBeenCalledTimes(1);
            expect(
                screen.getByText('Error: connection already in progress')
            ).toBeOnTheScreen();
            expect(connectButton()).toBeEnabled();
        });

        it('stops on a connect error, shows it and re-enables the button', async () => {
            connectPeer.mockRejectedValueOnce(new Error('connection refused'));
            await renderView();
            await pressConnect();

            expect(lnurlFetch).not.toHaveBeenCalled();
            expect(connectPeer).toHaveBeenCalledTimes(1);
            expect(
                screen.getByText('Error: connection refused')
            ).toBeOnTheScreen();
            expect(connectButton()).toBeEnabled();
        });

        it('retries after a failed connect when Connect is pressed again', async () => {
            connectPeer.mockRejectedValueOnce(new Error('connection refused'));
            await renderView();
            await pressConnect();
            await pressConnect();

            expect(connectPeer.mock.calls.map(([args]) => args.perm)).toEqual([
                false,
                false,
                true
            ]);
            expect(lnurlFetch).toHaveBeenCalledTimes(1);
            expect(
                screen.getByText('views.LnurlChannel.success')
            ).toBeOnTheScreen();
        });

        it('ignores a second press that lands before the first commits', async () => {
            await renderView();
            const { onPress } = mockButton.props;
            // both presses run before the loading update that disables
            // the button is rendered
            await act(() => Promise.all([onPress(), onPress()]));

            expect(connectPeer.mock.calls.map(([args]) => args.perm)).toEqual([
                false,
                true
            ]);
            expect(lnurlFetch).toHaveBeenCalledTimes(1);
        });

        it('shows an unexpected error and re-enables the button', async () => {
            // what BackendUtils.call returns on a backend without connectPeer
            connectPeer.mockReturnValueOnce(false);
            await renderView();
            await pressConnect();

            expect(screen.getByText(/^TypeError: /)).toBeOnTheScreen();
            expect(lnurlFetch).not.toHaveBeenCalled();
            expect(connectButton()).toBeEnabled();
        });

        it('shows success when persisting the peer fails after the request was accepted', async () => {
            connectPeer
                .mockResolvedValueOnce(undefined)
                .mockRejectedValueOnce(new Error('already connected to peer'));
            await renderView();
            await pressConnect();

            expect(connectPeer).toHaveBeenCalledTimes(2);
            expect(
                screen.getByText('views.LnurlChannel.success')
            ).toBeOnTheScreen();
            expect(screen.queryByText(/already connected/)).toBeNull();
            expect(connectButton()).toBeDisabled();
        });

        it('does not persist the peer when the service rejects the callback', async () => {
            lnurlFetch.mockResolvedValueOnce(
                jsonResponse({ status: 'ERROR', reason: 'no' })
            );
            await renderView();
            await pressConnect();

            expect(connectPeer).toHaveBeenCalledTimes(1);
            expect(Alert.alert).toHaveBeenCalled();
            expect(connectButton()).toBeEnabled();
        });

        it('rejects a non-2xx JSON response without status ERROR and allows retry', async () => {
            lnurlFetch.mockResolvedValueOnce(
                jsonResponse({ error: 'unavailable' }, 503)
            );
            await renderView();
            await pressConnect();

            expect(connectPeer).toHaveBeenCalledTimes(1);
            expect(screen.queryByText('views.LnurlChannel.success')).toBeNull();
            expect(screen.getByText('unavailable')).toBeOnTheScreen();
            expect(Alert.alert).toHaveBeenCalledWith(
                '[error] lnurl.example.com says:',
                'unavailable',
                expect.anything(),
                expect.anything()
            );
            expect(connectButton()).toBeEnabled();

            await pressConnect();
            expect(connectPeer.mock.calls.map(([args]) => args.perm)).toEqual([
                false,
                false,
                true
            ]);
            expect(
                screen.getByText('views.LnurlChannel.success')
            ).toBeOnTheScreen();
            expect(connectButton()).toBeDisabled();
        });

        it('rejects a non-2xx response even when the JSON body has status OK', async () => {
            lnurlFetch.mockResolvedValueOnce(
                jsonResponse({ status: 'OK' }, 503)
            );
            await renderView();
            await pressConnect();

            expect(connectPeer).toHaveBeenCalledTimes(1);
            expect(screen.queryByText('views.LnurlChannel.success')).toBeNull();
            expect(screen.getByText('HTTP 503')).toBeOnTheScreen();
            expect(Alert.alert).toHaveBeenCalledWith(
                '[error] lnurl.example.com says:',
                'HTTP 503',
                expect.anything(),
                expect.anything()
            );
            expect(connectButton()).toBeEnabled();
        });

        it('rejects a 2xx JSON response without status OK', async () => {
            lnurlFetch.mockResolvedValueOnce(jsonResponse({}));
            await renderView();
            await pressConnect();

            expect(connectPeer).toHaveBeenCalledTimes(1);
            expect(screen.queryByText('views.LnurlChannel.success')).toBeNull();
            expect(
                screen.getByText('error.unexpectedResponse')
            ).toBeOnTheScreen();
            expect(Alert.alert).toHaveBeenCalledWith(
                '[error] lnurl.example.com says:',
                'error.unexpectedResponse',
                expect.anything(),
                expect.anything()
            );
            expect(connectButton()).toBeEnabled();
        });

        it('rejects a 2xx null JSON response', async () => {
            lnurlFetch.mockResolvedValueOnce(jsonResponse(null));
            await renderView();
            await pressConnect();

            expect(connectPeer).toHaveBeenCalledTimes(1);
            expect(
                screen.getByText('error.unexpectedResponse')
            ).toBeOnTheScreen();
            expect(Alert.alert).toHaveBeenCalledWith(
                '[error] lnurl.example.com says:',
                'error.unexpectedResponse',
                expect.anything(),
                expect.anything()
            );
            expect(connectButton()).toBeEnabled();
        });

        it('falls back to HTTP status when a non-2xx non-JSON body is empty', async () => {
            lnurlFetch.mockResolvedValueOnce({
                info: () => ({ status: 503 }),
                text: () => '',
                json: () => {
                    throw new SyntaxError('Unexpected end of JSON input');
                }
            });
            await renderView();
            await pressConnect();

            expect(connectPeer).toHaveBeenCalledTimes(1);
            expect(screen.getByText('HTTP 503')).toBeOnTheScreen();
            expect(Alert.alert).toHaveBeenCalledWith(
                '[error] lnurl.example.com says:',
                'HTTP 503',
                expect.anything(),
                expect.anything()
            );
            expect(connectButton()).toBeEnabled();
        });

        it('skips the callback when the user backs out during the connect', async () => {
            let connected!: () => void;
            connectPeer.mockReturnValueOnce(
                new Promise<void>((resolve) => {
                    connected = resolve;
                })
            );
            const { unmount } = await renderView();
            const press = pressConnect();
            await tick();
            await unmount();
            connected();
            await press;

            expect(lnurlFetch).not.toHaveBeenCalled();
        });

        it('refuses a callback on a private host before dialing the peer', async () => {
            await renderView({
                ...lnurlParams,
                callback: 'https://192.168.1.1/channel'
            });

            expect(Alert.alert).toHaveBeenCalledWith(
                'views.LnurlPay.LnurlPay.invalidParams',
                'utils.lnurl.unsafeCallback',
                expect.anything(),
                expect.anything()
            );
            expect(connectButton()).toBeDisabled();
            await pressConnect();
            expect(connectPeer).not.toHaveBeenCalled();
            expect(lnurlFetch).not.toHaveBeenCalled();
        });

        it('acts on a new link that replaces the route params', async () => {
            const OTHER =
                '02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
            const second = {
                domain: 'other.example.com',
                k1: 'def456',
                callback: 'https://other.example.com/channel',
                uri: `${OTHER}@4.4.4.4:9735`
            };
            const { rerender } = await renderView();
            await rerender(viewFor(second));

            expect(screen.getByText('other.example.com')).toBeOnTheScreen();
            expect(screen.getByText(second.uri)).toBeOnTheScreen();
            await pressConnect();

            expect(connectPeer.mock.calls[0][0].addr).toEqual({
                pubkey: OTHER,
                host: '4.4.4.4:9735'
            });
            const [fetched] = lnurlFetch.mock.calls[0];
            expect(new URL(fetched).hostname).toBe('other.example.com');
            expect(callbackQuery().get('k1')).toBe('def456');
        });

        it('rejects a node URI without a host and disables Connect', async () => {
            await renderView({ ...lnurlParams, uri: PUBKEY });

            expect(Alert.alert).toHaveBeenCalledWith(
                'views.LnurlPay.LnurlPay.invalidParams',
                'views.OpenChannel.hostRequired',
                expect.anything(),
                expect.anything()
            );
            expect(connectButton()).toBeDisabled();
        });

        it.each([
            ['missing', undefined],
            ['whitespace-only', '   '],
            ['numeric', 12345]
        ])(
            'rejects a %s k1 and disables Connect before dialing the peer',
            async (_label, k1) => {
                await renderView({ ...lnurlParams, k1 });

                expect(Alert.alert).toHaveBeenCalledWith(
                    'views.LnurlPay.LnurlPay.invalidParams',
                    'utils.handleAnything.invalidLnurlParams',
                    expect.anything(),
                    expect.anything()
                );
                expect(connectButton()).toBeDisabled();
                await pressConnect();
                expect(connectPeer).not.toHaveBeenCalled();
                expect(lnurlFetch).not.toHaveBeenCalled();
            }
        );

        it('disables the announced switch while connecting and after success, and re-enables on error', async () => {
            let connected!: () => void;
            connectPeer.mockReturnValueOnce(
                new Promise<void>((resolve) => {
                    connected = resolve;
                })
            );
            await renderView();
            const toggle = () => screen.getByRole('switch');

            expect(toggle()).toBeEnabled();
            const press = pressConnect();
            await tick();

            expect(toggle()).toBeDisabled();
            await fireEvent(toggle(), 'change', {
                nativeEvent: { value: true }
            });
            expect(toggle()).not.toBeChecked();

            await act(async () => {
                connected();
                await press;
                await tick();
            });

            expect(callbackQuery().get('private')).toBe('1');
            expect(toggle()).toBeDisabled();
            await fireEvent(toggle(), 'change', {
                nativeEvent: { value: true }
            });
            expect(toggle()).not.toBeChecked();

            // After a failed request, the switch is editable again
            connectPeer.mockRejectedValueOnce(new Error('connection refused'));
            await renderView({ ...lnurlParams, k1: 'retry-k1' });
            await pressConnect();
            expect(toggle()).toBeEnabled();
            await fireEvent(toggle(), 'change', {
                nativeEvent: { value: true }
            });
            expect(toggle()).toBeChecked();
        });

        it('suppresses the callback error alert when replaced while the callback is pending', async () => {
            let resolveCallback!: (value: any) => void;
            lnurlFetch.mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveCallback = resolve;
                })
            );
            const { rerender } = await renderView();

            const press = pressConnect();
            await tick();
            expect(lnurlFetch).toHaveBeenCalledTimes(1);

            const OTHER =
                '02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
            await rerender(
                viewFor({
                    domain: 'other.example.com',
                    k1: 'def456',
                    callback: 'https://other.example.com/channel',
                    uri: `${OTHER}@4.4.4.4:9735`
                })
            );

            await act(async () => {
                resolveCallback(
                    jsonResponse({ status: 'ERROR', reason: 'stale error' })
                );
                await press;
                await tick();
            });

            expect(Alert.alert).not.toHaveBeenCalled();
            expect(screen.queryByText('stale error')).toBeNull();
            expect(screen.getByText('other.example.com')).toBeOnTheScreen();
        });
    });
});
