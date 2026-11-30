import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';

// The English BIP39 wordlist the app derives its recovery phrases from.
// @scure/bip39 ships only ES modules, which the Detox runner can't require,
// so the list is read from the module's source: one word per line inside a
// template string.
const loadWordlist = (): string[] => {
    const source = readFileSync(
        join(__dirname, '../../node_modules/@scure/bip39/wordlists/english.js'),
        'utf8'
    );
    const list = source.match(/`([\s\S]*?)`/);
    if (!list) {
        throw new Error('BIP39 English wordlist not found in @scure/bip39');
    }
    return list[1].trim().split('\n');
};

const WORDLIST = loadWordlist();

// Each word encodes 11 bits. The last ENT/32 bits of the phrase are the
// first bits of SHA-256 of the entropy, so a phrase with a wrong, missing or
// swapped word fails the check (BIP39).
export const isValidMnemonic = (words: string[]): boolean => {
    if (![12, 15, 18, 21, 24].includes(words.length)) {
        return false;
    }
    const indexes = words.map((word) => WORDLIST.indexOf(word));
    if (indexes.some((index) => index < 0)) {
        return false;
    }
    const bits = indexes
        .map((index) => index.toString(2).padStart(11, '0'))
        .join('');
    const checksumLength = words.length / 3;
    const entropyBits = bits.slice(0, bits.length - checksumLength);
    const checksumBits = bits.slice(bits.length - checksumLength);

    const entropy = Buffer.alloc(entropyBits.length / 8);
    for (let i = 0; i < entropy.length; i++) {
        entropy[i] = parseInt(entropyBits.slice(i * 8, i * 8 + 8), 2);
    }
    const hash = createHash('sha256').update(entropy).digest();
    const expected = hash[0]
        .toString(2)
        .padStart(8, '0')
        .concat(hash[1].toString(2).padStart(8, '0'))
        .slice(0, checksumLength);
    return checksumBits === expected;
};

export const WORDLIST_SIZE = WORDLIST.length;
