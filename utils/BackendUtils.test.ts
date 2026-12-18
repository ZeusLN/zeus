jest.mock('../stores/Stores');

const mockSignMessage = jest.fn();
const mockLnurlAuth = jest.fn();
const constructed: string[] = [];

function mockBackend(name: string) {
    return {
        __esModule: true,
        default: class {
            constructor() {
                constructed.push(name);
            }
            signMessage = (...args: any[]) => mockSignMessage(...args);
            lnurlAuth = (...args: any[]) => mockLnurlAuth(...args);
        }
    };
}
jest.mock('../backends/LND', () => mockBackend('LND'));
jest.mock('../backends/LightningNodeConnect', () => mockBackend('LNC'));
jest.mock('../backends/EmbeddedLND', () => mockBackend('EmbeddedLND'));
jest.mock('../backends/LdkNode', () => mockBackend('LdkNode'));
jest.mock('../backends/CLNRest', () => mockBackend('CLNRest'));
jest.mock('../backends/LndHub', () => mockBackend('LndHub'));
jest.mock('../backends/NostrWalletConnect', () => mockBackend('NWC'));

import { settingsStore } from '../stores/Stores';
import BackendUtils from './BackendUtils';
import { LNURLAUTH_CANONICAL_PHRASE } from './LnurlAuthUtils';

describe('BackendUtils lazy instantiation', () => {
    it('does not construct any backend on module import and instantiates only the active one', () => {
        expect(constructed).toEqual([]);

        settingsStore.implementation = 'embedded-lnd';
        BackendUtils.getClass();
        BackendUtils.getClass();

        expect(constructed).toEqual(['EmbeddedLND']);

        settingsStore.implementation = 'cln-rest';
        BackendUtils.getClass();

        expect(constructed).toEqual(['EmbeddedLND', 'CLNRest']);
    });

    it('returns false synchronously for unimplemented backend methods', () => {
        settingsStore.implementation = 'embedded-lnd';
        expect(BackendUtils.getChannels()).toBe(false);
    });
});

describe('BackendUtils.signMessage', () => {
    beforeEach(() => {
        settingsStore.implementation = 'embedded-lnd';
        mockSignMessage.mockReset().mockResolvedValue({ signature: 'sig' });
        mockLnurlAuth.mockReset().mockResolvedValue({ signature: 'auth' });
    });

    it('passes other messages to the backend', async () => {
        await expect(BackendUtils.signMessage('hello')).resolves.toEqual({
            signature: 'sig'
        });
        expect(mockSignMessage).toHaveBeenCalledWith('hello');
    });

    it('refuses the LNURL-auth phrase without calling the backend', async () => {
        await expect(
            BackendUtils.signMessage(LNURLAUTH_CANONICAL_PHRASE)
        ).rejects.toThrow('LNURL-auth');
        await expect(
            BackendUtils.signMessage(
                ` ${LNURLAUTH_CANONICAL_PHRASE.toLowerCase()}\n`
            )
        ).rejects.toThrow('LNURL-auth');
        expect(mockSignMessage).not.toHaveBeenCalled();
    });

    it('still lets lnurlAuth sign the phrase', async () => {
        await expect(
            BackendUtils.lnurlAuth(LNURLAUTH_CANONICAL_PHRASE)
        ).resolves.toEqual({ signature: 'auth' });
        expect(mockLnurlAuth).toHaveBeenCalledWith(LNURLAUTH_CANONICAL_PHRASE);
    });
});
