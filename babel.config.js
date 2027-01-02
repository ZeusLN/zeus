module.exports = function (api) {
  // Restore @react-native/babel-preset's default 'hermes-stable' profile
  // (preserving native classes for Hermes V1). Because MobX 5 legacy decorators
  // require @babel/plugin-transform-class-properties and @react-native/babel-preset
  // runs flow-strip-types before its own TypeScript override, strip TS types
  // (including `declare` fields on BaseModel subclasses) first for first-party
  // .ts/.tsx files, then run legacy decorators + loose class-properties.
  const isProd = api.env('production');

  return {
    presets: ['module:@react-native/babel-preset'],
    overrides: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        plugins: [
          [
            '@babel/plugin-transform-typescript',
            { isTSX: false, allowNamespaces: true, allowDeclareFields: true }
          ],
          ['@babel/plugin-proposal-decorators', { legacy: true }],
          ['@babel/plugin-transform-class-properties', { loose: true }]
        ]
      },
      {
        test: /\.tsx$/,
        exclude: /node_modules/,
        plugins: [
          [
            '@babel/plugin-transform-typescript',
            { isTSX: true, allowNamespaces: true, allowDeclareFields: true }
          ],
          ['@babel/plugin-proposal-decorators', { legacy: true }],
          ['@babel/plugin-transform-class-properties', { loose: true }]
        ]
      }
    ],
    plugins: [
      ...(isProd
        ? [
            [
              './babel-plugins/remove-console-prod',
              { exclude: ['error', 'warn', 'assert'] }
            ]
          ]
        : []),
      'react-native-reanimated/plugin'
    ]
  };
};
