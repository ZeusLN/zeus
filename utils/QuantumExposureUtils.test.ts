import { address, payments, script, Transaction } from 'bitcoinjs-lib';

import {
    buildSpendHistory,
    getKeyExposure,
    SpendTransaction
} from './QuantumExposureUtils';

const X = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const pubkey = Buffer.from(`02${X}`, 'hex');
const signature = Buffer.alloc(71, 1);

const p2wpkh = payments.p2wpkh({ pubkey });
const p2pkh = payments.p2pkh({ pubkey });
const nested = payments.p2sh({ redeem: p2wpkh });
const multisig = payments.p2ms({ m: 1, pubkeys: [pubkey] });
const p2wsh = payments.p2wsh({ redeem: multisig });
const p2sh = payments.p2sh({ redeem: multisig });

const hex = (payment: { output?: Buffer }) => payment.output!.toString('hex');
const coin = (payment: { address?: string; output?: Buffer }) => ({
    address: payment.address,
    pk_script: hex(payment)
});

// a transaction with one input, unlocked as given
const spend = (
    witness: Buffer[],
    scriptSig?: Buffer,
    tx_hash = 'spend'
): SpendTransaction => {
    const tx = new Transaction();
    tx.addInput(Buffer.alloc(32, 7), 0, undefined, scriptSig);
    tx.addOutput(p2wpkh.output!, 1000);
    if (witness.length) tx.setWitness(0, witness);
    return { tx_hash, raw_tx_hex: tx.toHex() };
};

const none = {
    exposedScripts: new Set<string>(),
    revealedScripts: new Set<string>()
};
const complete = { ...none, complete: true };
const partial = { ...none, complete: false };

describe('getKeyExposure', () => {
    it.each(['bc', 'tb', 'bcrt'])('sees the key of Taproot on %s', (prefix) => {
        const taproot = address.toBech32(Buffer.from(X, 'hex'), 1, prefix);
        expect(getKeyExposure({ address: taproot })).toBe('visible');
    });

    it.each([`5120${X}`, `2102${X}ac`, `4104${X}${X}ac`])(
        'sees the key in %s',
        (pk_script) => {
            expect(getKeyExposure({ pk_script }, partial)).toBe('visible');
        }
    );

    it.each([
        ['P2WPKH', p2wpkh],
        ['P2PKH', p2pkh],
        ['P2SH', nested],
        ['P2WSH', p2wsh]
    ])('needs the whole history to clear %s', (_, payment) => {
        expect(getKeyExposure(coin(payment))).toBe('unknown');
        expect(getKeyExposure(coin(payment), partial)).toBe('unknown');
        expect(getKeyExposure(coin(payment), complete)).toBe('none');
    });

    it.each([
        {},
        { address: 'bc1p-invalid' },
        { pk_script: '5120' },
        { pk_script: '51024e73' }
    ])('does not judge missing or unusual data %o', (utxo) => {
        expect(getKeyExposure(utxo, complete)).toBe('unknown');
    });

    it('reads uppercase addresses and the Core Lightning script field', async () => {
        const history = await buildSpendHistory(
            [spend([signature, pubkey])],
            true
        );
        expect(
            getKeyExposure({ address: p2wpkh.address!.toUpperCase() }, history)
        ).toBe('spent');
        expect(
            getKeyExposure({ scriptpubkey: hex(p2wpkh).toUpperCase() }, history)
        ).toBe('spent');
    });
});

describe('buildSpendHistory', () => {
    // none of these include the transaction that funded the address
    it.each([
        ['P2WPKH', p2wpkh, spend([signature, pubkey])],
        ['P2PKH', p2pkh, spend([], script.compile([signature, pubkey]))],
        [
            'nested SegWit',
            nested,
            spend([signature, pubkey], script.compile([p2wpkh.output!]))
        ]
    ])(
        'finds a reused %s address from the spend alone',
        async (_, payment, tx) => {
            const history = await buildSpendHistory([tx], false);
            expect(getKeyExposure(coin(payment), history)).toBe('spent');
        }
    );

    it.each([
        ['P2WSH', p2wsh, spend([Buffer.alloc(0), signature, multisig.output!])],
        ['P2SH', p2sh, spend([], script.compile([signature, multisig.output!]))]
    ])('does not guess whose key a spent %s showed', async (_, payment, tx) => {
        const history = await buildSpendHistory([tx], true);
        expect(history.complete).toBe(true);
        expect(getKeyExposure(coin(payment), history)).toBe('unknown');
    });

    it('leaves other addresses unexposed', async () => {
        const history = await buildSpendHistory(
            [spend([signature, pubkey])],
            true
        );
        expect(
            getKeyExposure({ pk_script: `0014${'ab'.repeat(20)}` }, history)
        ).toBe('none');
    });

    it('ignores Taproot inputs', async () => {
        const history = await buildSpendHistory(
            [spend([Buffer.alloc(64, 1)])],
            true
        );
        expect(history.exposedScripts.size).toBe(0);
        expect(history.complete).toBe(true);
    });

    it.each([undefined, 'not hex'])(
        'falls back to the outpoints when the raw transaction is %s',
        async (raw_tx_hex) => {
            const history = await buildSpendHistory(
                [
                    {
                        tx_hash: 'spend',
                        raw_tx_hex,
                        previous_outpoints: [{ outpoint: 'fund:0' }]
                    },
                    // protobuf leaves out an index of 0
                    {
                        ...spend([Buffer.alloc(64, 1)], undefined, 'fund'),
                        output_details: [{ pk_script: hex(p2wpkh) }]
                    }
                ],
                true
            );
            expect(history.complete).toBe(false);
            expect(getKeyExposure(coin(p2wpkh), history)).toBe('spent');
        }
    );

    it('reads each transaction once across refreshes', async () => {
        const read = jest.spyOn(Transaction, 'fromHex');
        const first = spend([signature, pubkey], undefined, 'first');
        const second = spend([Buffer.alloc(64, 1)], undefined, 'second');
        const cache = new Map();
        await buildSpendHistory([first], true, cache);
        const history = await buildSpendHistory([first, second], true, cache);
        expect(read).toHaveBeenCalledTimes(2);
        expect(getKeyExposure(coin(p2wpkh), history)).toBe('spent');
        read.mockRestore();
    });

    it('lets the app draw while it reads a long history', async () => {
        let now = 0;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        const read = jest.spyOn(Transaction, 'fromHex');
        const txs = Array.from({ length: 10 }, (_, i) => {
            const tx = spend([signature, pubkey], undefined, `tx-${i}`);
            // each one takes 5 ms to read
            return {
                ...tx,
                get raw_tx_hex() {
                    now += 5;
                    return tx.raw_tx_hex;
                }
            };
        });
        const done = buildSpendHistory(txs, true);
        // stops after the first slice instead of reading all ten
        expect(read).toHaveBeenCalledTimes(2);
        expect((await done).complete).toBe(true);
        expect(read).toHaveBeenCalledTimes(10);
        read.mockRestore();
        clock.mockRestore();
    });
});
