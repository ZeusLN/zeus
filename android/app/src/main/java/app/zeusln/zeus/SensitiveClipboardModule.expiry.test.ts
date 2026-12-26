// Lockstep scan of SensitiveClipboardModule.kt (Kotlin is not exercised by Jest).
//
// copySensitive's timed clear in utils/ClipboardUtils.ts reads the clipboard
// before clearing it, and Android 10+ only allows that read while ZEUS has
// window focus. A seed copied before the user left ZEUS stayed on the
// clipboard until ZEUS had focus again (project-loupe/audit-zeus#26). Android
// lets an app clear the clipboard without focus, so the module clears the
// clip itself at expiresInMs when ZEUS does not have focus.

import fs from 'fs';
import path from 'path';

const source = fs.readFileSync(
    path.join(__dirname, 'SensitiveClipboardModule.kt'),
    'utf8'
);

// Body of the function declared by `declaration`, up to its closing brace.
// Called inside each test, so a missing function fails only the tests that
// need it.
const body = (declaration: string): string => {
    const start = source.indexOf(declaration);
    expect(start).toBeGreaterThan(-1);
    const open = source.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        if (source[i] === '{') depth++;
        if (source[i] === '}' && --depth === 0)
            return source.slice(open, i + 1);
    }
    throw new Error(`no closing brace for ${declaration}`);
};

const SET_STRING = 'fun setString(value: String, expiresInMs: Double';
const CANCEL = 'private fun cancelPendingClear()';
const EXPIRE = 'override fun run()';
const CHANGED = 'override fun onPrimaryClipChanged()';

describe('SensitiveClipboardModule clears the clip at its expiry', () => {
    it('schedules the clear on the main looper after writing the clip', () => {
        const setString = body(SET_STRING);
        expect(source).toMatch(
            /private val mainHandler = Handler\(Looper\.getMainLooper\(\)\)/
        );
        const write = setString.indexOf('clipboard.setPrimaryClip(clip)');
        const schedule = setString.indexOf(
            'mainHandler.postDelayed(clear, expiresInMs.toLong())'
        );
        expect(write).toBeGreaterThan(-1);
        expect(schedule).toBeGreaterThan(write);
        expect(setString).toMatch(
            /if \(expiresInMs > 0 && expiresInMs\.isFinite\(\)\) \{\s*val clear = PendingClear\(value\)\s*pendingClear = clear/
        );
    });

    it('cancels the clear of the previous copy before writing', () => {
        const setString = body(SET_STRING);
        const cancelled = setString.indexOf('cancelPendingClear()');
        expect(cancelled).toBeGreaterThan(-1);
        expect(cancelled).toBeLessThan(
            setString.indexOf('clipboard.setPrimaryClip(clip)')
        );
        const cancel = body(CANCEL);
        expect(cancel).toMatch(/pendingClear = null/);
        expect(cancel).toMatch(/mainHandler\.removeCallbacks\(clear\)/);
        expect(cancel).toMatch(
            /clipboard\.removePrimaryClipChangedListener\(clear\)/
        );
    });

    it('at the expiry leaves the clip to ClipboardUtils while ZEUS has focus', () => {
        const expire = body(EXPIRE);
        const stale = expire.indexOf('if (pendingClear !== this) return');
        const focus = expire.indexOf(
            'if (reactApplicationContext.currentActivity?.hasWindowFocus() == true) return'
        );
        const clear = expire.indexOf('clipboard.clearPrimaryClip()');
        expect(stale).toBeGreaterThan(-1);
        expect(focus).toBeGreaterThan(stale);
        expect(clear).toBeGreaterThan(focus);
    });

    it('clears without reading the clipboard, which needs focus', () => {
        expect(body(EXPIRE)).not.toMatch(/\.primaryClip\b|getPrimaryClip/);
    });

    it('keeps text that replaced the secret while ZEUS could read it', () => {
        expect(body(SET_STRING)).toMatch(
            /clipboard\.addPrimaryClipChangedListener\(clear\)/
        );
        const changed = body(CHANGED);
        expect(changed).toMatch(/if \(pendingClear !== this\) return/);
        // A refused read returns null and leaves the clear pending
        expect(changed).toMatch(/val clip = clipboard\.primaryClip \?: return/);
        expect(changed).toMatch(
            /if \(clip\.itemCount == 0 \|\| clip\.getItemAt\(0\)\.text\?\.toString\(\) != value\) \{\s*cancelPendingClear\(\)\s*\}/
        );
    });

    it('takes one lock on the native modules thread and the main thread', () => {
        for (const declaration of [SET_STRING, EXPIRE, CHANGED])
            expect(body(declaration)).toMatch(
                /^\{\s*(?:try \{\s*)?synchronized\(lock\) \{/
            );
    });
});
