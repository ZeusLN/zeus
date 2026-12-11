// Lockstep scan of CashuDevKitModule.kt (Kotlin is not exercised by Jest).
//
// initializeWallet builds a wallet's database and repository in a coroutine
// and then publishes them as the open wallet. When the user switches
// wallets while one is still opening, two calls build at once and the older
// one can finish last (project-loupe/audit-zeus#30). Every initializeWallet
// call and every teardown of the handles advances a generation under
// handleLock, and a call publishes only if its generation is still the
// current one. A superseded call destroys its uniffi handles: dropping the
// references would leave the SQLite connection open until the Cleaner runs.

import fs from 'fs';
import path from 'path';

const source = fs.readFileSync(
    path.join(__dirname, 'CashuDevKitModule.kt'),
    'utf8'
);

// Body of `fun <name>(` up to the next annotated or private member
const member = (name: string): string => {
    const start = source.indexOf(`fun ${name}(`);
    expect(start).toBeGreaterThan(-1);
    const rest = source.slice(start);
    const end = rest.slice(1).search(/\n    (?:@ReactMethod|private |fun )/);
    return end === -1 ? rest : rest.slice(0, end + 1);
};

describe('Android initializeWallet generation', () => {
    const init = member('initializeWallet');

    it('takes the generation under handleLock before the coroutine starts', () => {
        const take = init.indexOf(
            'val generation = synchronized(handleLock) { ++initGeneration }'
        );
        expect(take).toBeGreaterThan(-1);
        expect(take).toBeLessThan(init.indexOf('scope.launch'));
    });

    it('publishes only while the generation is current', () => {
        const publish = init.indexOf(
            'val outgoing = synchronized(handleLock) {'
        );
        const check = init.indexOf(
            'if (initGeneration != generation) return@synchronized null'
        );
        expect(publish).toBeGreaterThan(-1);
        expect(check).toBeGreaterThan(publish);
        for (const step of [
            'takeHandlesLocked()',
            'db = database',
            'repo = newRepo',
            'currentDbPath = dbPath',
            'isInitialized = true'
        ]) {
            expect(init.indexOf(step)).toBeGreaterThan(check);
        }
    });

    it('destroys what a superseded call built and rejects it', () => {
        expect(init).toMatch(
            /if \(outgoing == null\) \{\s*destroyHandles\(listOf\(newRepo, database\)\)\s*withContext\(Dispatchers\.Main\) \{\s*promise\.reject\(\s*"INIT_SUPERSEDED",[^)]*\)\s*\}\s*return@launch\s*\}\s*destroyHandles\(outgoing\)/
        );
    });

    it('opens a wallet in initializeWallet only', () => {
        expect(source.match(/isInitialized = true/g)).toHaveLength(1);
        expect(source.match(/repo = newRepo/g)).toHaveLength(1);
    });

    it.each([
        ['deleteWalletDatabase', 'synchronized(handleLock) {'],
        // Only when the named database is the open one: a call for another
        // wallet's file leaves the open wallet and a pending open alone
        ['closeWalletDatabase', 'File(open).name == dbFileName'],
        ['disposeHandles', 'synchronized(handleLock) {']
    ])(
        '%s advances the generation before it takes the handles',
        (name, after) => {
            const body = member(name);
            const lock = body.indexOf('synchronized(handleLock) {');
            const advance = body.indexOf('initGeneration++');
            expect(lock).toBeGreaterThan(-1);
            expect(advance).toBeGreaterThan(lock);
            expect(advance).toBeGreaterThan(body.indexOf(after));
            expect(advance).toBeLessThan(body.indexOf('takeHandlesLocked()'));
        }
    );

    it('runs onCatalystInstanceDestroy through disposeHandles', () => {
        expect(member('onCatalystInstanceDestroy')).toContain(
            'disposeHandles()'
        );
    });

    // takeHandlesLocked clears the handles; every caller is either the
    // publication above, behind the generation check, or a teardown that
    // advances the generation in the same critical section
    it('advances or checks the generation wherever the handles are taken', () => {
        const calls = [...source.matchAll(/takeHandlesLocked\(\)/g)]
            .map((match) => match.index!)
            .filter((index) => !source.startsWith('fun ', index - 4));
        expect(calls).toHaveLength(4);
        for (const call of calls) {
            const block = source.slice(
                source.lastIndexOf('synchronized(handleLock)', call),
                call
            );
            expect(block).toMatch(
                /initGeneration\+\+|initGeneration != generation/
            );
        }
    });
});
