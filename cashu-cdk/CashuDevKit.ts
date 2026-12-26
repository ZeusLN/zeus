/**
 * CashuDevKit - React Native Bridge Module
 *
 * Provides a typed TypeScript interface to the native CDK FFI bindings
 * for both iOS (Swift) and Android (Kotlin).
 */

import { NativeModules } from 'react-native';
import {
    CDKProof,
    CDKProofWithY,
    CDKToken,
    CDKPaymentRequest,
    CDKMintInfo,
    CDKMintContact,
    CDKKeyset,
    CDKMintQuote,
    CDKMeltQuote,
    CDKMelted,
    CDKPartialMelted,
    CDKSpendingConditions,
    CDKSendKind,
    CDKSendOptions,
    CDKPreparedSend,
    CDKReceiveOptions,
    CDKProofState,
    CDKRecoveryReport,
    CDKOnDemandMintRecovery,
    CDKTransaction,
    CDKTransactionDirection,
    CDKErrorType,
    CDKError,
    CashuDevKitNativeModule
} from './types';
import { sha256StringToHex } from '../utils/HashingUtils';
import { parseCashuDevKitError } from '../utils/ErrorUtils';
import MintOperationGate, { normalizeMintKey } from './MintOperationGate';

const { CashuDevKitModule } = NativeModules as unknown as {
    CashuDevKitModule: CashuDevKitNativeModule;
};

// Upper bounds for the text a mint serves in its info. Names and short
// identifiers are cut to the short length, free text to the long one. An
// icon URL longer than the long length is dropped, since a cut URL is useless.
const MINT_INFO_SHORT_TEXT_LENGTH = 256;
const MINT_INFO_LONG_TEXT_LENGTH = 10000;
const MINT_INFO_MAX_LIST_ENTRIES = 50;

const asText = (value: unknown, maxLength: number): string | undefined =>
    typeof value === 'string' ? value.slice(0, maxLength) : undefined;

/**
 * Parse a mint's answer to GET /v1/info. The native modules pass the body on
 * as the mint sent it, and screens call string and array methods on these
 * members while rendering. Keep only the members of CDKMintInfo, each only
 * with the type declared there and with bounded length.
 */
export function parseMintInfo(json: string): CDKMintInfo | null {
    const info = JSON.parse(json);
    if (typeof info !== 'object' || info === null || Array.isArray(info)) {
        return null;
    }

    const hasNuts =
        typeof info.nuts === 'object' &&
        info.nuts !== null &&
        !Array.isArray(info.nuts);
    // The Mint screen shows a pill per key, so keep only NUT numbers, a
    // bounded count of them, without their values
    const nuts: Record<string, any> = {};
    if (hasNuts) {
        Object.keys(info.nuts)
            .filter((key) => /^\d{1,3}$/.test(key))
            .slice(0, MINT_INFO_MAX_LIST_ENTRIES)
            .forEach((key) => {
                nuts[key] = {};
            });
    }
    // NUT-15 is the only entry read by the app: a list of methods, either
    // bare or under a `methods` key
    const nut15 = hasNuts ? info.nuts['15'] : undefined;
    if (nut15 !== undefined) {
        const methods = Array.isArray(nut15) ? nut15 : nut15?.methods;
        nuts['15'] = (Array.isArray(methods) ? methods : [])
            .filter(
                (method: any) =>
                    typeof method?.method === 'string' &&
                    typeof method?.unit === 'string'
            )
            .slice(0, MINT_INFO_MAX_LIST_ENTRIES)
            .map((method: any) => ({
                method: method.method.slice(0, MINT_INFO_SHORT_TEXT_LENGTH),
                unit: method.unit.slice(0, MINT_INFO_SHORT_TEXT_LENGTH)
            }));
    }

    const iconUrl = typeof info.icon_url === 'string' ? info.icon_url : '';

    return {
        name: asText(info.name, MINT_INFO_SHORT_TEXT_LENGTH),
        pubkey: asText(info.pubkey, MINT_INFO_SHORT_TEXT_LENGTH),
        version: asText(info.version, MINT_INFO_SHORT_TEXT_LENGTH),
        description: asText(info.description, MINT_INFO_LONG_TEXT_LENGTH),
        description_long: asText(
            info.description_long,
            MINT_INFO_LONG_TEXT_LENGTH
        ),
        contact: Array.isArray(info.contact)
            ? info.contact
                  .filter(
                      (contact: any) =>
                          typeof contact?.method === 'string' &&
                          typeof contact?.info === 'string'
                  )
                  .slice(0, MINT_INFO_MAX_LIST_ENTRIES)
                  .map((contact: CDKMintContact) => ({
                      method: contact.method.slice(
                          0,
                          MINT_INFO_SHORT_TEXT_LENGTH
                      ),
                      info: contact.info.slice(0, MINT_INFO_LONG_TEXT_LENGTH)
                  }))
            : undefined,
        motd: asText(info.motd, MINT_INFO_LONG_TEXT_LENGTH),
        icon_url:
            iconUrl && iconUrl.length <= MINT_INFO_LONG_TEXT_LENGTH
                ? iconUrl
                : undefined,
        nuts: hasNuts ? nuts : undefined
    };
}

/**
 * Map native error messages to CDK error types
 */
export function mapCDKError(error: any): CDKError {
    const message = parseCashuDevKitError(error);
    const normalizedMessage = message.toLowerCase();

    if (
        normalizedMessage.includes('11000') &&
        normalizedMessage.includes('quote amount not as requested')
    ) {
        return { type: CDKErrorType.MultiMintQuoteRejected, message };
    }

    if (
        message.includes('Insufficient funds') ||
        message.includes('insufficient')
    ) {
        return { type: CDKErrorType.InsufficientFunds, message };
    }
    if (message.includes('Payment failed')) {
        return { type: CDKErrorType.PaymentFailed, message };
    }
    if (message.includes('Payment pending') || message.includes('pending')) {
        return { type: CDKErrorType.PaymentPending, message };
    }
    if (
        message.includes('Invalid token') ||
        message.includes('invalid token')
    ) {
        return { type: CDKErrorType.InvalidToken, message };
    }
    // CDK reports a request that got no usable HTTP response as
    // "Http transport error None: error sending request for url (...)",
    // which contains neither word below and would fall through to the
    // 'url' check. The native modules already tag those NETWORK_ERROR via
    // the rejection code; the text match covers errors that lost the code.
    if (
        error?.code === 'NETWORK_ERROR' ||
        normalizedMessage.includes('http transport error none') ||
        normalizedMessage.includes('network') ||
        normalizedMessage.includes('connection')
    ) {
        return { type: CDKErrorType.Network, message };
    }
    if (message.includes('database') || message.includes('sqlite')) {
        return { type: CDKErrorType.Database, message };
    }
    if (message.includes('mnemonic')) {
        return { type: CDKErrorType.InvalidMnemonic, message };
    }
    if (message.includes('url') || message.includes('URL')) {
        return { type: CDKErrorType.InvalidUrl, message };
    }
    if (message.includes('keyset')) {
        return { type: CDKErrorType.KeysetUnknown, message };
    }
    if (message.includes('unit')) {
        return { type: CDKErrorType.UnitNotSupported, message };
    }
    if (message.includes('expired')) {
        return { type: CDKErrorType.QuoteExpired, message };
    }
    if (message.includes('not paid') || message.includes('unpaid')) {
        return { type: CDKErrorType.QuoteNotPaid, message };
    }

    return { type: CDKErrorType.Generic, message };
}

const P2PK_DATA_KEYS = [
    'pubkey',
    'locktime',
    'pubkeys',
    'refund_keys',
    'num_sigs',
    'num_sigs_refund',
    'sig_flag'
];

/**
 * The native modules only convert P2PK conditions with a pubkey. Refuse
 * anything else before the native call so a requested lock can never turn
 * into an unlocked bearer token. HTLC is not wired up on either platform.
 * Optional fields that are present but invalid are refused too, matching
 * the native parsers, instead of being dropped. So are unknown fields
 * (e.g. a camelCase numSigs), which the native parsers would ignore.
 *
 * Throws a Generic CDKError. Call it outside the try blocks that end in
 * mapCDKError: "spending" contains "pending", so mapCDKError would
 * classify these messages as PaymentPending.
 */
function assertSupportedConditions(conditions: CDKSpendingConditions): void {
    const fail = (message: string): never => {
        const error: CDKError = { type: CDKErrorType.Generic, message };
        throw error;
    };
    const kind = (conditions as any)?.kind;
    if (kind !== 'P2PK') {
        fail(`Unsupported spending condition kind: ${kind}`);
    }
    const data = (conditions as any).data;
    const pubkey = data?.pubkey;
    if (typeof pubkey !== 'string' || pubkey.length === 0) {
        fail('P2PK spending conditions require a pubkey');
    }
    const unknownKey = Object.keys(data)
        .sort()
        .find((key) => !P2PK_DATA_KEYS.includes(key));
    if (unknownKey !== undefined) {
        fail(`Unsupported P2PK field: ${unknownKey}`);
    }
    for (const key of ['locktime', 'num_sigs', 'num_sigs_refund']) {
        const value = data[key];
        if (value == null) continue;
        const valid =
            typeof value === 'number'
                ? Number.isSafeInteger(value) && value >= 0
                : typeof value === 'string' && /^\d+$/.test(value);
        if (!valid) {
            fail(`${key} must be a non-negative integer`);
        }
    }
    for (const key of ['pubkeys', 'refund_keys']) {
        const value = data[key];
        if (value == null) continue;
        if (!Array.isArray(value)) {
            fail(`${key} must be an array`);
        }
        // Array.from turns holes into undefined; some() and every() skip them
        if (
            Array.from(value).some(
                (k) => typeof k !== 'string' || k.length === 0
            )
        ) {
            fail(`${key} entries must be non-empty strings`);
        }
    }
    const sigFlag = data.sig_flag;
    if (sigFlag != null && sigFlag !== 'SigInputs' && sigFlag !== 'SigAll') {
        fail(`Unsupported sig_flag: ${sigFlag}`);
    }
}

/**
 * CashuDevKit class providing high-level wallet operations
 */
class CashuDevKit {
    private initialized: boolean = false;

    // Operations that create or drive CDK sagas run through this gate so
    // that saga recovery never runs alongside them on the same mint
    private gate = new MintOperationGate();
    // One gate per wallet database, keyed by a hash of the mnemonic: the
    // native module derives the database path from the mnemonic, so
    // initializing the same wallet again reopens the same sagas
    private gates = new Map<string, MintOperationGate>();
    // Bumped before swapping or tearing down the native wallet handles so
    // multi-step flows (e.g. restoreLostProofs) stop before acting on another
    // wallet's repository
    private walletGeneration = 0;

    /**
     * Check if native module is available
     */
    isAvailable(): boolean {
        return CashuDevKitModule != null;
    }

    /**
     * Check if wallet is initialized
     */
    isInitialized(): boolean {
        return this.initialized;
    }

    // ========================================================================
    // Wallet Management
    // ========================================================================

    /**
     * Initialize the wallet with a BIP39 mnemonic
     * @param mnemonic - Space-separated BIP39 mnemonic words
     * @param unit - Currency unit ('sat' or 'msat'), defaults to 'sat'
     */
    async initializeWallet(
        mnemonic: string,
        unit: string = 'sat'
    ): Promise<void> {
        this.walletGeneration++;
        try {
            await CashuDevKitModule.initializeWallet(mnemonic, unit);
            // Operations still running on this wallet's database keep
            // holding off recovery after it is initialized again, while
            // those on another wallet do not hold up recovery on this one
            const walletKey = sha256StringToHex(mnemonic);
            let gate = this.gates.get(walletKey);
            if (!gate) {
                gate = new MintOperationGate();
                this.gates.set(walletKey, gate);
            }
            this.gate = gate;
            this.initialized = true;
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Add a mint to the wallet
     * @param mintUrl - The mint's URL
     * @param targetProofCount - Optional target number of proofs to maintain (0 = use default)
     */
    async addMint(mintUrl: string, targetProofCount?: number): Promise<void> {
        try {
            // Pass 0 as sentinel for "use default" since RN requires non-null NSNumber
            await CashuDevKitModule.addMint(mintUrl, targetProofCount ?? 0);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Remove a mint from the wallet
     * @param mintUrl - The mint's URL to remove
     */
    async removeMint(mintUrl: string): Promise<void> {
        try {
            await CashuDevKitModule.removeMint(mintUrl);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Get list of all configured mint URLs
     */
    async getMintUrls(): Promise<string[]> {
        try {
            return await CashuDevKitModule.getMintUrls();
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    // ========================================================================
    // Balance Operations
    // ========================================================================

    /**
     * Get total balance across all mints
     */
    async getTotalBalance(): Promise<number> {
        try {
            return await CashuDevKitModule.getTotalBalance();
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Get balance per mint
     * @returns Record mapping mint URL to balance in sats
     */
    async getBalances(): Promise<Record<string, number>> {
        try {
            const json = await CashuDevKitModule.getBalances();
            const parsed = JSON.parse(json) as Record<string, string | number>;

            return Object.fromEntries(
                Object.entries(parsed).map(([mintUrl, balance]) => [
                    mintUrl,
                    Number(balance)
                ])
            );
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    // ========================================================================
    // Mint Info
    // ========================================================================

    /**
     * Fetch mint information
     * @param mintUrl - The mint's URL
     */
    async fetchMintInfo(mintUrl: string): Promise<CDKMintInfo | null> {
        try {
            const json = await CashuDevKitModule.fetchMintInfo(mintUrl);
            return json ? parseMintInfo(json) : null;
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Get the keysets stored locally for a mint. Does not contact the mint:
     * an empty array means no keysets are stored (e.g. the mint was never
     * added), not that the mint has no keysets.
     * @param mintUrl - The mint's URL
     */
    async getMintKeysets(mintUrl: string): Promise<CDKKeyset[]> {
        try {
            const json = await CashuDevKitModule.getMintKeysets(mintUrl);
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    // ========================================================================
    // Mint Quotes (Receiving ecash)
    // ========================================================================

    /**
     * Create a mint quote (Lightning invoice to receive ecash)
     * @param mintUrl - The mint's URL
     * @param amount - Amount in sats
     * @param description - Optional invoice description
     */
    async createMintQuote(
        mintUrl: string,
        amount: number,
        description?: string
    ): Promise<CDKMintQuote> {
        try {
            const json = await CashuDevKitModule.createMintQuote(
                mintUrl,
                amount,
                description
            );
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Check status of a mint quote. For a quote a mint saga holds, CDK
     * resumes that saga, so this goes through the gate like a mint.
     * @param mintUrl - The mint's URL
     * @param quoteId - The quote ID
     */
    async checkMintQuote(
        mintUrl: string,
        quoteId: string
    ): Promise<CDKMintQuote> {
        return this.gate.runOperation(mintUrl, async () => {
            try {
                const json = await CashuDevKitModule.checkMintQuote(
                    mintUrl,
                    quoteId
                );
                return JSON.parse(json);
            } catch (error) {
                throw mapCDKError(error);
            }
        });
    }

    /**
     * Check status of an external mint quote directly from the mint's HTTP API.
     * This bypasses CDK's local database check and works for quotes created
     * externally (e.g., by ZeusPay server).
     * @param mintUrl - The mint's URL
     * @param quoteId - The quote ID
     */
    async checkExternalMintQuote(
        mintUrl: string,
        quoteId: string
    ): Promise<CDKMintQuote & { pubkey?: string }> {
        try {
            const json = await CashuDevKitModule.checkExternalMintQuote(
                mintUrl,
                quoteId
            );
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Add an external mint quote to CDK's database.
     * This allows minting from quotes created externally (e.g., by ZeusPay server).
     * Must be called before mintExternal for quotes not in CDK's database.
     * @param mintUrl - The mint's URL
     * @param quoteId - The quote ID
     * @param amount - The amount in sats
     * @param request - The Lightning invoice / payment request
     * @param state - The quote state (UNPAID, PAID, PENDING, ISSUED)
     * @param expiry - The quote expiry timestamp
     * @param secretKey - Optional hex-encoded secret key for P2PK-locked quotes
     */
    async addExternalMintQuote(
        mintUrl: string,
        quoteId: string,
        amount: number,
        request: string,
        state: string,
        expiry: number,
        secretKey?: string
    ): Promise<boolean> {
        try {
            return await CashuDevKitModule.addExternalMintQuote(
                mintUrl,
                quoteId,
                amount,
                request,
                state,
                expiry,
                secretKey
            );
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Mint tokens from an external quote.
     * Note: You must call addExternalMintQuote first if the quote is not in CDK's database.
     * @param mintUrl - The mint's URL
     * @param quoteId - The quote ID
     * @param amount - The amount in sats
     */
    async mintExternal(
        mintUrl: string,
        quoteId: string,
        amount: number
    ): Promise<CDKProof[]> {
        return this.gate.runOperation(mintUrl, async () => {
            try {
                const json = await CashuDevKitModule.mintExternal(
                    mintUrl,
                    quoteId,
                    amount
                );
                return JSON.parse(json);
            } catch (error) {
                throw mapCDKError(error);
            }
        });
    }

    /**
     * Mint proofs from a paid quote
     * @param mintUrl - The mint's URL
     * @param quoteId - The quote ID
     * @param conditions - Optional spending conditions (P2PK)
     */
    async mint(
        mintUrl: string,
        quoteId: string,
        conditions?: CDKSpendingConditions
    ): Promise<CDKProof[]> {
        if (conditions != null) assertSupportedConditions(conditions);
        return this.gate.runOperation(mintUrl, async () => {
            try {
                const json = await CashuDevKitModule.mint(
                    mintUrl,
                    quoteId,
                    conditions ? JSON.stringify(conditions) : undefined
                );
                return JSON.parse(json);
            } catch (error) {
                throw mapCDKError(error);
            }
        });
    }

    // ========================================================================
    // Melt Quotes (Paying Lightning invoices)
    // ========================================================================

    /**
     * Create a melt quote (fee estimate for paying a Lightning invoice)
     * @param mintUrl - The mint's URL
     * @param request - BOLT11 invoice or BOLT12 offer
     * @param options - Optional melt options
     */
    async createMeltQuote(
        mintUrl: string,
        request: string,
        options?: any
    ): Promise<CDKMeltQuote> {
        try {
            const json = await CashuDevKitModule.createMeltQuote(
                mintUrl,
                request,
                options ? JSON.stringify(options) : undefined
            );
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Check status of a melt quote. For a quote a melt saga holds, CDK
     * resumes that saga, so this goes through the gate like a melt.
     * @param mintUrl - The mint's URL
     * @param quoteId - The quote ID
     */
    async checkMeltQuote(
        mintUrl: string,
        quoteId: string
    ): Promise<CDKMeltQuote> {
        return this.gate.runOperation(mintUrl, async () => {
            try {
                const json = await CashuDevKitModule.checkMeltQuote(
                    mintUrl,
                    quoteId
                );
                return JSON.parse(json);
            } catch (error) {
                throw mapCDKError(error);
            }
        });
    }

    /**
     * Execute melt (pay Lightning invoice using ecash)
     * @param mintUrl - The mint's URL
     * @param quoteId - The melt quote ID (from createMeltQuote)
     */
    async melt(mintUrl: string, quoteId: string): Promise<CDKMelted> {
        return this.gate.runOperation(mintUrl, async () => {
            try {
                const json = await CashuDevKitModule.melt(mintUrl, quoteId);
                return JSON.parse(json);
            } catch (error) {
                throw mapCDKError(error);
            }
        });
    }

    /**
     * Execute a partial melt from a specific mint.
     * Creates its own MPP melt quote with the mint to get the actual fee,
     * then lets CDK select proofs for the partial amount plus fee reserve.
     * The result carries that quote's id as quote_id, plus its fee_reserve
     * and expiry.
     * @param mintUrl - The mint to melt from
     * @param bolt11 - The BOLT11 invoice to pay
     * @param mppAmountMsat - Partial amount in millisats for this mint
     */
    async meltPartial(
        mintUrl: string,
        bolt11: string,
        mppAmountMsat: number
    ): Promise<CDKPartialMelted> {
        return this.gate.runOperation(mintUrl, async () => {
            try {
                const json = await CashuDevKitModule.meltPartial(
                    mintUrl,
                    bolt11,
                    mppAmountMsat
                );
                return JSON.parse(json);
            } catch (error) {
                throw mapCDKError(error);
            }
        });
    }

    // ========================================================================
    // Token Operations (Send/Receive)
    // ========================================================================

    /**
     * Prepare a send operation (creates proofs for sending). Private so that
     * prepare and confirm only run together inside send's gated operation:
     * recovery compensates a send saga left between the two.
     * @param mintUrl - The mint's URL
     * @param amount - Amount in sats to send
     * @param options - Send options (memo, conditions, etc.)
     * @returns Prepared send info (id, amount, fee)
     */
    private async prepareSend(
        mintUrl: string,
        amount: number,
        options?: CDKSendOptions
    ): Promise<CDKPreparedSend> {
        if (options?.conditions != null) {
            assertSupportedConditions(options.conditions);
        }
        try {
            const result = await CashuDevKitModule.prepareSend(
                mintUrl,
                amount,
                options ? JSON.stringify(options) : undefined
            );
            // Native module returns JSON string with { id, amount, fee }
            const parsed = JSON.parse(result);
            if (typeof parsed === 'object' && parsed.id) {
                return parsed;
            }
            // Fallback for older native module returning plain ID string
            return { id: result, amount, fee: 0 };
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Confirm and finalize a prepared send, returning the token
     * @param preparedSendId - ID from prepareSend
     * @param memo - Optional memo to include in token
     */
    private async confirmSend(
        preparedSendId: string,
        memo?: string
    ): Promise<CDKToken> {
        try {
            const json = await CashuDevKitModule.confirmSend(
                preparedSendId,
                memo
            );
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Convenience method: send tokens in one step
     * @param mintUrl - The mint's URL
     * @param amount - Amount in sats
     * @param memo - Optional memo
     * @param conditions - Optional P2PK conditions
     * @param sendKind - Send kind (OnlineExact, OfflineExact, etc.)
     * @param tolerance - Tolerance amount for tolerance modes
     */
    async send(
        mintUrl: string,
        amount: number,
        memo?: string,
        conditions?: CDKSpendingConditions,
        sendKind: CDKSendKind = 'OnlineExact',
        tolerance?: number
    ): Promise<CDKToken> {
        const options: CDKSendOptions = {
            send_kind: sendKind,
            include_fee: true,
            conditions,
            tolerance,
            memo: memo ? { memo, include_memo: true } : undefined
        };

        // Recovery compensates a send saga left between prepare and
        // confirm, so both steps run as one operation
        return this.gate.runOperation(mintUrl, async () => {
            const prepared = await this.prepareSend(mintUrl, amount, options);
            return await this.confirmSend(prepared.id, memo);
        });
    }

    /**
     * Get encoded token string from a send operation
     * Convenience wrapper that returns just the encoded string
     * @param mintUrl - The mint's URL
     * @param amount - Amount in sats
     * @param memo - Optional memo
     */
    async getEncodedToken(
        mintUrl: string,
        amount: number,
        memo?: string
    ): Promise<string> {
        const token = await this.send(mintUrl, amount, memo);
        return token.encoded;
    }

    /**
     * Get balance for a specific mint
     * @param mintUrl - The mint's URL
     */
    async getMintBalance(mintUrl: string): Promise<number> {
        const balances = await this.getBalances();
        return balances[mintUrl] || 0;
    }

    /**
     * Receive an ecash token
     * @param encodedToken - The encoded cashu token string
     * @param options - Receive options (signing keys for P2PK, preimages for HTLC)
     * @returns Amount received in sats
     */
    async receive(
        encodedToken: string,
        options?: CDKReceiveOptions
    ): Promise<number> {
        const receive = async () => {
            try {
                return await CashuDevKitModule.receive(
                    encodedToken,
                    options ? JSON.stringify(options) : undefined
                );
            } catch (error) {
                throw mapCDKError(error);
            }
        };

        // The receive saga belongs to the token's mint
        let mintUrl: string | undefined;
        try {
            mintUrl = (await this.decodeToken(encodedToken)).mint_url;
        } catch (_e) {
            // CDK rejects a token it cannot decode without creating a saga
        }
        return mintUrl ? this.gate.runOperation(mintUrl, receive) : receive();
    }

    // ========================================================================
    // Token Utility
    // ========================================================================

    /**
     * Decode an encoded cashu token without receiving it
     * @param encodedToken - The encoded token string
     */
    async decodeToken(encodedToken: string): Promise<CDKToken> {
        try {
            const json = await CashuDevKitModule.decodeToken(encodedToken);
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Validate if a string is a valid cashu token
     * @param token - The token string to validate
     */
    async isValidToken(token: string): Promise<boolean> {
        try {
            return await CashuDevKitModule.isValidToken(token);
        } catch (_e) {
            return false;
        }
    }

    // ========================================================================
    // Payment Requests
    // ========================================================================

    /**
     * Decode a Cashu payment request, either NUT-18 (creqA) or NUT-26
     * (creqb, any case)
     * @param encoded - The encoded payment request
     */
    async decodePaymentRequest(encoded: string): Promise<CDKPaymentRequest> {
        try {
            const json = await CashuDevKitModule.decodePaymentRequest(encoded);
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    // ========================================================================
    // Restore
    // ========================================================================

    /**
     * Restore proofs from seed for a mint
     * @param mintUrl - The mint's URL
     * @returns Amount restored in sats
     */
    async restore(mintUrl: string): Promise<number> {
        return this.gate.runOperation(mintUrl, async () => {
            try {
                return await CashuDevKitModule.restore(mintUrl);
            } catch (error) {
                throw mapCDKError(error);
            }
        });
    }

    /**
     * Restore proofs from a raw seed (v1 legacy seed) for a mint
     * @param mintUrl - The mint's URL
     * @param seedHex - Hex-encoded raw seed bytes
     * @returns Amount restored in sats
     */
    async restoreFromSeed(mintUrl: string, seedHex: string): Promise<number> {
        return this.gate.runOperation(mintUrl, async () => {
            try {
                return await CashuDevKitModule.restoreFromSeed(
                    mintUrl,
                    seedHex
                );
            } catch (error) {
                throw mapCDKError(error);
            }
        });
    }

    // ========================================================================
    // Saga Recovery
    // ========================================================================

    /**
     * Resume or roll back the CDK operations an app kill or crash left
     * unfinished on a mint (swap, send, receive, mint, melt). Needs the mint.
     * @param mintUrl - The mint's URL
     * @returns The recovery counts, or null when recovery did not run because
     * an operation or another recovery was in flight on the mint
     */
    async recoverIncompleteSagas(
        mintUrl: string
    ): Promise<CDKRecoveryReport | null> {
        const outcome = await this.gate.tryRunRecovery(mintUrl, async () => {
            try {
                const json = await CashuDevKitModule.recoverIncompleteSagas(
                    mintUrl
                );
                return JSON.parse(json) as CDKRecoveryReport;
            } catch (error) {
                throw mapCDKError(error);
            }
        });
        return outcome.ran ? outcome.result : null;
    }

    /**
     * Recover a mint the wallet added on demand (see
     * CashuStore.onDemandMintUrls), then remove it from CDK if nothing is
     * left on it. Removing the mint drops its wallet and keysets but not
     * its proofs or sagas, so it is only removed once recovery has settled
     * every saga and the wallet holds no balance there.
     *
     * Recovery, the balance read and the removal run as one recovery on the
     * gate, so an operation that starts on the mint meanwhile waits for all
     * three. One that outlasts the wait keeps the mint.
     * @param mintUrl - The mint's URL
     * @param canRemove - Asked right before the removal, after the awaits
     * @returns null when an operation or another recovery was in flight on
     * the mint. Otherwise the recovery counts, whether the mint was removed,
     * and its balance when that was read (recovery settled everything)
     */
    async recoverOnDemandMint(
        mintUrl: string,
        canRemove: () => boolean = () => true
    ): Promise<CDKOnDemandMintRecovery | null> {
        const gate = this.gate;
        const outcome = await gate.tryRunRecovery(mintUrl, async () => {
            try {
                const report = JSON.parse(
                    await CashuDevKitModule.recoverIncompleteSagas(mintUrl)
                ) as CDKRecoveryReport;
                if (report.failed > 0 || report.skipped > 0) {
                    return { report, removed: false };
                }

                // Recovery loaded the mint's wallet, so CDK reports a
                // balance for it. No entry means the balance is unknown
                const balance = await this.mintBalance(mintUrl);
                if (balance === undefined) return { report, removed: false };

                // Not zero also covers NaN
                if (
                    balance !== 0 ||
                    gate.hasOperations(mintUrl) ||
                    !canRemove()
                ) {
                    return { report, removed: false, balance };
                }
                await CashuDevKitModule.removeMint(mintUrl);
                return { report, removed: true, balance };
            } catch (error) {
                throw mapCDKError(error);
            }
        });
        return outcome.ran ? outcome.result : null;
    }

    /**
     * Restore a mint's proofs from the seed and report how much that added
     * to the wallet's balance there. Restore leaves proofs the wallet
     * already stores as they are, so the increase is what the wallet had
     * lost track of, such as a receive's new proofs when CDK dropped its
     * saga without restoring them (see CashuStore.runOfflineSweep).
     *
     * Runs as a recovery on the gate, so no operation on the mint runs
     * alongside it unless it outlasts the gate's wait. Such an operation
     * can change the balance meanwhile; the restored proofs are kept either
     * way.
     * @param mintUrl - The mint's URL
     * @returns null when an operation or a recovery was in flight on the
     * mint, or when the wallet changed mid-restore. Otherwise the increase
     * in sats, or undefined when CDK reports no balance for the mint before
     * or after the restore
     */
    async restoreLostProofs(
        mintUrl: string
    ): Promise<number | undefined | null> {
        const generation = this.walletGeneration;
        const outcome = await this.gate.tryRunRecovery(mintUrl, async () => {
            try {
                const before = await this.mintBalance(mintUrl);
                if (this.walletGeneration !== generation) return null;
                // No entry means the mint's wallet is gone, e.g. the user
                // removed the mint, and restore would create it. What the
                // restore adds could not be measured, and a later restore
                // would find those proofs already stored, so leave it to a
                // call that has a balance to compare against
                if (before === undefined) return undefined;
                await CashuDevKitModule.restore(mintUrl);
                if (this.walletGeneration !== generation) return null;
                const after = await this.mintBalance(mintUrl);
                if (this.walletGeneration !== generation) return null;
                if (after === undefined) return undefined;
                return after - before;
            } catch (error) {
                throw mapCDKError(error);
            }
        });
        return outcome.ran ? outcome.result : null;
    }

    // The wallet's balance at a mint, under any spelling of its URL, or
    // undefined when CDK reports none for it
    private mintBalance = async (
        mintUrl: string
    ): Promise<number | undefined> => {
        const key = normalizeMintKey(mintUrl);
        const balances = Object.entries(await this.getBalances())
            .filter(([url]) => normalizeMintKey(url) === key)
            .map(([, amount]) => amount);
        if (balances.length === 0) return undefined;
        return balances.reduce((sum, n) => sum + n, 0);
    };

    // ========================================================================
    // Proof Management
    // ========================================================================

    /**
     * Check spending state of proofs
     * @param mintUrl - The mint's URL
     * @param proofs - Array of proofs to check
     */
    async checkProofsState(
        mintUrl: string,
        proofs: CDKProof[]
    ): Promise<CDKProofState[]> {
        try {
            const json = await CashuDevKitModule.checkProofsState(
                mintUrl,
                JSON.stringify(proofs)
            );
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    // ========================================================================
    // BOLT12 Support
    // ========================================================================

    /**
     * Create a BOLT12 mint quote
     * @param mintUrl - The mint's URL
     * @param amount - Amount in sats (0 for amountless offers)
     * @param description - Optional description
     */
    async createMintBolt12Quote(
        mintUrl: string,
        amount?: number,
        description?: string
    ): Promise<CDKMintQuote> {
        try {
            const json = await CashuDevKitModule.createMintBolt12Quote(
                mintUrl,
                amount ?? 0,
                description
            );
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Create a BOLT12 melt quote
     * @param mintUrl - The mint's URL
     * @param request - BOLT12 offer string
     * @param options - Optional melt options
     */
    async createMeltBolt12Quote(
        mintUrl: string,
        request: string,
        options?: any
    ): Promise<CDKMeltQuote> {
        try {
            const json = await CashuDevKitModule.createMeltBolt12Quote(
                mintUrl,
                request,
                options ? JSON.stringify(options) : undefined
            );
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Create a melt quote for human-readable addresses (BIP353 or Lightning Address)
     * @param mintUrl - The mint's URL
     * @param address - Human readable address (e.g., "user@domain.com")
     * @param amountMsat - Amount in millisatoshis
     */
    async createMeltHumanReadableQuote(
        mintUrl: string,
        address: string,
        amountMsat: number
    ): Promise<CDKMeltQuote> {
        try {
            const json = await CashuDevKitModule.createMeltHumanReadableQuote(
                mintUrl,
                address,
                amountMsat
            );
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    // ========================================================================
    // Transactions
    // ========================================================================

    /**
     * List transaction history
     * @param direction - Optional filter by direction ('incoming' or 'outgoing')
     */
    async listTransactions(
        direction?: CDKTransactionDirection
    ): Promise<CDKTransaction[]> {
        try {
            const json = await CashuDevKitModule.listTransactions(direction);
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    // ========================================================================
    // Direct Proof Access (Offline Send)
    // ========================================================================

    /**
     * Get unspent proofs from the database for a specific mint
     * Returns proofs with their Y public key values (needed for removal)
     * @param mintUrl - The mint's URL
     */
    async getUnspentProofs(mintUrl: string): Promise<CDKProofWithY[]> {
        try {
            const json = await CashuDevKitModule.getUnspentProofs(mintUrl);
            return JSON.parse(json);
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Remove proofs from the database by their Y public key values
     * @param proofsY - Array of hex-encoded Y public key strings
     */
    async removeProofs(proofsY: string[]): Promise<void> {
        try {
            await CashuDevKitModule.removeProofs(JSON.stringify(proofsY));
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    // ========================================================================
    // Database
    // ========================================================================

    /**
     * Get the SQLite database path
     */
    async getDatabasePath(): Promise<string> {
        try {
            return await CashuDevKitModule.getDatabasePath();
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Close the wallet/database handles and delete the proof database (and its
     * WAL/SHM sidecars) from disk. Used by "Delete Cashu data" so plaintext
     * bearer proofs do not survive deletion. Resolves false if no database was
     * opened this session.
     */
    async deleteWalletDatabase(): Promise<boolean> {
        this.walletGeneration++;
        try {
            const deleted = await CashuDevKitModule.deleteWalletDatabase();
            this.initialized = false;
            return deleted;
        } catch (error) {
            throw mapCDKError(error);
        }
    }

    /**
     * Close the wallet/database handles if, and only if, the database the
     * native module currently has open is `dbFileName`. The basename compare
     * and the handle teardown are atomic under the native module's lock, so a
     * concurrent wallet switch cannot land between the check and the
     * disposal. Never deletes files: the caller owns the unlink. Resolves
     * whether the handles were disposed.
     */
    async closeWalletDatabase(dbFileName: string): Promise<boolean> {
        try {
            const disposed = await CashuDevKitModule.closeWalletDatabase(
                dbFileName
            );
            if (disposed) {
                this.walletGeneration++;
                this.initialized = false;
            }
            return disposed;
        } catch (error) {
            throw mapCDKError(error);
        }
    }
}

// Export singleton instance
export default new CashuDevKit();

// Also export class for testing
export { CashuDevKit };

// Re-export types
export * from './types';
