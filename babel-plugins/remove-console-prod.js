/**
 * Strips debug/info/log console.* calls in production bundles so Hermes release
 * builds skip argument serialization and native logging overhead.
 *
 * Preserves console.error, console.warn, and console.assert by default
 * (configurable via options.exclude), respects local bindings shadowing
 * `console`, and replaces expression-position calls (e.g.
 * `cond && console.log(x)`) with `void 0`.
 */
module.exports = function removeConsoleProdPlugin({ types: t }, options = {}) {
    const exclude = new Set(options.exclude || ['error', 'warn', 'assert']);

    const getConsoleMethodName = (callPath) => {
        const callee = callPath.get('callee');
        if (!callee.isMemberExpression()) {
            return null;
        }
        const obj = callee.get('object');
        if (!obj.isIdentifier({ name: 'console' })) {
            return null;
        }
        if (callPath.scope.getBinding('console')) {
            return null;
        }
        const prop = callee.get('property');
        if (!callee.node.computed && prop.isIdentifier()) {
            return prop.node.name;
        }
        if (callee.node.computed && prop.isStringLiteral()) {
            return prop.node.value;
        }
        return null;
    };

    const isStrippableConsoleCall = (path) => {
        const methodName = getConsoleMethodName(path);
        return methodName !== null && !exclude.has(methodName);
    };

    const hasSideEffectfulArgument = (callPath) => {
        let unsafe = false;
        const markUnsafe = (innerPath) => {
            unsafe = true;
            innerPath.stop();
        };
        for (const argPath of callPath.get('arguments')) {
            if (
                argPath.isUpdateExpression() ||
                argPath.isAssignmentExpression() ||
                argPath.isAwaitExpression() ||
                argPath.isYieldExpression()
            ) {
                return true;
            }
            if (argPath.isCallExpression()) {
                const nestedMethod = getConsoleMethodName(argPath);
                if (nestedMethod !== null && exclude.has(nestedMethod)) {
                    return true;
                }
            }
            argPath.traverse({
                UpdateExpression: markUnsafe,
                AssignmentExpression: markUnsafe,
                AwaitExpression: markUnsafe,
                YieldExpression: markUnsafe,
                CallExpression(innerPath) {
                    const nestedMethod = getConsoleMethodName(innerPath);
                    if (nestedMethod !== null && exclude.has(nestedMethod)) {
                        markUnsafe(innerPath);
                    }
                }
            });
            if (unsafe) {
                return true;
            }
        }
        return false;
    };

    return {
        name: 'remove-console-prod',
        visitor: {
            CallExpression(path) {
                if (
                    !isStrippableConsoleCall(path) ||
                    hasSideEffectfulArgument(path)
                ) {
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
