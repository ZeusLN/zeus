import {
    DEFAULT_SHRINCS_ROTATION_THRESHOLD,
    formatPqOnionMode,
    formatPqTransportMode,
    getChannelCryptoDisplay,
    isPostQuantumChannelType,
    needsShrincsFundingRotation,
    usesShrincsFundingKey
} from './ChannelCryptoUtils';

describe('ChannelCryptoUtils', () => {
    it('classifies classical, Hashcover, and Hashstone channel crypto types', () => {
        expect(getChannelCryptoDisplay('p2wsh')?.shortBadge).toBeNull();
        expect(isPostQuantumChannelType('p2wsh')).toBe(false);
        expect(usesShrincsFundingKey('p2wsh')).toBe(false);

        expect(getChannelCryptoDisplay('p2tr')?.shortBadge).toBe('P2TR');
        expect(isPostQuantumChannelType('p2tr')).toBe(false);

        expect(getChannelCryptoDisplay('p2mr_hybrid')?.shortBadge).toBe(
            'PQ Hybrid'
        );
        expect(isPostQuantumChannelType('p2mr_hybrid')).toBe(true);
        expect(usesShrincsFundingKey('p2mr_hybrid')).toBe(true);

        expect(getChannelCryptoDisplay('p2mr_triple_bagged')?.shortBadge).toBe(
            'PQ Triple'
        );
        expect(isPostQuantumChannelType('p2mr_triple_bagged')).toBe(true);
        expect(usesShrincsFundingKey('p2mr_triple_bagged')).toBe(true);

        expect(getChannelCryptoDisplay('p2mr_ecc_p521')?.shortBadge).toBe(
            'secp + P-521'
        );
        expect(isPostQuantumChannelType('p2mr_ecc_p521')).toBe(false);
        expect(usesShrincsFundingKey('p2mr_ecc_p521')).toBe(false);

        expect(getChannelCryptoDisplay('p2mr_hashstone_tree')?.shortBadge).toBe(
            'Hashstone Tree'
        );
        expect(isPostQuantumChannelType('p2mr_hashstone_tree')).toBe(true);
        expect(usesShrincsFundingKey('p2mr_hashstone_tree')).toBe(true);

        expect(getChannelCryptoDisplay(undefined)).toBeNull();
        expect(getChannelCryptoDisplay('unknown_type')).toBeNull();
    });

    it('detects when SHRINCS-bearing channels need a key-rotation splice', () => {
        expect(
            needsShrincsFundingRotation(
                'p2wsh',
                null,
                DEFAULT_SHRINCS_ROTATION_THRESHOLD
            )
        ).toBe(false);
        expect(
            needsShrincsFundingRotation(
                'p2mr_ecc_p521',
                null,
                DEFAULT_SHRINCS_ROTATION_THRESHOLD
            )
        ).toBe(false);
        expect(
            needsShrincsFundingRotation(
                'p2mr_hybrid',
                null,
                DEFAULT_SHRINCS_ROTATION_THRESHOLD
            )
        ).toBe(true);
        expect(
            needsShrincsFundingRotation(
                'p2mr_triple_bagged',
                DEFAULT_SHRINCS_ROTATION_THRESHOLD,
                DEFAULT_SHRINCS_ROTATION_THRESHOLD
            )
        ).toBe(true);
        expect(
            needsShrincsFundingRotation(
                'p2mr_triple_bagged',
                DEFAULT_SHRINCS_ROTATION_THRESHOLD + 1,
                DEFAULT_SHRINCS_ROTATION_THRESHOLD
            )
        ).toBe(false);
    });

    it('formats PQ transport and onion policies cleanly', () => {
        expect(formatPqTransportMode('pq_preferred_with_fallback')).toContain(
            'ML-KEM-768'
        );
        expect(formatPqTransportMode('classical_only')).toBe('Classical only');
        expect(formatPqOnionMode('pq_preferred')).toContain('Hybrid ML-KEM');
        expect(formatPqOnionMode('pq_strict')).toContain('required');
    });
});
