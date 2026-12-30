const pkg = require('../package.json');
module.exports = {
    ...pkg.jest,
    rootDir: '..',
    transform: {
        '^.+\\.(js|jsx|ts|tsx)$': [
            'babel-jest',
            { configFile: './integration/babel.integration.config.js' }
        ]
    }
};
