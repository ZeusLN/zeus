import { NodeLifecycleController } from './NodeLifecycleController';

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('NodeLifecycleController', () => {
    let controller: NodeLifecycleController;

    beforeEach(() => {
        controller = new NodeLifecycleController('ldk-node');
    });

    it('starts STOPPED with no active node and generation 0', () => {
        expect(controller.getSnapshot()).toEqual({
            state: 'STOPPED',
            activeNode: null,
            generation: 0
        });
    });

    it('returns defensive copies of activeNode so callers cannot mutate internal state', async () => {
        await controller.start('wallet-a', async () => 'ok');

        const snap = controller.getSnapshot();
        snap.activeNode!.dir = 'mutated';

        expect(controller.activeNode).toEqual({
            type: 'ldk-node',
            dir: 'wallet-a'
        });
    });

    it('tracks intermediate STARTING, RUNNING, STOPPING, and DELETING states', async () => {
        const startGate = deferred<string>();
        const startPromise = controller.start('wallet-a', async () => {
            expect(controller.state).toBe('STARTING');
            expect(controller.activeNode).toEqual({
                type: 'ldk-node',
                dir: 'wallet-a'
            });
            return startGate.promise;
        });

        await Promise.resolve();
        expect(controller.state).toBe('STARTING');
        startGate.resolve('started');
        const { result, generation } = await startPromise;

        expect(result).toBe('started');
        expect(controller.state).toBe('RUNNING');
        expect(controller.isCurrentGeneration(generation)).toBe(true);

        const stopGate = deferred<void>();
        const stopPromise = controller.stop(async () => {
            expect(controller.state).toBe('STOPPING');
            return stopGate.promise;
        });

        await Promise.resolve();
        expect(controller.state).toBe('STOPPING');
        expect(controller.isCurrentGeneration(generation)).toBe(false);
        stopGate.resolve();
        await stopPromise;

        expect(controller.state).toBe('STOPPED');
        expect(controller.activeNode).toBeNull();

        const deleteGate = deferred<void>();
        const deletePromise = controller.delete('wallet-a', async () => {
            expect(controller.state).toBe('DELETING');
            return deleteGate.promise;
        });

        await Promise.resolve();
        expect(controller.state).toBe('DELETING');
        deleteGate.resolve();
        await deletePromise;

        expect(controller.state).toBe('STOPPED');
        expect(controller.activeNode).toBeNull();
    });

    it('serializes concurrent start + stop and invalidates the superseded start generation immediately', async () => {
        const events: string[] = [];
        const startGate = deferred<void>();

        const startPromise = controller.start('wallet-a', async (gen) => {
            events.push(`start-begin:${gen}`);
            await startGate.promise;
            events.push(`start-end:${gen}`);
            return 'a';
        });

        await Promise.resolve();

        const stopPromise = controller.stop(async () => {
            events.push('stop-begin');
            events.push('stop-end');
        });

        // stop() has not executed yet because start() holds the queue,
        // but start()'s generation is already invalidated so post-start
        // work (e.g. syncWallets) will see it was superseded.
        expect(events).toEqual(['start-begin:1']);
        expect(controller.isCurrentGeneration(1)).toBe(false);

        startGate.resolve();
        const { generation } = await startPromise;
        await stopPromise;

        expect(controller.isCurrentGeneration(generation)).toBe(false);
        expect(events).toEqual([
            'start-begin:1',
            'start-end:1',
            'stop-begin',
            'stop-end'
        ]);
        expect(controller.state).toBe('STOPPED');
        expect(controller.activeNode).toBeNull();
    });

    it('serializes rapid A -> B -> A switches without overlapping native calls', async () => {
        const events: string[] = [];
        const gateA1 = deferred<void>();
        const gateB = deferred<void>();
        const bEntered = deferred<void>();

        const p1 = controller.start('wallet-a', async () => {
            events.push('start-a1-begin');
            await gateA1.promise;
            events.push('start-a1-end');
        });

        const p2 = controller.start('wallet-b', async () => {
            events.push('start-b-begin');
            bEntered.resolve();
            await gateB.promise;
            events.push('start-b-end');
        });

        const p3 = controller.start('wallet-a', async () => {
            events.push('start-a2-begin');
            events.push('start-a2-end');
        });

        await Promise.resolve();
        expect(events).toEqual(['start-a1-begin']);

        gateA1.resolve();
        const r1 = await p1;
        await bEntered.promise;
        expect(controller.isCurrentGeneration(r1.generation)).toBe(false);
        expect(events).toEqual([
            'start-a1-begin',
            'start-a1-end',
            'start-b-begin'
        ]);

        gateB.resolve();
        const [r2, r3] = await Promise.all([p2, p3]);

        expect(controller.isCurrentGeneration(r2.generation)).toBe(false);
        expect(controller.isCurrentGeneration(r3.generation)).toBe(true);
        expect(events).toEqual([
            'start-a1-begin',
            'start-a1-end',
            'start-b-begin',
            'start-b-end',
            'start-a2-begin',
            'start-a2-end'
        ]);
        expect(controller.state).toBe('RUNNING');
        expect(controller.activeNode).toEqual({
            type: 'ldk-node',
            dir: 'wallet-a'
        });
    });

    it('serializes start + stop + delete in strict FIFO order', async () => {
        const events: string[] = [];
        const startGate = deferred<void>();

        const pStart = controller.start('wallet-a', async () => {
            events.push('start-begin');
            await startGate.promise;
            events.push('start-end');
        });
        const pStop = controller.stop(async () => {
            events.push('stop');
        });
        const pDelete = controller.delete('wallet-a', async () => {
            events.push('delete');
        });

        startGate.resolve();
        await Promise.all([pStart, pStop, pDelete]);

        expect(events).toEqual(['start-begin', 'start-end', 'stop', 'delete']);
        expect(controller.state).toBe('STOPPED');
        expect(controller.activeNode).toBeNull();
    });

    it('preserves RUNNING state and generation when deleting an inactive wallet directory', async () => {
        const { generation } = await controller.start('wallet-a', async () => {
            return 'running';
        });

        let stateDuringDelete: string | undefined;
        await controller.delete('wallet-b', async () => {
            stateDuringDelete = controller.state;
        });

        expect(stateDuringDelete).toBe('RUNNING');
        expect(controller.state).toBe('RUNNING');
        expect(controller.activeNode).toEqual({
            type: 'ldk-node',
            dir: 'wallet-a'
        });
        expect(controller.isCurrentGeneration(generation)).toBe(true);
    });

    it('does not invalidate a newer queued start(B) when delete(A) is enqueued behind it', async () => {
        const gateA = deferred<void>();
        const pStartA = controller.start('wallet-a', async () => {
            await gateA.promise;
        });
        const pStartB = controller.start('wallet-b', async () => 'b');
        const pDeleteA = controller.delete('wallet-a', async () => undefined);

        gateA.resolve();
        const [, resB] = await Promise.all([pStartA, pStartB, pDeleteA]);

        expect(controller.isCurrentGeneration(resB.generation)).toBe(true);
        expect(controller.state).toBe('RUNNING');
        expect(controller.activeNode).toEqual({
            type: 'ldk-node',
            dir: 'wallet-b'
        });
    });

    it('resets to STOPPED when create or start throws and continues draining the queue', async () => {
        await expect(
            controller.create('wallet-a', async () => {
                throw new Error('vss_error');
            })
        ).rejects.toThrow('vss_error');

        expect(controller.state).toBe('STOPPED');
        expect(controller.activeNode).toBeNull();

        await expect(
            controller.start('wallet-a', async () => {
                throw new Error('start_failed');
            })
        ).rejects.toThrow('start_failed');

        expect(controller.state).toBe('STOPPED');
        expect(controller.activeNode).toBeNull();

        // Subsequent operations still run cleanly
        await controller.start('wallet-b', async () => 'recovered');
        expect(controller.state).toBe('RUNNING');
        expect(controller.activeNode).toEqual({
            type: 'ldk-node',
            dir: 'wallet-b'
        });
    });

    it('retains RUNNING state and activeNode when stop throws', async () => {
        await controller.start('wallet-a', async () => 'running');

        await expect(
            controller.stop(async () => {
                throw new Error('native stop failed');
            })
        ).rejects.toThrow('native stop failed');

        expect(controller.state).toBe('RUNNING');
        expect(controller.activeNode).toEqual({
            type: 'ldk-node',
            dir: 'wallet-a'
        });

        // A retry of stop still succeeds
        await controller.stop(async () => undefined);
        expect(controller.state).toBe('STOPPED');
        expect(controller.activeNode).toBeNull();
    });

    it('restores prior state when delete throws', async () => {
        await controller.start('wallet-a', async () => 'running');

        await expect(
            controller.delete('wallet-a', async () => {
                throw new Error('unlink EBUSY');
            })
        ).rejects.toThrow('unlink EBUSY');

        expect(controller.state).toBe('RUNNING');
        expect(controller.activeNode).toEqual({
            type: 'ldk-node',
            dir: 'wallet-a'
        });
    });

    describe('whenSuperseded', () => {
        const settled = async (promise: Promise<void>) => {
            let done = false;
            promise.then(() => {
                done = true;
            });
            for (let i = 0; i < 10; i++) await Promise.resolve();
            return done;
        };

        it('resolves at once for a generation that is already stale', async () => {
            const gen = controller.generation;
            controller.stop(async () => {});
            expect(await settled(controller.whenSuperseded(gen))).toBe(true);
        });

        it('stays pending while the generation is current', async () => {
            const { generation } = await controller.start(
                'wallet-a',
                async () => {}
            );
            expect(await settled(controller.whenSuperseded(generation))).toBe(
                false
            );
        });

        it.each([
            ['stop', (c: NodeLifecycleController) => c.stop(async () => {})],
            [
                'start',
                (c: NodeLifecycleController) =>
                    c.start('wallet-b', async () => {})
            ],
            [
                'create',
                (c: NodeLifecycleController) =>
                    c.create('wallet-b', async () => {})
            ],
            [
                'delete of the same wallet',
                (c: NodeLifecycleController) =>
                    c.delete('wallet-a', async () => {})
            ]
        ])(
            'resolves when a %s is requested, before it runs',
            async (_name, transition) => {
                const build = deferred();
                let gen = -1;
                const start = controller.start('wallet-a', (g) => {
                    gen = g;
                    return build.promise;
                });
                await Promise.resolve();
                const superseded = controller.whenSuperseded(gen);

                const next = transition(controller);

                // the start still holds the queue
                expect(controller.state).toBe('STARTING');
                expect(await settled(superseded)).toBe(true);
                build.resolve();
                await Promise.all([start, next]);
            }
        );

        it('does not resolve when another wallet is deleted', async () => {
            const { generation } = await controller.start(
                'wallet-a',
                async () => {}
            );
            const superseded = controller.whenSuperseded(generation);
            await controller.delete('wallet-b', async () => {});
            expect(await settled(superseded)).toBe(false);
        });
    });
});
