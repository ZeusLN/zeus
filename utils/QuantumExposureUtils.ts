import { address, crypto, networks, script, Transaction } from 'bitcoinjs-lib';

import type Utxo from '../models/Utxo';

// Why a coin's public key can, or can't, be read from the blockchain:
// - 'visible': the output itself holds the key (Taproot, pay-to-public-key)
// - 'spent': an earlier spend from the same address published it
// - 'none': the wallet's full history holds no spend from the address
// - 'unknown': the history can't settle it
export type KeyExposure = 'visible' | 'spent' | 'none' | 'unknown';

export const isKeyExposed = (exposure: KeyExposure) =>
    exposure === 'visible' || exposure === 'spent';

// The parts of a wallet transaction that show which addresses it spent from
export interface SpendTransaction {
    tx_hash?: string;
    raw_tx_hex?: string;
    previous_outpoints?: Array<{ outpoint: string }>;
    output_details?: Array<{
        address?: string;
        pk_script?: string;
        output_index?: string | number;
    }>;
}

export interface SpendHistory {
    // output scripts, in hex, whose public key a spend published
    exposedScripts: ReadonlySet<string>;
    // script hashes a spend opened, without telling whose keys they hold
    revealedScripts: ReadonlySet<string>;
    // whether every spend the wallet made is covered
    complete: boolean;
}

type Output = Partial<Pick<Utxo, 'address' | 'pk_script' | 'scriptpubkey'>>;

const KEY_IN_OUTPUT =
    /^(5120[0-9a-f]{64}|21(02|03)[0-9a-f]{64}ac|4104[0-9a-f]{128}ac)$/;
const KEY_HASH = /^(0014[0-9a-f]{40}|76a914[0-9a-f]{40}88ac)$/;
const SCRIPT_HASH = /^(a914[0-9a-f]{40}87|0020[0-9a-f]{64})$/;

const scriptForAddress = (value: string): string | undefined => {
    try {
        // toOutputScript needs an ECC library for Taproot, and a network,
        // which the prefix already tells
        if (/^(bc|tb|bcrt)1/i.test(value)) {
            const { version, data } = address.fromBech32(value);
            const program = data.toString('hex');
            if (version === 0 && data.length === 20) return `0014${program}`;
            if (version === 0 && data.length === 32) return `0020${program}`;
            if (version === 1 && data.length === 32) return `5120${program}`;
            return undefined;
        }
        const network = /^[13]/.test(value)
            ? networks.bitcoin
            : networks.testnet;
        return address.toOutputScript(value, network).toString('hex');
    } catch {
        return undefined;
    }
};

// The script is at hand on LND and Core Lightning. Decoding an address costs
// far more, so it is only for coins that come without one (LDK Node).
const scriptForOutput = ({
    address: value,
    pk_script,
    scriptpubkey
}: Output): string | undefined =>
    (pk_script || scriptpubkey)?.toLowerCase() ||
    (value ? scriptForAddress(value) : undefined);

const isPublicKey = (data: Buffer) =>
    (data.length === 33 && (data[0] === 2 || data[0] === 3)) ||
    (data.length === 65 && data[0] === 4);

const parseTransaction = (hex?: string): Transaction | undefined => {
    if (!hex) return undefined;
    try {
        return Transaction.fromHex(hex);
    } catch {
        return undefined;
    }
};

// The scripts one transaction's inputs give away
interface Spend {
    exposed: string[];
    revealed: string[];
}

// Read transactions by hash. A mined or broadcast spend never changes, so a
// refresh only has to read the new ones.
export type SpendCache = Map<string, Spend>;

const readSpend = (tx: Transaction): Spend => {
    const exposed: string[] = [];
    const revealed: string[] = [];

    const addPublicKey = (key: Buffer) => {
        const hash = crypto.hash160(key).toString('hex');
        exposed.push(`0014${hash}`, `76a914${hash}88ac`);
    };

    for (const { script: scriptSig, witness } of tx.ins) {
        const witnessItem = witness[witness.length - 1];
        if (witness.length === 2 && isPublicKey(witnessItem)) {
            addPublicKey(witnessItem);
        } else if (witness.length > 1) {
            const hash = crypto.sha256(witnessItem).toString('hex');
            revealed.push(`0020${hash}`);
        }

        // native SegWit and Taproot inputs have none
        if (scriptSig.length === 0) continue;
        const pushed = script.decompile(scriptSig)?.pop();
        if (!Buffer.isBuffer(pushed)) continue;
        if (isPublicKey(pushed)) {
            addPublicKey(pushed);
            continue;
        }
        const nested = `a914${crypto.hash160(pushed).toString('hex')}87`;
        // nested SegWit: the witness above published the key
        const isNested = /^0014[0-9a-f]{40}$/.test(pushed.toString('hex'));
        (isNested ? exposed : revealed).push(nested);
    }

    return { exposed, revealed };
};

// How long to read transactions before letting the app draw a frame
const SLICE_MS = 8;

const nextFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// Collects the addresses the wallet has spent from. A spend carries the
// public key in its own inputs, so the transaction that funded the address
// is not needed. Pass complete only when transactions is the whole history.
// Works in short slices, so a long history does not freeze the screen.
export const buildSpendHistory = async (
    transactions: SpendTransaction[],
    complete: boolean,
    cache: SpendCache = new Map()
): Promise<SpendHistory> => {
    const exposedScripts = new Set<string>();
    const revealedScripts = new Set<string>();
    const unreadOutpoints = new Set<string>();
    let allRead = true;
    let sliceStart = Date.now();

    for (const tx of transactions) {
        let spend = tx.tx_hash ? cache.get(tx.tx_hash) : undefined;
        if (!spend) {
            if (Date.now() - sliceStart >= SLICE_MS) {
                await nextFrame();
                sliceStart = Date.now();
            }
            const parsed = parseTransaction(tx.raw_tx_hex);
            if (!parsed) {
                allRead = false;
                tx.previous_outpoints?.forEach(({ outpoint }) =>
                    unreadOutpoints.add(outpoint)
                );
                continue;
            }
            spend = readSpend(parsed);
            if (tx.tx_hash) cache.set(tx.tx_hash, spend);
        }
        spend.exposed.forEach((hex) => exposedScripts.add(hex));
        spend.revealed.forEach((hex) => revealedScripts.add(hex));
    }

    // Without the raw transaction, the spent outputs still name the address
    // when the transaction that created them is in the history too
    if (unreadOutpoints.size > 0) {
        for (const tx of transactions) {
            tx.output_details?.forEach((output) => {
                // protobuf leaves out an index of 0
                const outpoint = `${tx.tx_hash}:${output.output_index ?? 0}`;
                if (!unreadOutpoints.has(outpoint)) return;
                const hex = scriptForOutput(output);
                if (!hex) return;
                (KEY_HASH.test(hex) ? exposedScripts : revealedScripts).add(
                    hex
                );
            });
        }
    }

    return {
        exposedScripts,
        revealedScripts,
        complete: complete && allRead
    };
};

export const getKeyExposure = (
    utxo: Output,
    history?: SpendHistory
): KeyExposure => {
    const hex = scriptForOutput(utxo);
    if (!hex) return 'unknown';
    if (KEY_IN_OUTPUT.test(hex)) return 'visible';
    if (!history) return 'unknown';
    if (history.exposedScripts.has(hex)) return 'spent';
    if (history.revealedScripts.has(hex) || !history.complete) {
        return 'unknown';
    }
    return KEY_HASH.test(hex) || SCRIPT_HASH.test(hex) ? 'none' : 'unknown';
};
