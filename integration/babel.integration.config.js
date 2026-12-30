// Babel config for the real-node integration test only: same as the app,
// plus conversion of dynamic import() to require() so Jest can load
// lnmessage's lazily imported TCP socket wrapper.
const base = require('../babel.config.js');
module.exports = {
    ...base,
    plugins: [...(base.plugins || []), '@babel/plugin-transform-dynamic-import']
};
