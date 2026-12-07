/**
 * Strips non-error console.* calls in production bundles so Hermes release
 * builds skip argument serialization and native logging overhead.
 *
 * Preserves console.error and console.assert by default (configurable via
 * options.exclude), respects local bindings shadowing `console`, and replaces
 * expression-position calls (e.g. `cond && console.log(x)`) with `void 0`.
 */
module.exports = function removeConsoleProdPlugin({ types: t }, options = {}) {
    const exclude = new Set(options.exclude || ['error', 'assert']);

    const isStrippableConsoleCall = (path) => {
        const callee = path.get('callee');
        if (!callee.isMemberExpression()) {
            return false;
        }
        const obj = callee.get('object');
        if (!obj.isIdentifier({ name: 'console' })) {
            return false;
        }
        if (path.scope.getBinding('console')) {
            return false;
        }
        const prop = callee.get('property');
        let methodName;
        if (!callee.node.computed && prop.isIdentifier()) {
            methodName = prop.node.name;
        } else if (callee.node.computed && prop.isStringLiteral()) {
            methodName = prop.node.value;
        } else {
            return false;
        }
        return !exclude.has(methodName);
    };

    return {
        name: 'remove-console-prod',
        visitor: {
            CallExpression(path) {
                if (!isStrippableConsoleCall(path)) {
                    return;
                }
                if (path.parentPath.isExpressionStatement()) {
                    path.parentPath.remove();
                } else {
                    path.replaceWith(
                        t.unaryExpression('void', t.numericLiteral(0))
                    );
                }
            }
        }
    };
};
