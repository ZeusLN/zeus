jest.mock('./BackendUtils', () => ({
    __esModule: true,
    default: {
        getNewAddress: jest.fn()
    }
}));

import BackendUtils from './BackendUtils';
import {
    buildP2mrUpgradeTxParams,
    getShortAddressTypeLabel,
    getUtxoProtectionStatus,
    isP2mrAddress,
    resolveUpgradeTargetAddressType,
    shouldShowP2mrUpgradePrompt,
    summarizeUtxosForP2mrUpgrade
} from './P2mrUpgradeUtils';

describe('P2mrUpgradeUtils', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('detects P2MR witness v2 addresses across mainnet, testnet/signet, and regtest', () => {
        expect(
            isP2mrAddress(
                'bc1zqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq2'
            )
        ).toBe(true);
        expect(isP2mrAddress('tb1zabc123')).toBe(true);
        expect(isP2mrAddress('TB1ZABC123')).toBe(true);
        expect(isP2mrAddress('bcrt1zdef456')).toBe(true);

        expect(isP2mrAddress('tb1qexample')).toBe(false);
        expect(isP2mrAddress('bc1qexample')).toBe(false);
        expect(isP2mrAddress('bc1pexample')).toBe(false);
        expect(isP2mrAddress('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toBe(false);
        expect(isP2mrAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toBe(false);
        expect(isP2mrAddress('')).toBe(false);
        expect(isP2mrAddress(null)).toBe(false);
    });

    it('maps addresses to concise human-readable type labels', () => {
        expect(getShortAddressTypeLabel('tb1zabc')).toBe('P2MR');
        expect(getShortAddressTypeLabel('tb1qabc')).toBe('SegWit');
        expect(getShortAddressTypeLabel('bc1pabc')).toBe('Taproot');
        expect(getShortAddressTypeLabel('2Nabc')).toBe('Nested SegWit');
        expect(getShortAddressTypeLabel('3Jabc')).toBe('Nested SegWit');
        expect(getShortAddressTypeLabel('1Aabc')).toBe('Legacy');
        expect(getShortAddressTypeLabel('mabc')).toBe('Legacy');
    });

    it('computes UTXO protection status for normal and active tripwire modes', () => {
        const p2mrStatus = getUtxoProtectionStatus('tb1zabc', false);
        expect(p2mrStatus).toEqual({
            isP2mr: true,
            tone: 'green',
            iconName: 'verified-user',
            badgeLabelKey: 'views.UTXOs.p2mr.badgeProtected',
            addressTypeLabel: 'P2MR'
        });

        const classicalNormal = getUtxoProtectionStatus('tb1qabc', false);
        expect(classicalNormal).toEqual({
            isP2mr: false,
            tone: 'amber',
            iconName: 'warning',
            badgeLabelKey: 'views.UTXOs.p2mr.badgeUpgrade',
            addressTypeLabel: 'SegWit'
        });

        const classicalTripwire = getUtxoProtectionStatus('tb1qabc', true);
        expect(classicalTripwire).toEqual({
            isP2mr: false,
            tone: 'danger',
            iconName: 'error',
            badgeLabelKey: 'views.UTXOs.p2mr.badgeVulnerable',
            addressTypeLabel: 'SegWit'
        });
    });

    it('summarizes mixed P2MR and classical UTXOs accurately', () => {
        const summary = summarizeUtxosForP2mrUpgrade([
            {
                address: 'tb1zprotected1',
                getAmount: 250000,
                getOutpoint: 'aaa:0'
            },
            {
                address: 'tb1qclassical1',
                getAmount: 50000,
                getOutpoint: 'bbb:1'
            },
            {
                address: 'tb1pclassical2',
                getAmount: '75000',
                getOutpoint: 'ccc:0'
            }
        ]);

        expect(summary).toEqual({
            totalCount: 3,
            classicalCount: 2,
            p2mrCount: 1,
            classicalAmountSats: 125000,
            classicalOutpoints: ['bbb:1', 'ccc:0'],
            hasClassicalUtxos: true
        });
    });

    it('resolves target P2MR address type for upgrades', () => {
        expect(resolveUpgradeTargetAddressType('0', false)).toBe('5');
        expect(resolveUpgradeTargetAddressType(undefined, false)).toBe('5');
        expect(resolveUpgradeTargetAddressType('5', false)).toBe('5');
        expect(resolveUpgradeTargetAddressType('7', false)).toBe('7');
        expect(resolveUpgradeTargetAddressType('6', false)).toBe('6');
        expect(resolveUpgradeTargetAddressType('5', true)).toBe('6');
        expect(resolveUpgradeTargetAddressType('0', true)).toBe('6');
    });

    it('gates automatic P2MR upgrade modal cleanly', () => {
        expect(
            shouldShowP2mrUpgradePrompt({
                supportsP2mr: true,
                dismissed: false,
                classicalUtxoCount: 1,
                configuredAddressType: '5',
                tripwireModalOpen: false
            })
        ).toBe(true);

        expect(
            shouldShowP2mrUpgradePrompt({
                supportsP2mr: true,
                dismissed: false,
                classicalUtxoCount: 0,
                configuredAddressType: '0',
                tripwireModalOpen: false
            })
        ).toBe(true);

        expect(
            shouldShowP2mrUpgradePrompt({
                supportsP2mr: true,
                dismissed: false,
                classicalUtxoCount: 0,
                configuredAddressType: '5',
                tripwireModalOpen: false
            })
        ).toBe(false);

        expect(
            shouldShowP2mrUpgradePrompt({
                supportsP2mr: true,
                dismissed: true,
                classicalUtxoCount: 2,
                configuredAddressType: '0',
                tripwireModalOpen: false
            })
        ).toBe(false);

        expect(
            shouldShowP2mrUpgradePrompt({
                supportsP2mr: true,
                dismissed: false,
                classicalUtxoCount: 2,
                configuredAddressType: '0',
                tripwireModalOpen: true
            })
        ).toBe(false);

        expect(
            shouldShowP2mrUpgradePrompt({
                supportsP2mr: false,
                dismissed: false,
                classicalUtxoCount: 2,
                configuredAddressType: '0',
                tripwireModalOpen: false
            })
        ).toBe(false);
    });

    it('builds VerifyOnChain params with a fresh P2MR address and fundMax', async () => {
        (BackendUtils.getNewAddress as jest.Mock).mockResolvedValueOnce({
            address: 'tb1zfreshp2mraddress'
        });

        const result = await buildP2mrUpgradeTxParams({
            outpoints: ['tx1:0', 'tx2:1'],
            amountSats: 120000,
            configuredAddressType: '0',
            tripwireActive: false
        });

        expect(BackendUtils.getNewAddress).toHaveBeenCalledWith({ type: '5' });
        expect(result).toEqual({
            destination: 'tb1zfreshp2mraddress',
            fee: '',
            satAmount: 120000,
            amount: '120000',
            utxos: ['tx1:0', 'tx2:1'],
            account: 'default',
            additionalOutputs: [],
            fundMax: true
        });
    });
});
