import ValidationUtils from './ValidationUtils';

describe('isValidServerAddress', () => {
    it('accepts valid server addresses without port', () => {
        expect(ValidationUtils.isValidServerAddress('example.com')).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('subdomain.example.com')
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('sub-domain.example.space')
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress(
                'some.more.subs.example-domain.de'
            )
        ).toBe(true);
        expect(ValidationUtils.isValidServerAddress('10.0.2.2')).toBe(true);
        expect(ValidationUtils.isValidServerAddress('[2001:db8::1]')).toBe(
            true
        );
        expect(ValidationUtils.isValidServerAddress('localhost')).toBe(true);
    });

    it('accepts valid server addresses with port when allowed', () => {
        expect(
            ValidationUtils.isValidServerAddress('example.com:443', {
                allowPort: true
            })
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('10.0.2.2:4001', {
                allowPort: true
            })
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('[2001:db8::1]:8080', {
                allowPort: true
            })
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('localhost:21021', {
                allowPort: true
            })
        ).toBe(true);
    });

    it('accepts valid server addresses with protocol', () => {
        expect(
            ValidationUtils.isValidServerAddress('https://example.com')
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('HTTPS://example.com')
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('http://subdomain.example.com')
        ).toBe(true);
        expect(ValidationUtils.isValidServerAddress('https://10.0.2.2')).toBe(
            true
        );
        expect(ValidationUtils.isValidServerAddress('http://10.0.2.2')).toBe(
            true
        );
        expect(
            ValidationUtils.isValidServerAddress('https://[2001:db8::1]')
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('http://[2001:db8::1]')
        ).toBe(true);
        expect(ValidationUtils.isValidServerAddress('https://localhost')).toBe(
            true
        );
        expect(ValidationUtils.isValidServerAddress('http://localhost')).toBe(
            true
        );
    });

    it('accepts valid paths', () => {
        expect(ValidationUtils.isValidServerAddress('example.com/')).toBe(true);
        expect(ValidationUtils.isValidServerAddress('example.com/path')).toBe(
            true
        );
        expect(ValidationUtils.isValidServerAddress('example.com/path/')).toBe(
            true
        );
        expect(
            ValidationUtils.isValidServerAddress('10.0.2.2/way/more/paths')
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('10.0.2.2/way/more/paths/')
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress(
                '[2001:db8::1]/path-with_crazy!chars'
            )
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress(
                '[2001:db8::1]/path-with-numbers2'
            )
        ).toBe(true);
    });

    it('rejects invalid port numbers', () => {
        expect(
            ValidationUtils.isValidServerAddress('example.com:0', {
                allowPort: true
            })
        ).toBe(false);
        expect(
            ValidationUtils.isValidServerAddress('example.com:65536', {
                allowPort: true
            })
        ).toBe(false);
        expect(
            ValidationUtils.isValidServerAddress('example.com:-80', {
                allowPort: true
            })
        ).toBe(false);
        expect(
            ValidationUtils.isValidServerAddress('example.com: 80', {
                allowPort: true
            })
        ).toBe(false);
        expect(
            ValidationUtils.isValidServerAddress('example.com:80.80', {
                allowPort: true
            })
        ).toBe(false);
        expect(
            ValidationUtils.isValidServerAddress('example.com:abc', {
                allowPort: true
            })
        ).toBe(false);
    });

    it('rejects invalid server addresses', () => {
        expect(ValidationUtils.isValidServerAddress('http:/example.com')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('http//example.com')).toBe(
            false
        );
        expect(
            ValidationUtils.isValidServerAddress('http:///example.com')
        ).toBe(false);
        expect(ValidationUtils.isValidServerAddress('ex!ample.com')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('ex_ample.com')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('example .com')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('example. com')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress(' example.com')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('example.com ')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('exam ple.com')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('example..com')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('-example.com')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('example.com2')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('example.c')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('example.123')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('example.com//no')).toBe(
            false
        );
        expect(
            ValidationUtils.isValidServerAddress('example.com/not/ok//')
        ).toBe(false);
        expect(
            ValidationUtils.isValidServerAddress('example.com/nobody/does:this')
        ).toBe(false);
        expect(
            ValidationUtils.isValidServerAddress(
                'example.com/nobody/does/this/either:8080'
            )
        ).toBe(false);
        expect(ValidationUtils.isValidServerAddress('10.0.0.2.2')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('10.0.2')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('10.0.a.2')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('10.0.2a.2')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('10,0.0.2')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('256.0.0.1')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('10.256.0.1')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('10.0.256.1')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('10.0.0.256')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('2001:db8::1')).toBe(false);
        expect(ValidationUtils.isValidServerAddress('[2001:db8::1')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('2001:db8::1]')).toBe(
            false
        );
        expect(ValidationUtils.isValidServerAddress('[2001:db8:::1]')).toBe(
            false
        );
    });

    it('rejects HTTP when HTTPS is required', () => {
        expect(
            ValidationUtils.isValidServerAddress('http://example.com', {
                requireHttps: true
            })
        ).toBe(false);
        expect(
            ValidationUtils.isValidServerAddress('HTTP://example.com', {
                requireHttps: true
            })
        ).toBe(false);
        expect(
            ValidationUtils.isValidServerAddress('https://example.com', {
                requireHttps: true
            })
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('example.com', {
                requireHttps: true
            })
        ).toBe(true);
    });

    it('accepts every path character the old pattern allowed', () => {
        expect(
            ValidationUtils.isValidServerAddress(
                "example.com/a-._~!$&'()*+,;=/b/"
            )
        ).toBe(true);
        expect(
            ValidationUtils.isValidServerAddress('example.com:8080/lnd/', {
                allowPort: true
            })
        ).toBe(true);
    });

    it('rejects empty path segments', () => {
        expect(ValidationUtils.isValidServerAddress('example.com/a//b')).toBe(
            false
        );
        expect(
            ValidationUtils.isValidServerAddress('example.com:8080//lnd', {
                allowPort: true
            })
        ).toBe(false);
    });

    // $ without the m flag matches only at the end of the input
    it('rejects a trailing newline after the path', () => {
        expect(ValidationUtils.isValidServerAddress('example.com/lnd\n')).toBe(
            false
        );
    });

    // The old pattern /^\/([...]+\/?)*$/ took time exponential in the length
    // of a path that does not match: seconds for 28 characters. The new check
    // takes well under 1 ms, so the limit leaves room for a busy CI worker.
    // No longer input here: on a pattern like the old one it would block the
    // event loop, and Jest cannot interrupt a synchronous regex
    it('rejects an invalid path of 28 characters in under 500 ms', () => {
        const address = `example.com/${'a'.repeat(28)}@`;
        const start = Date.now();
        const valid = ValidationUtils.isValidServerAddress(address);
        const elapsed = Date.now() - start;
        expect(valid).toBe(false);
        expect(elapsed).toBeLessThan(500);
    });
});

describe('isValidPort', () => {
    it('accepts valid port numbers', () => {
        expect(ValidationUtils.isValidPort('80')).toBe(true);
        expect(ValidationUtils.isValidPort('8080')).toBe(true);
        expect(ValidationUtils.isValidPort('65535')).toBe(true);
    });

    it('rejects invalid port numbers', () => {
        expect(ValidationUtils.isValidPort('0')).toBe(false);
        expect(ValidationUtils.isValidPort('65536')).toBe(false);
        expect(ValidationUtils.isValidPort('-1')).toBe(false);
        expect(ValidationUtils.isValidPort('a')).toBe(false);
    });

    it('rejects anything other than digits before a path', () => {
        expect(ValidationUtils.isValidPort('')).toBe(false);
        expect(ValidationUtils.isValidPort('8080@evil.com')).toBe(false);
        expect(ValidationUtils.isValidPort('8080@evil.com/')).toBe(false);
        expect(ValidationUtils.isValidPort('8080#')).toBe(false);
        expect(ValidationUtils.isValidPort('8080?')).toBe(false);
        expect(ValidationUtils.isValidPort('8080\\@evil.com')).toBe(false);
        expect(ValidationUtils.isValidPort('8080 ')).toBe(false);
        expect(ValidationUtils.isValidPort('80.80')).toBe(false);
        expect(ValidationUtils.isValidPort('1e3')).toBe(false);
        expect(ValidationUtils.isValidPort('/lnd')).toBe(false);
    });

    // Saved wallets combine a port with a path this way, since the
    // backends append the port after any path in the server address
    it('accepts a path after the port', () => {
        expect(ValidationUtils.isValidPort('8080/')).toBe(true);
        expect(ValidationUtils.isValidPort('8443/lnd')).toBe(true);
        expect(ValidationUtils.isValidPort('8443/lnd/v1/')).toBe(true);
    });

    it('checks the range of a port with a path', () => {
        expect(ValidationUtils.isValidPort('0/lnd')).toBe(false);
        expect(ValidationUtils.isValidPort('65536/lnd')).toBe(false);
    });

    // the same rule as the path of a server address
    it('rejects empty path segments after the port', () => {
        expect(ValidationUtils.isValidPort('8080//')).toBe(false);
        expect(ValidationUtils.isValidPort('8443//lnd')).toBe(false);
        expect(ValidationUtils.isValidPort('8443/lnd//v1')).toBe(false);
    });

    // $ without the m flag matches only at the end of the input
    it('rejects a trailing newline after the path', () => {
        expect(ValidationUtils.isValidPort('8080/lnd\n')).toBe(false);
    });

    it('rejects a path that could change the host or query', () => {
        expect(ValidationUtils.isValidPort('8080/x@evil.com')).toBe(false);
        expect(ValidationUtils.isValidPort('8080/x?y')).toBe(false);
        expect(ValidationUtils.isValidPort('8080/x#y')).toBe(false);
        expect(ValidationUtils.isValidPort('8080/x\\y')).toBe(false);
        expect(ValidationUtils.isValidPort('8080/x%2F')).toBe(false);
        expect(ValidationUtils.isValidPort('8080/x:1')).toBe(false);
    });

    // 28 characters, as for isValidServerAddress: the path goes through
    // PATH_REGEX, and a longer input would block the event loop if a
    // backtracking pattern came back
    it('rejects a long invalid path without backtracking', () => {
        const start = Date.now();
        const valid = ValidationUtils.isValidPort(`8080/${'a'.repeat(28)}@`);
        const elapsed = Date.now() - start;
        expect(valid).toBe(false);
        expect(elapsed).toBeLessThan(500);
    });
});

describe('hasValidRuneChars', () => {
    it('accepts valid rune characters', () => {
        expect(ValidationUtils.hasValidRuneChars('abcDEF123-_=')).toBe(true);
        expect(ValidationUtils.hasValidRuneChars('ABC123')).toBe(true);
    });

    it('rejects invalid rune characters', () => {
        expect(ValidationUtils.hasValidRuneChars('abc!')).toBe(false);
        expect(ValidationUtils.hasValidRuneChars('abc@')).toBe(false);
        expect(ValidationUtils.hasValidRuneChars('abc def')).toBe(false);
    });
});

describe('hasValidMacaroonChars', () => {
    it('accepts valid macaroon hex characters', () => {
        expect(ValidationUtils.hasValidMacaroonChars('0123456789abcdef')).toBe(
            true
        );
        expect(ValidationUtils.hasValidMacaroonChars('ABCDEF')).toBe(true);
    });

    it('rejects invalid macaroon hex characters', () => {
        expect(ValidationUtils.hasValidMacaroonChars('0123g')).toBe(false);
        expect(ValidationUtils.hasValidMacaroonChars('abcd!')).toBe(false);
        expect(ValidationUtils.hasValidMacaroonChars('0123 4567')).toBe(false);
    });
});

describe('hasValidPairingPhraseCharsAndWordcount', () => {
    it('accepts valid 10-word pairing phrase', () => {
        expect(
            ValidationUtils.hasValidPairingPhraseCharsAndWordcount(
                'cherry truth mask employ box silver mass bunker fiscal vote'
            )
        ).toBe(true);
    });

    it('accepts phrase with extra spaces and normalizes', () => {
        expect(
            ValidationUtils.hasValidPairingPhraseCharsAndWordcount(
                '  cherry   truth  mask employ box silver mass bunker fiscal vote  '
            )
        ).toBe(true);
    });

    it('rejects phrases with wrong word count', () => {
        expect(
            ValidationUtils.hasValidPairingPhraseCharsAndWordcount(
                'less than ten words'
            )
        ).toBe(false);
        expect(
            ValidationUtils.hasValidPairingPhraseCharsAndWordcount(
                'more than ten words truth mask employ box silver mass bunker'
            )
        ).toBe(false);
    });

    it('rejects phrases with invalid characters', () => {
        expect(
            ValidationUtils.hasValidPairingPhraseCharsAndWordcount(
                'cherry truth mask employ box silver mass bunker fiscal 123'
            )
        ).toBe(false);
        expect(
            ValidationUtils.hasValidPairingPhraseCharsAndWordcount(
                'cherry truth mask employ box silver mass bunker fiscal @'
            )
        ).toBe(false);
        expect(
            ValidationUtils.hasValidPairingPhraseCharsAndWordcount(
                'cherry truth mask employ bo!x silver mass bunker fiscal'
            )
        ).toBe(false);
    });
});

describe('isValidNostrWalletConnectUrl', () => {
    const walletPubKeyHex =
        'b889ff5b1513b641e2a139f661a661364979c5beee91842f8f0ef42ab558e9d4';
    const secret =
        '71a8c14c1407c113601079c4302dab36460f0ccd0ad506f1f2dc73b5100e4f3c';

    it('accepts a complete nostr wallet connect URI', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss%3A%2F%2Frelay.damus.io&secret=${secret}`
            )
        ).toBe(true);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.example.com&secret=${secret}`
            )
        ).toBe(true);
    });

    it('accepts optional query params such as lud16', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.example.com&secret=${secret}&lud16=alice@domain.com`
            )
        ).toBe(true);
    });

    it('accepts multiple relay parameters', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.one.com&relay=wss://relay.two.com&secret=${secret}`
            )
        ).toBe(true);
    });

    it('accepts URLs with surrounding whitespace', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `  nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.example.com&secret=${secret}  `
            )
        ).toBe(true);
    });

    it('accepts relay URLs with literal percent characters', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.example.com/50%25_discount&secret=${secret}`
            )
        ).toBe(true);
    });

    it('accepts a trailing slash after the pubkey', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}/?relay=wss://relay.example.com&secret=${secret}`
            )
        ).toBe(true);
    });

    it('rejects uppercase hex pubkeys', () => {
        // React Native's URL polyfill preserves host case, unlike Node's URL.
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex.toUpperCase()}?relay=wss://relay.example.com&secret=${secret}`
            )
        ).toBe(false);
    });

    it('rejects uppercase hex secrets', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.example.com&secret=${secret.toUpperCase()}`
            )
        ).toBe(false);
    });

    it('accepts ws:// relays for local regtest', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=ws://127.0.0.1:8080&secret=${secret}`
            )
        ).toBe(true);
    });

    it('accepts relay URLs with paths, ports, and IPv6 hosts', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.example.com/path?x=1&secret=${secret}`
            )
        ).toBe(true);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.example.com:443&secret=${secret}`
            )
        ).toBe(true);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://[::1]:8080&secret=${secret}`
            )
        ).toBe(true);
    });

    it('rejects relay URLs with embedded spaces', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://a b&secret=${secret}`
            )
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://a+b.io&secret=${secret}`
            )
        ).toBe(false);
    });

    it('rejects no-slash nostr+walletconnect: form', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect:${walletPubKeyHex}?relay=wss://relay.example.com&secret=${secret}`
            )
        ).toBe(false);
    });

    it('rejects legacy nostrwalletconnect scheme', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostrwalletconnect://${walletPubKeyHex}?relay=wss://relay.example.com&secret=${secret}`
            )
        ).toBe(false);
    });

    it('rejects non-WebSocket relay URLs', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=http://relay.example.com&secret=${secret}`
            )
        ).toBe(false);
    });

    it('rejects empty, whitespace-only, null, and undefined URLs', () => {
        expect(ValidationUtils.isValidNostrWalletConnectUrl('')).toBe(false);
        expect(ValidationUtils.isValidNostrWalletConnectUrl('   ')).toBe(false);
        expect(ValidationUtils.isValidNostrWalletConnectUrl(null as any)).toBe(
            false
        );
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(undefined as any)
        ).toBe(false);
    });

    it('rejects URIs missing required query params', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}`
            )
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.example.com`
            )
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?secret=${secret}`
            )
        ).toBe(false);
    });

    it('rejects malformed pubkeys, secrets, and relays', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                'nostr+walletconnect://'
            )
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                'nostr+walletconnect://:'
            )
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://abc123?relay=wss://relay.example.com&secret=${secret}`
            )
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://relay.example.com&secret=tooshort`
            )
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=https://relay.example.com&secret=${secret}`
            )
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://${walletPubKeyHex}?relay=wss://&secret=${secret}`
            )
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                `nostr+walletconnect://?relay=wss://relay.example.com&secret=${secret}`
            )
        ).toBe(false);
    });

    it('rejects non-nwc URLs', () => {
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl('https://example.com')
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl('nostr+walletconnect')
        ).toBe(false);
        expect(
            ValidationUtils.isValidNostrWalletConnectUrl(
                'nostr+walletconnect:/abc123'
            )
        ).toBe(false);
    });
});

describe('validateNodePubkey', () => {
    it('accepts valid 66-character hex pubkeys', () => {
        expect(
            ValidationUtils.validateNodePubkey(
                '02eec7245d6b7d2ccb30380bfbe2a3648cd7a942653f5aa340edcea1f283686619'
            )
        ).toBe(true);
        expect(
            ValidationUtils.validateNodePubkey(
                '03a0434d9e47f3c86235477c7b1ae6ae5d3442d49b1943c2b752a68e2a47e247c7'
            )
        ).toBe(true);
        expect(
            ValidationUtils.validateNodePubkey(
                '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9'
            )
        ).toBe(true);
    });

    it('rejects invalid pubkeys', () => {
        expect(
            ValidationUtils.validateNodePubkey(
                '02eec7245d6b7d2ccb30380bfbe2a3648cd7a942653f5aa340edcea1f28368661'
            )
        ).toBe(false);
        expect(
            ValidationUtils.validateNodePubkey(
                '02eec7245d6b7d2ccb30380bfbe2a3648cd7a942653f5aa340edcea1f2836866199'
            )
        ).toBe(false);
        expect(ValidationUtils.validateNodePubkey('not-a-pubkey')).toBe(false);
        expect(
            ValidationUtils.validateNodePubkey(
                '02eec7245d6b7d2ccb30380bfbe2a3648cd7a942653f5aa340edcea1f28368661 '
            )
        ).toBe(false);
    });

    it('accepts empty string', () => {
        expect(ValidationUtils.validateNodePubkey('')).toBe(false);
    });

    it('accepts case insensitive hex characters', () => {
        expect(
            ValidationUtils.validateNodePubkey(
                '02eec7245d6b7d2ccb30380bfbe2a3648cd7a942653f5aa340edcea1f283686619'
            )
        ).toBe(true);
        expect(
            ValidationUtils.validateNodePubkey(
                '02EEC7245D6B7D2CCB30380BFBE2A3648CD7A942653F5AA340EDCEA1F283686619'
            )
        ).toBe(true);
    });
});

describe('validateNodeHost', () => {
    it('accepts valid host addresses without port', () => {
        expect(ValidationUtils.validateNodeHost('example.com')).toBe(true);
        expect(ValidationUtils.validateNodeHost('subdomain.example.com')).toBe(
            true
        );
        expect(ValidationUtils.validateNodeHost('node.example.org')).toBe(true);
        expect(ValidationUtils.validateNodeHost('localhost')).toBe(true);
        expect(ValidationUtils.validateNodeHost('192.168.1.1')).toBe(true);
        expect(ValidationUtils.validateNodeHost('10.0.0.1')).toBe(true);
        expect(ValidationUtils.validateNodeHost('2001:db8::1')).toBe(true);
        expect(ValidationUtils.validateNodeHost('2001:db8:0:0:0:0:0:1')).toBe(
            true
        );
        expect(ValidationUtils.validateNodeHost('::1')).toBe(true);
        expect(ValidationUtils.validateNodeHost('fe80::1%eth0')).toBe(true);
    });

    it('accepts valid host addresses with port', () => {
        expect(ValidationUtils.validateNodeHost('example.com:8080')).toBe(true);
        expect(ValidationUtils.validateNodeHost('node.example.org:9735')).toBe(
            true
        );
        expect(ValidationUtils.validateNodeHost('localhost:10009')).toBe(true);
        expect(ValidationUtils.validateNodeHost('192.168.1.1:9735')).toBe(true);
        expect(ValidationUtils.validateNodeHost('2001:db8::1:9735')).toBe(true);
        expect(ValidationUtils.validateNodeHost('[2001:db8::1]:9735')).toBe(
            true
        );
        expect(ValidationUtils.validateNodeHost('[::1]:8080')).toBe(true);
        expect(ValidationUtils.validateNodeHost('[fe80::1%eth0]:10009')).toBe(
            true
        );
    });

    it('rejects invalid host addresses', () => {
        expect(ValidationUtils.validateNodeHost('example.com:99999')).toBe(
            false
        );
        expect(ValidationUtils.validateNodeHost('example.com:0')).toBe(false);
        expect(ValidationUtils.validateNodeHost('example.com:abc')).toBe(false);
        expect(ValidationUtils.validateNodeHost('example.com:')).toBe(false);
        expect(ValidationUtils.validateNodeHost(':8080')).toBe(false);
        expect(ValidationUtils.validateNodeHost('example com')).toBe(false);
        expect(ValidationUtils.validateNodeHost('example@com')).toBe(false);
        expect(ValidationUtils.validateNodeHost('2001:db8::1:99999')).toBe(
            false
        );
        expect(ValidationUtils.validateNodeHost('[2001:db8::1]:99999')).toBe(
            false
        );
        expect(ValidationUtils.validateNodeHost('[2001:db8::1]:0')).toBe(false);
        expect(ValidationUtils.validateNodeHost('[2001:db8::1]:abc')).toBe(
            false
        );
        expect(ValidationUtils.validateNodeHost('2001:db8::1]')).toBe(false);
        expect(ValidationUtils.validateNodeHost('[2001:db8::1')).toBe(false);
    });

    it('accepts empty string', () => {
        expect(ValidationUtils.validateNodeHost('')).toBe(false);
    });
});

describe('isValidNwcServiceRelayUrl', () => {
    it('accepts wss:// relays', () => {
        for (const relay of [
            'wss://relay.damus.io',
            'wss://relay.getalby.com/v1',
            'wss://relay.example.com:7777/path',
            'WSS://relay.example.com',
            'wss://localhost:7777'
        ]) {
            expect(ValidationUtils.isValidNwcServiceRelayUrl(relay)).toBe(true);
        }
    });

    it('rejects ws:// relays on clearnet hosts', () => {
        for (const relay of [
            'ws://relay.example.com',
            'ws://relay.example.com:7777/path',
            'ws://localhost:7777',
            'ws://127.0.0.1:7777',
            'ws://relay.onion.example.com',
            'ws://relay.example.com/x.onion'
        ]) {
            expect(ValidationUtils.isValidNwcServiceRelayUrl(relay)).toBe(
                false
            );
        }
    });

    it('accepts ws:// relays on .onion hosts', () => {
        const onion =
            '2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion';
        expect(ValidationUtils.isValidNwcServiceRelayUrl(`ws://${onion}`)).toBe(
            true
        );
        expect(
            ValidationUtils.isValidNwcServiceRelayUrl(`ws://${onion}:8080/`)
        ).toBe(true);
    });

    // URL accepts these and normalizes them to wss://relay.example.com/, but
    // the raw string is what gets stored, and nostr-tools' normalizeURL turns
    // wss:relay.example.com into an invalid URL and wss:/relay.example.com
    // into a relay on host "wss".
    it('rejects relays without exactly two slashes after the scheme', () => {
        const onion =
            '2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion';
        for (const relay of [
            'wss:relay.example.com',
            'wss:/relay.example.com',
            'wss:///relay.example.com',
            'wss:\\\\relay.example.com',
            'wss://\\relay.example.com',
            `ws:${onion}`,
            `ws:/${onion}`
        ]) {
            expect(ValidationUtils.isValidNwcServiceRelayUrl(relay)).toBe(
                false
            );
        }
    });

    // These pass the "://" check above, so only the URL parse rejects them
    it('rejects relays the URL parser cannot read', () => {
        for (const relay of [
            'wss://relay.example.com:99999',
            'wss://relay.example.com:65536',
            'wss://[::1'
        ]) {
            expect(ValidationUtils.isValidNwcServiceRelayUrl(relay)).toBe(
                false
            );
        }
    });

    it('rejects anything that is not a relay URL', () => {
        for (const relay of [
            '',
            'relay.example.com',
            'not a url',
            'https://relay.example.com',
            'http://relay.example.onion',
            'wss://',
            'wss:// relay.example.com',
            ' wss://relay.example.com',
            'wss://relay.example.com\n',
            undefined as any,
            null as any
        ]) {
            expect(ValidationUtils.isValidNwcServiceRelayUrl(relay)).toBe(
                false
            );
        }
    });
});

describe('isValidPeerPubkey', () => {
    const pubkey =
        '032ae843e4d7d177f151d021ac8044b0636ec72b1ce3ffcde5c04748db2517ab03';

    it('accepts a compressed key on the curve', () => {
        expect(ValidationUtils.isValidPeerPubkey(pubkey)).toBe(true);
        expect(ValidationUtils.isValidPeerPubkey(pubkey.toUpperCase())).toBe(
            true
        );
    });

    it('rejects keys ldk-node cannot parse', () => {
        // x above the field prime: right shape, not a point
        expect(ValidationUtils.isValidPeerPubkey(`02${'f'.repeat(64)}`)).toBe(
            false
        );
        expect(ValidationUtils.isValidPeerPubkey(`04${pubkey.slice(2)}`)).toBe(
            false
        );
        expect(ValidationUtils.isValidPeerPubkey(pubkey.slice(0, 65))).toBe(
            false
        );
        expect(ValidationUtils.isValidPeerPubkey(` ${pubkey}`)).toBe(false);
        expect(ValidationUtils.isValidPeerPubkey('')).toBe(false);
    });

    // decoding drops what follows the 33 bytes, which is still on the curve,
    // so only the shape check stops these, and ldk-node would abort on them
    it('rejects a valid key with characters after it', () => {
        expect(ValidationUtils.isValidPeerPubkey(`${pubkey}0`)).toBe(false);
        expect(ValidationUtils.isValidPeerPubkey(`${pubkey}zz`)).toBe(false);
    });
});

describe('isValidPeerAddress', () => {
    it('accepts IPv4, bracketed IPv6 and hostnames with a port', () => {
        expect(ValidationUtils.isValidPeerAddress('127.0.0.1:9735')).toBe(true);
        expect(ValidationUtils.isValidPeerAddress('[::1]:9735')).toBe(true);
        expect(ValidationUtils.isValidPeerAddress('[2001:db8::1]:9735')).toBe(
            true
        );
        expect(ValidationUtils.isValidPeerAddress('lsp.example.com:9735')).toBe(
            true
        );
        expect(ValidationUtils.isValidPeerAddress('localhost:1')).toBe(true);
        expect(ValidationUtils.isValidPeerAddress('localhost:65535')).toBe(
            true
        );
        expect(ValidationUtils.isValidPeerAddress('[::]:9735')).toBe(true);
        expect(
            ValidationUtils.isValidPeerAddress('[1:2:3:4:5:6:7::]:9735')
        ).toBe(true);
        expect(
            ValidationUtils.isValidPeerAddress('[1:2:3:4:5:6::8]:9735')
        ).toBe(true);
        expect(
            ValidationUtils.isValidPeerAddress('[1:2:3:4:5:6:7:8]:9735')
        ).toBe(true);
    });

    it('accepts a v3 onion', () => {
        const onion =
            '2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion';
        expect(ValidationUtils.isValidPeerAddress(`${onion}:9735`)).toBe(true);
        expect(
            ValidationUtils.isValidPeerAddress(`${onion.toUpperCase()}:9735`)
        ).toBe(true);
    });

    it('rejects onions that are not v3', () => {
        expect(ValidationUtils.isValidPeerAddress('abc.onion:9735')).toBe(
            false
        );
        expect(
            ValidationUtils.isValidPeerAddress('expyuzz4wqqyqhjn.onion:9735')
        ).toBe(false);
        expect(
            ValidationUtils.isValidPeerAddress(`${'a'.repeat(55)}1.onion:9735`)
        ).toBe(false);
    });

    it('rejects IPv6 with empty groups outside a single ::', () => {
        expect(ValidationUtils.isValidPeerAddress('[:::]:9735')).toBe(false);
        expect(ValidationUtils.isValidPeerAddress('[1::2:]:9735')).toBe(false);
        expect(ValidationUtils.isValidPeerAddress('[:1::2]:9735')).toBe(false);
        expect(ValidationUtils.isValidPeerAddress('[1::2::3]:9735')).toBe(
            false
        );
        // only the count of :: rejects this: the groups after the first are
        // never checked
        expect(
            ValidationUtils.isValidPeerAddress('[1:2:3:4:5:6:7:8::1::2]:9735')
        ).toBe(false);
        expect(
            ValidationUtils.isValidPeerAddress('[1:2:3:4:5:6:7:8::]:9735')
        ).toBe(false);
        expect(ValidationUtils.isValidPeerAddress('[1:2:3:4:5:6:7]:9735')).toBe(
            false
        );
        expect(ValidationUtils.isValidPeerAddress('[fe80::1%eth0]:9735')).toBe(
            false
        );
    });

    it('rejects hostnames over 255 characters', () => {
        expect(
            ValidationUtils.isValidPeerAddress(`${'a'.repeat(255)}:9735`)
        ).toBe(true);
        expect(
            ValidationUtils.isValidPeerAddress(`${'a'.repeat(256)}:9735`)
        ).toBe(false);
    });

    it('rejects addresses ldk-node cannot parse', () => {
        expect(ValidationUtils.isValidPeerAddress('127.0.0.1')).toBe(false);
        expect(ValidationUtils.isValidPeerAddress('127.0.0.1:')).toBe(false);
        expect(ValidationUtils.isValidPeerAddress('127.0.0.1:0')).toBe(false);
        expect(ValidationUtils.isValidPeerAddress('127.0.0.1:65536')).toBe(
            false
        );
        expect(ValidationUtils.isValidPeerAddress('2001:db8::1:9735')).toBe(
            false
        );
        expect(ValidationUtils.isValidPeerAddress('[2001:db8::1:9735')).toBe(
            false
        );
        expect(ValidationUtils.isValidPeerAddress('lsp example.com:9735')).toBe(
            false
        );
        expect(ValidationUtils.isValidPeerAddress(' 127.0.0.1:9735')).toBe(
            false
        );
        expect(ValidationUtils.isValidPeerAddress('')).toBe(false);
    });
});
