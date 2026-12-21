const { getDefaultConfig } = require('expo/metro-config');

const { buildPageScript } = require('./scripts/build-page-script');

// Every way of building the app reads this file, including Xcode, which does not run npm scripts.
buildPageScript();

module.exports = getDefaultConfig(__dirname);
