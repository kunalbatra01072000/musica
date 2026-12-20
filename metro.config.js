// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// On-device ML models (src/ml/analyzer.ts, src/ml/mood.ts).
config.resolver.assetExts.push('tflite', 'bin');

module.exports = config;
