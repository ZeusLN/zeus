const babel = require('@babel/core');
const path = require('path');

const pluginPath = path.resolve(__dirname, 'remove-console-prod.js');
const babelConfigPath = path.resolve(__dirname, '..', 'babel.config.js');

const transformWithPlugin = (code, options = {}) =>
    babel.transformSync(code, {
        babelrc: false,
        configFile: false,
        plugins: [[pluginPath, options]]
    }).code;

describe('remove-console-prod Babel plugin', () => {
    it('removes statement-level console.log/warn/info/debug calls', () => {
        const output = transformWithPlugin(`
            function run(x) {
                console.log('a', x);
                console.warn('b');
                console.info('c');
                console.debug('d');
                console['log']('e');
                return x + 1;
            }
        `);
        expect(output).not.toContain('console.');
        expect(output).not.toContain("console['log']");
        expect(output).toContain('return x + 1;');
    });

    it('preserves console.error and console.assert by default', () => {
        const output = transformWithPlugin(`
            console.log('drop');
            console.error('keep error');
            console.assert(true, 'keep assert');
        `);
        expect(output).not.toContain('console.log');
        expect(output).toContain("console.error('keep error')");
        expect(output).toContain("console.assert(true, 'keep assert')");
    });

    it('handles expression-position calls and single-statement branches safely', () => {
        const output = transformWithPlugin(`
            const fn = (ok) => ok && console.log('branch');
            const ret = () => console.warn('arrow');
            if (true) console.log('single');
        `);
        expect(output).not.toContain('console.');
        expect(output).toContain('ok && void 0');
        expect(output).toContain('() => void 0');
        // Output must remain syntactically valid JS
        expect(() =>
            babel.parseSync(output, { babelrc: false, configFile: false })
        ).not.toThrow();
    });

    it('does not strip calls when console is shadowed locally', () => {
        const output = transformWithPlugin(`
            function custom(console) {
                console.log('keep shadowed');
            }
        `);
        expect(output).toContain("console.log('keep shadowed')");
    });

    it('preserves calls whose arguments have mutations, awaits, or excluded console calls', () => {
        const output = transformWithPlugin(`
            async function run(p) {
                let n = 0;
                console.log(++n);
                console.log((n = 5));
                console.log(await p);
                console.log(console.error('nested'));
                console.log('plain', n);
                return n;
            }
        `);
        expect(output).toContain('console.log(++n)');
        expect(output).toContain('console.log(n = 5)');
        expect(output).toContain('console.log(await p)');
        expect(output).toContain("console.error('nested')");
        expect(output).not.toContain("'plain'");
    });

    it('is enabled only in production env in babel.config.js', () => {
        const prodOutput = babel.transformSync(
            "console.log('drop'); console.error('keep');",
            {
                configFile: babelConfigPath,
                envName: 'production',
                filename: 'sample.js'
            }
        ).code;
        expect(prodOutput).not.toContain('console.log');
        expect(prodOutput).toContain('console.error');

        const devOutput = babel.transformSync(
            "console.log('keep'); console.error('keep');",
            {
                configFile: babelConfigPath,
                envName: 'development',
                filename: 'sample.js'
            }
        ).code;
        expect(devOutput).toContain('console.log');
        expect(devOutput).toContain('console.error');

        const testOutput = babel.transformSync(
            "console.log('keep'); console.error('keep');",
            {
                configFile: babelConfigPath,
                envName: 'test',
                filename: 'sample.js'
            }
        ).code;
        expect(testOutput).toContain('console.log');
        expect(testOutput).toContain('console.error');
    });
});
