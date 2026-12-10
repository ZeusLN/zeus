import { lnrpc, walletrpc } from '../proto/lightning';
import {
    ClosureType,
    CommitmentType,
    FailureCode,
    HTLCStatus,
    Initiator,
    PaymentFailureReason,
    PaymentStatus,
    WalletAddressType,
    WalletState
} from './LnrpcEnums';

const PAIRS: Array<
    [string, Record<string | number, any>, Record<string | number, any>]
> = [
    ['WalletAddressType', WalletAddressType, walletrpc.AddressType],
    ['PaymentStatus', PaymentStatus, lnrpc.Payment.PaymentStatus],
    ['HTLCStatus', HTLCStatus, lnrpc.HTLCAttempt.HTLCStatus],
    ['PaymentFailureReason', PaymentFailureReason, lnrpc.PaymentFailureReason],
    ['FailureCode', FailureCode, lnrpc.Failure.FailureCode],
    ['Initiator', Initiator, lnrpc.Initiator],
    ['CommitmentType', CommitmentType, lnrpc.CommitmentType],
    ['ClosureType', ClosureType, lnrpc.ChannelCloseSummary.ClosureType],
    ['WalletState', WalletState, lnrpc.WalletState]
];

describe('LnrpcEnums parity with proto/lightning', () => {
    it.each(PAIRS)(
        '%s matches proto/lightning forward and reverse mappings exactly',
        (_name, localEnum, protoEnum) => {
            const protoNames = Object.keys(protoEnum).filter((k) =>
                Number.isNaN(Number(k))
            );
            const localNames = Object.keys(localEnum).filter((k) =>
                Number.isNaN(Number(k))
            );

            expect(localNames.sort()).toEqual(protoNames.sort());

            for (const key of protoNames) {
                const value = protoEnum[key];
                expect(localEnum[key]).toBe(value);
                // Reverse numeric lookup (e.g. CommitmentType[7] -> 'TAPROOT')
                expect(localEnum[value]).toBe(protoEnum[value]);
            }
        }
    );
});
