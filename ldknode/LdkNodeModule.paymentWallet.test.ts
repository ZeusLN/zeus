import fs from 'fs';
import path from 'path';

// Queued async native methods in LdkNodeModule.kt must bind to the node and
// build generation present when the React Native bridge accepts the call, not
// resolve this.node inside moduleScope.launch after a wallet switch
// (project-loupe/audit-zeus#32, LUP-35140).

const read = (file: string) =>
    fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const between = (source: string, start: string, end: string) => {
    const from = source.indexOf(start);
    expect(from).toBeGreaterThanOrEqual(0);
    const to = source.indexOf(end, from + start.length);
    expect(to).toBeGreaterThan(from);
    return source.slice(from, to);
};

const kotlinMethod = (source: string, name: string) => {
    const start = source.indexOf(`    fun ${name}(`);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = source.slice(start);
    const next = rest
        .slice(1)
        .search(/\n {4}(?:@ReactMethod|private fun |fun )/);
    return next === -1 ? rest : rest.slice(0, next + 1);
};

describe('Android LdkNodeModule queued operation wallet binding (source scan)', () => {
    const source = read(
        'android/app/src/main/java/app/zeusln/zeus/LdkNodeModule.kt'
    );

    it('captures node and buildGeneration under nodeLock before moduleScope.launch and rechecks inside', () => {
        const helper = between(
            source,
            'private fun launchWithNode(',
            'private suspend fun rejectSupersededBuild('
        );
        const lockIdx = helper.indexOf('synchronized(nodeLock)');
        const nodeIdx = helper.indexOf('this.node');
        const genIdx = helper.indexOf('this.buildGeneration');
        const launchIdx = helper.indexOf('moduleScope.launch');
        const checkIdx = helper.indexOf('isCurrentBuild(generation)');
        const blockIdx = helper.indexOf('block(node)');

        expect(lockIdx).toBeGreaterThan(-1);
        expect(nodeIdx).toBeGreaterThan(lockIdx);
        expect(genIdx).toBeGreaterThan(lockIdx);
        expect(launchIdx).toBeGreaterThan(genIdx);
        expect(checkIdx).toBeGreaterThan(launchIdx);
        expect(blockIdx).toBeGreaterThan(checkIdx);
    });

    it('never reads this@LdkNodeModule.node outside buildNode and stop', () => {
        const matches = [...source.matchAll(/this@LdkNodeModule\.node/g)];
        expect(matches.length).toBeGreaterThan(0);

        const buildNodeStart = source.indexOf('    fun buildNode(');
        const buildNodeEnd = source.indexOf(
            '    private fun applyBuilderSettings('
        );
        const stopStart = source.indexOf('    fun stop(promise: Promise)');
        const stopEnd = source.indexOf('    fun syncWallets(');

        for (const match of matches) {
            const idx = match.index!;
            const inBuildNode = idx >= buildNodeStart && idx < buildNodeEnd;
            const inStop = idx >= stopStart && idx < stopEnd;
            expect(inBuildNode || inStop).toBe(true);
        }
    });

    it.each([
        'start',
        'syncWallets',
        'sweepRemoteClosedOutputs',
        'openChannel',
        'openChannelFundMax',
        'openChannelWithUtxos',
        'closeChannel',
        'forceCloseChannel',
        'spliceIn',
        'spliceOut',
        'sendToOnchainAddress',
        'sendAllToOnchainAddress',
        'sendToOnchainAddressWithUtxos',
        'sendAllToOnchainAddressWithUtxos',
        'sendBolt11',
        'sendBolt11UsingAmount',
        'sendBolt11Probes',
        'sendBolt11ProbesUsingAmount',
        'sendSpontaneousPayment',
        'bolt12Send',
        'bolt12SendUsingAmount',
        'lsps1RequestChannel',
        'lsps7CreateOrder'
    ])('%s dispatches through launchWithNode', (name) => {
        const body = kotlinMethod(source, name);
        expect(body).toContain('launchWithNode(promise) { node ->');
        expect(body).not.toContain('moduleScope.launch');
        expect(body).not.toContain('this@LdkNodeModule.node');
    });
});

describe('iOS LdkNodeModule queued operation wallet binding (source scan)', () => {
    const source = read('ios/LdkNodeMobile/LdkNodeModule.swift');

    it.each([
        'sendBolt11',
        'sendBolt11UsingAmount',
        'sendBolt11Probes',
        'sendBolt11ProbesUsingAmount',
        'sendSpontaneousPayment',
        'bolt12Send',
        'bolt12SendUsingAmount',
        'sendToOnchainAddress',
        'sendAllToOnchainAddress',
        'sendToOnchainAddressWithUtxos',
        'sendAllToOnchainAddressWithUtxos',
        'openChannel',
        'openChannelFundMax',
        'openChannelWithUtxos',
        'closeChannel',
        'spliceIn',
        'spliceOut'
    ])(
        '%s captures self.getNode() synchronously before any async work',
        (name) => {
            const start = source.indexOf(`    func ${name}(`);
            expect(start).toBeGreaterThanOrEqual(0);
            const rest = source.slice(start);
            const next = rest
                .slice(1)
                .search(/\n {4}(?:@objc|private func |func )/);
            const body = next === -1 ? rest : rest.slice(0, next + 1);
            const getIdx = body.indexOf('self.getNode()');
            expect(getIdx).toBeGreaterThan(-1);
            const asyncIdx = body.indexOf('DispatchQueue.');
            if (asyncIdx !== -1) {
                expect(asyncIdx).toBeGreaterThan(getIdx);
                expect(body.slice(asyncIdx)).not.toContain('getNode()');
                expect(body.slice(asyncIdx)).not.toContain('self.node');
            }
        }
    );
});
