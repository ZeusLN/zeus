export const DEFAULT_MAX_TRANSACTIONS = 500;

export interface TransactionPageRequest {
    start_height?: number;
    end_height?: number;
    index_offset?: number;
    // 0 returns every transaction in range
    max_transactions: number;
}

interface OnchainTransaction {
    tx_hash?: string | null;
    num_confirmations?: number | null;
}

export interface TransactionPageResponse<
    T extends OnchainTransaction = OnchainTransaction
> {
    transactions: T[];
    first_index?: string | number;
    last_index?: string | number;
}

type FetchPage<T> = (request: TransactionPageRequest) => Promise<T[]>;
type FetchTransactionPage<T extends OnchainTransaction> = (
    request: TransactionPageRequest
) => Promise<TransactionPageResponse<T>>;

// Mined transactions, newest block first. lnd walks blocks backwards when
// the start height is above the end height, and a negative start height
// means the chain tip. The end height can't be 0: lnd treats 0 as -1.
export const NEWEST_CONFIRMED: Omit<
    TransactionPageRequest,
    'max_transactions'
> = { start_height: -1, end_height: 1 };

// A negative start and end height ranges only the unmined transactions.
export const UNCONFIRMED: TransactionPageRequest = {
    start_height: -1,
    end_height: -1,
    max_transactions: 0
};

const byConfirmations = <T extends OnchainTransaction>(a: T, b: T) =>
    Number(a.num_confirmations || 0) - Number(b.num_confirmations || 0);

// Merges pages, keeping the first copy of a transaction in more than one,
// newest first.
const newest = <T extends OnchainTransaction>(pages: T[][], limit: number) => {
    const seen = new Set<string>();
    const merged = pages
        .flat()
        .filter((tx) => {
            if (!tx.tx_hash) return true;
            if (seen.has(tx.tx_hash)) return false;
            seen.add(tx.tx_hash);
            return true;
        })
        .sort(byConfirmations);
    return limit === 0 ? merged : merged.slice(0, limit);
};

// lnd's GetTransactions (0.19+) pages a list in which unconfirmed
// transactions come after every confirmed one, and only then sorts the page
// by confirmations. A capped request in block order returns the oldest
// transactions, so we request mined transactions newest first, and fetch
// unconfirmed ones separately when that page is full. lnd < 0.19 ignores
// the cap and returns everything.
export const getNewestTransactions = async <T extends OnchainTransaction>({
    fetchPage,
    limit = DEFAULT_MAX_TRANSACTIONS
}: {
    fetchPage: FetchPage<T>;
    limit?: number;
}): Promise<T[]> => {
    const confirmed = await fetchPage({
        ...NEWEST_CONFIRMED,
        max_transactions: limit
    });

    // A short page already includes the unconfirmed transactions. A longer
    // one means the node ignored the cap and sent everything, as does a
    // limit of 0.
    if (limit === 0 || confirmed.length !== limit) return confirmed;

    const unconfirmed = await fetchPage(UNCONFIRMED);

    // A transaction that confirms between the two requests is in neither
    // and shows up on the next fetch. One that a reorg moves back to the
    // mempool is in both: keep the unconfirmed copy, which is newer.
    return newest([unconfirmed, confirmed], limit);
};

// Fetches an explicit height range or cursor offset when the caller supplies
// one, or the newest transactions otherwise, applying the default transaction
// cap.
export const getOnchainTransactions = async <T extends OnchainTransaction>({
    fetchPage,
    data
}: {
    fetchPage: FetchTransactionPage<T>;
    data?: Partial<TransactionPageRequest> | null;
}): Promise<TransactionPageResponse<T>> => {
    const limit = data?.max_transactions ?? DEFAULT_MAX_TRANSACTIONS;
    // callers that pick their own range or offset get exactly that page
    if (
        data?.start_height !== undefined ||
        data?.end_height !== undefined ||
        data?.index_offset !== undefined
    ) {
        return await fetchPage({
            start_height: data.start_height,
            end_height: data.end_height,
            ...(data.index_offset !== undefined && {
                index_offset: data.index_offset
            }),
            max_transactions: limit
        });
    }
    return {
        transactions: await getNewestTransactions({
            fetchPage: (request) =>
                fetchPage(request).then((page) => page.transactions),
            limit
        })
    };
};
