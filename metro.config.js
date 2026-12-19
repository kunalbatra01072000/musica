// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// On-device ML model (src/ml/analyzer.ts).
config.resolver.assetExts.push('tflite');

module.exports = config;
