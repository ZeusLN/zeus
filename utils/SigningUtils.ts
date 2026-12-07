import { secp256k1 } from '@noble/curves/secp256k1.js';

export function getCompressedPublicKeyHex(privKey: Uint8Array): string {
    return Buffer.from(secp256k1.getPublicKey(privKey, true)).toString('hex');
}

export function ecdsaSignDERHex(hash: Uint8Array, privKey: Uint8Array): string {
    return Buffer.from(
        secp256k1.sign(hash, privKey, {
            prehash: false,
            lowS: true,
            format: 'der'
        })
    ).toString('hex');
}
