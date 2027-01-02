import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

// The screen below a sending screen is the review of the same payment,
// which offers to pay it again. On iOS a swipe back would return to it
// while the payment may still settle, so the sending screens turn the
// gesture off in App.tsx; this check keeps that from being removed
// unnoticed.
const SENDING_SCREENS = [
    'SendingOnChain',
    'SendingLightning',
    'CashuSendingLightning',
    'MultimintPayment'
];

const attribute = (
    element: ts.JsxSelfClosingElement,
    name: string
): ts.Expression | undefined => {
    for (const property of element.attributes.properties) {
        if (
            ts.isJsxAttribute(property) &&
            property.name.getText() === name &&
            property.initializer
        ) {
            return ts.isJsxExpression(property.initializer)
                ? property.initializer.expression
                : property.initializer;
        }
    }
    return undefined;
};

// screen name -> the source text of its gestureEnabled option
const gestureEnabledByScreen = (): Map<string, string | undefined> => {
    const filename = path.resolve(__dirname, '..', 'App.tsx');
    const source = ts.createSourceFile(
        filename,
        fs.readFileSync(filename, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
    );
    const screens = new Map<string, string | undefined>();
    const visit = (node: ts.Node) => {
        if (
            ts.isJsxSelfClosingElement(node) &&
            node.tagName.getText() === 'Stack.Screen'
        ) {
            const name = attribute(node, 'name');
            const options = attribute(node, 'options');
            if (name && ts.isStringLiteral(name)) {
                const gestureEnabled =
                    options && ts.isObjectLiteralExpression(options)
                        ? options.properties.find(
                              (property): property is ts.PropertyAssignment =>
                                  ts.isPropertyAssignment(property) &&
                                  property.name.getText() === 'gestureEnabled'
                          )
                        : undefined;
                screens.set(name.text, gestureEnabled?.initializer.getText());
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return screens;
};

describe('sending screens', () => {
    const screens = gestureEnabledByScreen();

    it.each(SENDING_SCREENS)('%s disables swipe back', (screen) => {
        expect(screens.has(screen)).toBe(true);
        expect(screens.get(screen)).toBe('false');
    });
});
