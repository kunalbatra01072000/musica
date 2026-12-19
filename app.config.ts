import type { ConfigContext, ExpoConfig } from 'expo/config';

// APP_VARIANT=development builds the dev client with its own bundle ID so it can be
// installed next to the release build (uses 2 of the 3 free-Apple-ID sideload slots).
const IS_DEV = process.env.APP_VARIANT === 'development';
// `||` (not `??`): CI passes an empty string when the repo variable isn't set.
const BASE_ID = process.env.MUSICA_BUNDLE_ID || 'com.musica.player';
const BUNDLE_ID = IS_DEV ? `${BASE_ID}.dev` : BASE_ID;

const AUDIO_UTIS = [
  'public.audio',
  'public.mp3',
  'public.mpeg-4-audio',
  'com.apple.m4a-audio',
  'org.xiph.flac',
  'com.microsoft.waveform-audio',
  'public.aiff-audio',
];

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: IS_DEV ? 'musica dev' : 'musica',
  slug: 'musica',
  version: '1.0.0',
  platforms: ['ios', 'android'],
  scheme: IS_DEV ? 'musica-dev' : 'musica',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  backgroundColor: '#0B0B0F',
  ios: {
    bundleIdentifier: BUNDLE_ID,
    supportsTablet: false,
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      // "Open in musica" from Files / other apps. iOS copies the file into Documents/Inbox.
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'Audio',
          CFBundleTypeRole: 'Viewer',
          LSHandlerRank: 'Alternate',
          LSItemContentTypes: AUDIO_UTIS,
        },
        {
          CFBundleTypeName: 'Lyrics',
          CFBundleTypeRole: 'Viewer',
          LSHandlerRank: 'Alternate',
          LSItemContentTypes: ['public.plain-text'],
        },
      ],
      LSSupportsOpeningDocumentsInPlace: false,
    },
  },
  android: {
    package: BUNDLE_ID,
    adaptiveIcon: {
      backgroundColor: '#0B0B0F',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
    permissions: ['android.permission.POST_NOTIFICATIONS'],
    // Not needed: playback only, files come in via the system pickers (SAF).
    blockedPermissions: [
      'android.permission.RECORD_AUDIO',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ],
    intentFilters: [
      {
        // "Open with musica"
        action: 'VIEW',
        category: ['DEFAULT', 'BROWSABLE'],
        data: [{ scheme: 'content', mimeType: 'audio/*' }, { scheme: 'file', mimeType: 'audio/*' }],
      },
    ],
  },
  plugins: [
    'expo-router',
    [
      'expo-audio',
      { enableBackgroundPlayback: true, microphonePermission: false, recordAudioAndroid: false },
    ],
    ['expo-sqlite', { enableFTS: true }],
    [
      'expo-sharing',
      {
        // iOS share extensions need App Groups (paid Apple account) — iOS uses "Open in" instead.
        ios: { enabled: false },
        android: {
          enabled: true,
          singleShareMimeTypes: ['audio/*'],
          multipleShareMimeTypes: ['audio/*'],
        },
      },
    ],
    ['expo-image-picker', { photosPermission: 'Choose artwork for your albums.', cameraPermission: false }],
    [
      'expo-splash-screen',
      {
        image: './assets/splash-icon.png',
        imageWidth: 160,
        resizeMode: 'contain',
        backgroundColor: '#F7F7F9',
        dark: { backgroundColor: '#0B0B0F' },
      },
    ],
    'expo-font',
  ],
});
