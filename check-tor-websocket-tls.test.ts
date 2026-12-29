import * as fs from 'fs';

// The Tor WebSocket modules accept any server certificate for .onion hosts,
// where the address authenticates the node and lnd's own certificate does not
// name it. Clearnet hosts must keep normal validation, because a Tor exit
// node can MITM the stream and read its macaroon. These checks keep the
// override from being removed or widened unnoticed.
const ANDROID_MODULE =
    'android/app/src/main/java/app/zeusln/zeus/TorWebSocketModule.kt';
const IOS_MODULE = 'ios/TorWebSocket/TorWebSocketModule.swift';

const readCode = (file: string) =>
    fs
        .readFileSync(file)
        .toString('utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')
        .replace(/\s+/g, ' ');

const count = (source: string, text: string) => source.split(text).length - 1;

describe('Tor WebSocket certificate override', () => {
    describe('Android', () => {
        const source = readCode(ANDROID_MODULE);

        it('matches only hosts ending in .onion', () => {
            expect(source).toContain(
                'fun isOnionHost(host: String): Boolean = host.endsWith(".onion")'
            );
        });

        it('returns the overriding client only for .onion hosts', () => {
            expect(source).toContain(
                'if (!isOnionHost(host)) return base return onionClient ?: createOnionClient(base)'
            );
            expect(source).toContain('getClient(socksPort, request.url.host)');
        });

        it('overrides trust only in the .onion client', () => {
            const start = source.indexOf('fun createOnionClient(');
            const end = source.indexOf('fun getBaseClient(');
            expect(start).toBeGreaterThan(-1);
            expect(end).toBeGreaterThan(start);
            const onionClient = source.slice(start, end);
            for (const override of [
                'object : X509TrustManager',
                '.sslSocketFactory(',
                '.hostnameVerifier('
            ]) {
                expect(count(onionClient, override)).toBe(1);
                expect(count(source, override)).toBe(1);
            }
            expect(onionClient).toContain(
                'HostnameVerifier { host, _ -> isOnionHost(host) }'
            );
        });
    });

    describe('iOS', () => {
        const source = readCode(IOS_MODULE);

        it('accepts the server trust only for .onion hosts', () => {
            expect(source).toMatch(
                /guard space\.authenticationMethod == NSURLAuthenticationMethodServerTrust, space\.host\.lowercased\(\)\.hasSuffix\("\.onion"\), let serverTrust = space\.serverTrust else \{ completionHandler\(\.performDefaultHandling, nil\) return \} completionHandler\(\.useCredential, URLCredential\(trust: serverTrust\)\)/
            );
        });

        it('has no other trust override', () => {
            expect(count(source, '.useCredential')).toBe(1);
            expect(count(source, 'URLCredential(trust:')).toBe(1);
        });
    });
});
