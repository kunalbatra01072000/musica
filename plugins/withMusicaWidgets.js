// expo-widgets' plugin always configures iOS (App Group entitlement + widget extension target)
// once a bundle ID is set. That breaks free-Apple-ID signing, so unless the iOS widget is
// explicitly enabled only the plugin's Android half is applied.
const withWidgets = require('expo-widgets/plugin/build/withWidgets').default;
const withAndroidWidgets = require('expo-widgets/plugin/build/android/withAndroidWidgets').default;

module.exports = function withMusicaWidgets(config, { ios = false, ...props } = {}) {
  if (ios) return withWidgets(config, props);
  return withAndroidWidgets(config, { ...props, widgets: props.widgets ?? [] });
};