// Adds Siri & Shortcuts (App Intents) to the iOS app target: copies plugins/ios/MusicaSiri.swift
// into the Xcode project and starts it from AppDelegate. App Intents need no entitlement, so this
// keeps the app installable with a free Apple ID.
const fs = require('fs');
const path = require('path');
const { IOSConfig, withAppDelegate, withXcodeProject } = require('expo/config-plugins');

const FILE = 'MusicaSiri.swift';
const CALL = 'MusicaSiri.start()';
const ANCHOR = /(\n[ \t]*)return super\.application\(application, didFinishLaunchingWithOptions: launchOptions\)/;

const withMusicaSiri = (config) => {
  config = withXcodeProject(config, (c) => {
    const name = c.modRequest.projectName;
    fs.copyFileSync(
      path.join(__dirname, 'ios', FILE),
      path.join(c.modRequest.platformProjectRoot, name, FILE),
    );
    const filepath = `${name}/${FILE}`;
    if (!c.modResults.hasFile(filepath))
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({ filepath, groupName: name, project: c.modResults });
    return c;
  });
  return withAppDelegate(config, (c) => {
    const src = c.modResults.contents;
    if (c.modResults.language !== 'swift') throw new Error('withMusicaSiri: expected a Swift AppDelegate');
    if (src.includes(CALL)) return c;
    if (!ANCHOR.test(src)) throw new Error('withMusicaSiri: AppDelegate launch return not found');
    c.modResults.contents = src.replace(ANCHOR, `$1${CALL}$&`);
    return c;
  });
};

module.exports = withMusicaSiri;
