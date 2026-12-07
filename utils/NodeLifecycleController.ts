export type EmbeddedNodeType = 'embedded-lnd' | 'ldk-node';

export type NodeLifecycleState =
    | 'STOPPED'
    | 'STARTING'
    | 'RUNNING'
    | 'STOPPING'
    | 'DELETING';

export interface ActiveNodeRef {
    type: EmbeddedNodeType;
    dir: string;
}

export interface NodeLifecycleSnapshot {
    state: NodeLifecycleState;
    activeNode: ActiveNodeRef | null;
    generation: number;
}

/**
 * Serialized async state machine for an embedded Lightning node lifecycle.
 *
 * All native lifecycle transitions (`create`, `start`, `stop`, `delete`) pass
 * through a single FIFO promise queue so concurrent calls cannot interleave
 * native build/start/stop/unlink operations.
 *
 * Generation tokens let long-running post-start work that runs outside the
 * queue (such as `syncWallets()` or status checks) detect when a newer
 * `start`, `create`, `stop`, or matching `delete` has superseded it.
 */
export class NodeLifecycleController {
    private readonly nodeType: EmbeddedNodeType;
    private _state: NodeLifecycleState = 'STOPPED';
    private _activeNode: ActiveNodeRef | null = null;
    private _pendingDir: string | null = null;
    private _generation = 0;
    private _queue: Promise<void> = Promise.resolve();
    private _supersededWaiters: Array<() => void> = [];

    constructor(nodeType: EmbeddedNodeType) {
        this.nodeType = nodeType;
    }

    get state(): NodeLifecycleState {
        return this._state;
    }

    get activeNode(): ActiveNodeRef | null {
        return this._activeNode ? { ...this._activeNode } : null;
    }

    get generation(): number {
        return this._generation;
    }

    getSnapshot(): NodeLifecycleSnapshot {
        return {
            state: this._state,
            activeNode: this.activeNode,
            generation: this._generation
        };
    }

    isCurrentGeneration(generation: number): boolean {
        return this._generation === generation;
    }

    /**
     * Resolves once `generation` is no longer current, at once if it already
     * is not. A transition that is waiting on slow native work (a node build
     * waiting on VSS) races this so a newer transition does not queue behind
     * it.
     */
    whenSuperseded(generation: number): Promise<void> {
        if (!this.isCurrentGeneration(generation)) return Promise.resolve();
        return new Promise((resolve) => {
            this._supersededWaiters.push(resolve);
        });
    }

    private advanceGeneration(): number {
        ++this._generation;
        // Every generation captured before this one is now stale
        const waiters = this._supersededWaiters;
        this._supersededWaiters = [];
        waiters.forEach((resolve) => resolve());
        return this._generation;
    }

    private enqueue<T>(task: () => Promise<T>): Promise<T> {
        const result = this._queue.then(task, task);
        // Keep the internal chain settled so a single rejected transition
        // never blocks subsequent queued operations.
        this._queue = result.then(
            () => undefined,
            () => undefined
        );
        return result;
    }

    /**
     * Serialize a node creation / initialization transition for `dir`.
     *
     * On success the native handle exists for `dir` (`RUNNING`); on failure
     * the controller resets to `STOPPED` with `activeNode = null`.
     */
    create<T>(dir: string, fn: (generation: number) => Promise<T>): Promise<T> {
        const gen = this.advanceGeneration();
        this._pendingDir = dir;

        return this.enqueue(async () => {
            this._state = 'STARTING';
            this._activeNode = { type: this.nodeType, dir };
            try {
                const value = await fn(gen);
                this._state = 'RUNNING';
                this._activeNode = { type: this.nodeType, dir };
                return value;
            } catch (error) {
                this._state = 'STOPPED';
                this._activeNode = null;
                throw error;
            } finally {
                if (this._pendingDir === dir && this._generation === gen) {
                    this._pendingDir = null;
                }
            }
        });
    }

    /**
     * Serialize a node start transition for `dir`.
     *
     * Returns both the callback result and the generation token captured when
     * the start was requested so callers can gate post-start work (e.g. wallet
     * sync) with `isCurrentGeneration(generation)`.
     */
    start<T>(
        dir: string,
        fn: (generation: number) => Promise<T>
    ): Promise<{ result: T; generation: number }> {
        const gen = this.advanceGeneration();
        this._pendingDir = dir;

        return this.enqueue(async () => {
            this._state = 'STARTING';
            this._activeNode = { type: this.nodeType, dir };
            try {
                const result = await fn(gen);
                this._state = 'RUNNING';
                this._activeNode = { type: this.nodeType, dir };
                return { result, generation: gen };
            } catch (error) {
                this._state = 'STOPPED';
                this._activeNode = null;
                throw error;
            } finally {
                if (this._pendingDir === dir && this._generation === gen) {
                    this._pendingDir = null;
                }
            }
        });
    }

    /**
     * Serialize a node stop transition.
     *
     * If `fn` throws, the previous state and `activeNode` are preserved so
     * callers do not lose track of a still-running native daemon.
     *
     * The generation advances when stop is requested, not when it runs, so a
     * start queued or running ahead of it skips its remaining work. If `fn`
     * then throws, the node stays `RUNNING` under a stale generation: the
     * post-start checks of the start that brought it up (sync, status) are
     * skipped, nothing else is gated on it.
     */
    stop<T = void>(fn: () => Promise<T>): Promise<T> {
        this.advanceGeneration();
        this._pendingDir = null;

        return this.enqueue(async () => {
            const prevState = this._state;
            const prevNode = this._activeNode;
            this._state = 'STOPPING';
            try {
                const value = await fn();
                this._state = 'STOPPED';
                this._activeNode = null;
                return value;
            } catch (error) {
                this._state = prevState;
                this._activeNode = prevNode;
                throw error;
            }
        });
    }

    /**
     * Serialize deletion of a wallet storage directory.
     *
     * Deleting an inactive wallet directory while another wallet is `RUNNING`
     * still serializes on the queue (preventing concurrent FS/native races)
     * without clobbering the active wallet's `RUNNING` state or generation.
     *
     * Deleting the active directory expects a prior `stop()`: this only
     * records the state as `STOPPED`, it does not stop the native node.
     */
    delete<T = void>(dir: string, fn: () => Promise<T>): Promise<T> {
        const targetsCurrentOwner =
            this._pendingDir === dir ||
            (this._pendingDir === null && this._activeNode?.dir === dir);
        if (targetsCurrentOwner) {
            this.advanceGeneration();
            if (this._pendingDir === dir) {
                this._pendingDir = null;
            }
        }

        return this.enqueue(async () => {
            const prevState = this._state;
            const prevNode = this._activeNode;
            const isDeletingActive =
                prevNode?.dir === dir || prevState === 'STOPPED';

            if (isDeletingActive) {
                this._state = 'DELETING';
            }

            try {
                const value = await fn();
                if (isDeletingActive) {
                    this._state = 'STOPPED';
                    this._activeNode = null;
                } else {
                    this._state = prevState;
                    this._activeNode = prevNode;
                }
                return value;
            } catch (error) {
                this._state = prevState;
                this._activeNode = prevNode;
                throw error;
            }
        });
    }

    /**
     * Reset controller state (intended for unit tests).
     */
    resetForTests(): void {
        this._state = 'STOPPED';
        this._activeNode = null;
        this._pendingDir = null;
        this._generation = 0;
        this._queue = Promise.resolve();
        this._supersededWaiters = [];
    }
}
