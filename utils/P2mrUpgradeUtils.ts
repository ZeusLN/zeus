import BackendUtils from './BackendUtils';
import type { SecurityCueTone } from './QuantumTripwireUtils';

export interface UtxoLike {
    address?: string | null;
    getAmount?: number | string;
    amount_sat?: number | string;
    value?: number | string;
    getOutpoint?: string;
    isUnconfirmed?: boolean;
}

export interface UtxoProtectionStatus {
    isP2mr: boolean;
    tone: SecurityCueTone;
    iconName: 'verified-user' | 'warning' | 'error';
    badgeLabelKey: string;
    addressTypeLabel: string;
}

export interface P2mrUpgradeSummary {
    totalCount: number;
    classicalCount: number;
    p2mrCount: number;
    classicalAmountSats: number;
    classicalOutpoints: string[];
    hasClassicalUtxos: boolean;
}

export function isP2mrAddress(address?: string | null): boolean {
    if (!address || typeof address !== 'string') return false;
    const normalized = address.trim().toLowerCase();
    return (
        normalized.startsWith('bc1z') ||
        normalized.startsWith('tb1z') ||
        normalized.startsWith('bcrt1z')
    );
}

export function getShortAddressTypeLabel(address?: string | null): string {
    if (!address || typeof address !== 'string') return 'Classical';
    const trimmed = address.trim();
    const lower = trimmed.toLowerCase();
    if (
        lower.startsWith('bc1z') ||
        lower.startsWith('tb1z') ||
        lower.startsWith('bcrt1z')
    ) {
        return 'P2MR';
    }
    if (
        lower.startsWith('bc1q') ||
        lower.startsWith('tb1q') ||
        lower.startsWith('bcrt1q')
    ) {
        return 'SegWit';
    }
    if (
        lower.startsWith('bc1p') ||
        lower.startsWith('tb1p') ||
        lower.startsWith('bcrt1p')
    ) {
        return 'Taproot';
    }
    if (trimmed.startsWith('3') || trimmed.startsWith('2')) {
        return 'Nested SegWit';
    }
    if (
        trimmed.startsWith('1') ||
        trimmed.startsWith('m') ||
        trimmed.startsWith('n')
    ) {
        return 'Legacy';
    }
    return 'Classical';
}

export function getUtxoProtectionStatus(
    address?: string | null,
    tripwireActive: boolean = false
): UtxoProtectionStatus {
    const addressTypeLabel = getShortAddressTypeLabel(address);
    if (isP2mrAddress(address)) {
        return {
            isP2mr: true,
            tone: 'green',
            iconName: 'verified-user',
            badgeLabelKey: 'views.UTXOs.p2mr.badgeProtected',
            addressTypeLabel
        };
    }

    return {
        isP2mr: false,
        tone: tripwireActive ? 'danger' : 'amber',
        iconName: tripwireActive ? 'error' : 'warning',
        badgeLabelKey: tripwireActive
            ? 'views.UTXOs.p2mr.badgeVulnerable'
            : 'views.UTXOs.p2mr.badgeUpgrade',
        addressTypeLabel
    };
}

function getUtxoAmountNumber(utxo: UtxoLike): number {
    const raw = utxo.getAmount ?? utxo.amount_sat ?? utxo.value ?? 0;
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 ? num : 0;
}

export function summarizeUtxosForP2mrUpgrade(
    utxos: UtxoLike[] | null | undefined
): P2mrUpgradeSummary {
    const list = Array.isArray(utxos) ? utxos : [];
    let classicalCount = 0;
    let p2mrCount = 0;
    let classicalAmountSats = 0;
    const classicalOutpoints: string[] = [];

    for (const utxo of list) {
        if (!utxo?.address) continue;
        if (isP2mrAddress(utxo.address)) {
            p2mrCount += 1;
        } else {
            classicalCount += 1;
            classicalAmountSats += getUtxoAmountNumber(utxo);
            if (utxo.getOutpoint) {
                classicalOutpoints.push(utxo.getOutpoint);
            }
        }
    }

    return {
        totalCount: classicalCount + p2mrCount,
        classicalCount,
        p2mrCount,
        classicalAmountSats,
        classicalOutpoints,
        hasClassicalUtxos: classicalCount > 0
    };
}

export function resolveUpgradeTargetAddressType(
    configuredAddressType?: string | null,
    tripwireActive: boolean = false
): string {
    if (tripwireActive) {
        return '6';
    }
    if (
        configuredAddressType === '5' ||
        configuredAddressType === '6' ||
        configuredAddressType === '7'
    ) {
        return configuredAddressType;
    }
    return '5';
}

export function shouldShowP2mrUpgradePrompt(params: {
    supportsP2mr: boolean;
    dismissed?: boolean;
    classicalUtxoCount: number;
    configuredAddressType?: string | null;
    tripwireModalOpen: boolean;
}): boolean {
    if (!params.supportsP2mr || params.dismissed || params.tripwireModalOpen) {
        return false;
    }
    return (
        params.classicalUtxoCount > 0 || params.configuredAddressType === '0'
    );
}

export interface VerifyOnChainUpgradeParams {
    destination: string;
    fee: string;
    satAmount: number;
    amount: string;
    utxos: string[];
    account: string;
    additionalOutputs: any[];
    fundMax: boolean;
}

export async function buildP2mrUpgradeTxParams(params: {
    outpoints: string[];
    amountSats: number;
    configuredAddressType?: string | null;
    tripwireActive?: boolean;
    account?: string;
}): Promise<VerifyOnChainUpgradeParams> {
    const targetType = resolveUpgradeTargetAddressType(
        params.configuredAddressType,
        Boolean(params.tripwireActive)
    );
    const response = await BackendUtils.getNewAddress({ type: targetType });
    const destination = response?.address;
    if (!destination || typeof destination !== 'string') {
        throw new Error('Could not generate a P2MR destination address');
    }

    return {
        destination,
        fee: '',
        satAmount: params.amountSats,
        amount: params.amountSats.toString(),
        utxos: params.outpoints,
        account: params.account || 'default',
        additionalOutputs: [],
        fundMax: true
    };
}
