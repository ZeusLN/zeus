import {
    DEFAULT_PQ_CHANNEL_POLICY,
    DEFAULT_SHRINCS_ROTATION_THRESHOLD,
    PQ_CHANNEL_PROTECTION_TIERS,
    formatPqOnionMode,
    formatPqTransportMode,
    getChannelCryptoDisplay,
    getChannelTierTitle,
    isMultiLeafChannelCryptoType,
    isPostQuantumChannelType,
    needsShrincsFundingRotation,
    normalizePqChannelPolicy,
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

        expect(getChannelCryptoDisplay('p2mr_hashcover_tree')?.shortBadge).toBe(
            'Hashcover Tree'
        );
        expect(isPostQuantumChannelType('p2mr_hashcover_tree')).toBe(true);
        expect(usesShrincsFundingKey('p2mr_hashcover_tree')).toBe(true);

        expect(getChannelCryptoDisplay(undefined)).toBeNull();
        expect(getChannelCryptoDisplay('unknown_type')).toBeNull();

        expect(getChannelTierTitle('p2mr_hashstone_tree')).toBe(
            'Double protection'
        );
        expect(getChannelTierTitle('p2mr_hashcover_tree')).toBe('Lowest fee');
        expect(getChannelTierTitle('p2mr_triple_bagged')).toBe(
            'Always SHRINCS'
        );
        expect(getChannelTierTitle('p2wsh')).toBe('Classical (SegWit)');
        expect(getChannelTierTitle('p2tr')).toBe('Classical (Taproot)');
        expect(getChannelTierTitle('p2mr_hybrid')).toBe('PQ Hybrid');
        expect(getChannelTierTitle(undefined)).toBe('Classical (SegWit)');
    });

    it('identifies multi-leaf channel types and normalizes channel protection tiers', () => {
        expect(PQ_CHANNEL_PROTECTION_TIERS).toEqual([
            'hashstone_preferred',
            'pq_hashcover_tree',
            'pq_triple_bagged',
            'classical'
        ]);
        expect(DEFAULT_PQ_CHANNEL_POLICY).toBe('hashstone_preferred');
        expect(normalizePqChannelPolicy(undefined)).toBe('hashstone_preferred');
        expect(normalizePqChannelPolicy('invalid')).toBe('hashstone_preferred');
        expect(normalizePqChannelPolicy('pq_hashcover_tree')).toBe(
            'pq_hashcover_tree'
        );
        expect(normalizePqChannelPolicy('pq_triple_bagged')).toBe(
            'pq_triple_bagged'
        );
        expect(normalizePqChannelPolicy('classical')).toBe('classical');

        expect(isMultiLeafChannelCryptoType('p2mr_hashstone_tree')).toBe(true);
        expect(isMultiLeafChannelCryptoType('p2mr_hashcover_tree')).toBe(true);
        expect(isMultiLeafChannelCryptoType('p2mr_triple_bagged')).toBe(false);
        expect(isMultiLeafChannelCryptoType('p2wsh')).toBe(false);
        expect(isMultiLeafChannelCryptoType(undefined)).toBe(false);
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
