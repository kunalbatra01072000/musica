import type { ConfigContext, ExpoConfig } from 'expo/config';

// APP_VARIANT=development builds the dev client with its own bundle ID so it can be
// installed next to the release build (uses 2 of the 3 free-Apple-ID sideload slots).
const IS_DEV = process.env.APP_VARIANT === 'development';
// `||` (not `??`): CI passes an empty string when the repo variable isn't set.
const BASE_ID = process.env.MUSICA_BUNDLE_ID || 'com.musica.player';
const BUNDLE_ID = IS_DEV ? `${BASE_ID}.dev` : BASE_ID;

// The iOS home-screen widget needs an App Group and a second App ID, which a free Apple ID
// may not grant. Off unless MUSICA_IOS_WIDGET=1 (ios.yml "ios_widget" input).
const IOS_WIDGET = process.env.MUSICA_IOS_WIDGET === '1' || process.env.MUSICA_IOS_WIDGET === 'true';

const NOW_PLAYING_WIDGET = {
  name: 'NowPlaying',
  displayName: 'Now Playing',
  description: 'What’s playing, with play/pause and skip.',
  android: {
    targetCellWidth: 4,
    targetCellHeight: 2,
    minWidth: 250,
    minHeight: 110,
    resizeMode: 'horizontal',
    initialLayout: 'src/widgets/NowPlayingWidget.android.tsx',
  },
  ios: IOS_WIDGET
    ? {
        supportedFamilies: ['systemSmall', 'systemMedium'],
        initialLayout: 'src/widgets/NowPlayingWidget.ios.tsx',
      }
    : null,
};

/**
 * Widget plugin props. expo-widgets always configures iOS (App Group entitlement + widget
 * target) once a bundle ID is set, which breaks free-Apple-ID signing, so
 * plugins/withMusicaWidgets.js applies only its Android half unless the flag is on.
 */
const WIDGETS_PLUGIN = { ios: IOS_WIDGET, enableAndroid: true, widgets: [NOW_PLAYING_WIDGET] };

const MIC_PERMISSION =
  'musica uses the microphone when you talk to the voice assistant, and when you sing in Studio to hear you and record you.';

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
  version: '2.0.0',
  platforms: ['ios', 'android'],
  scheme: IS_DEV ? 'musica-dev' : 'musica',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  backgroundColor: '#0B0B0F',
  ios: {
    bundleIdentifier: BUNDLE_ID,
    // CI passes its run number, so every build installs as a newer version.
    buildNumber: process.env.MUSICA_BUILD_NUMBER || '1',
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
      // Lyric videos (Studio): the share sheet's "Save Video" adds them to Photos. A usage
      // string, not an entitlement, so free Apple ID installs are unaffected.
      NSPhotoLibraryAddUsageDescription:
        'musica saves the lyric videos you share to your photo library when you choose Save Video.',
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
    // Not needed: files come in via the system pickers (SAF). The mic (voice assistant, Studio
    // karaoke) is requested only when you first use it.
    blockedPermissions: ['android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE'],
    intentFilters: [
      {
        // "Open with musica"
        action: 'VIEW',
        category: ['DEFAULT', 'BROWSABLE'],
        data: [{ scheme: 'content', mimeType: 'audio/*' }, { scheme: 'file', mimeType: 'audio/*' }],
      },
    ],
  },
  // Memoizes components and hooks automatically (JS only; `npx expo lint` checks its rules).
  experiments: { reactCompiler: true },
  plugins: [
    'expo-router',
    [
      'expo-audio',
      {
        enableBackgroundPlayback: true,
        microphonePermission: MIC_PERMISSION,
        recordAudioAndroid: true,
      },
    ],
    [
      // Voice assistant. Speech recognition on iOS needs only its usage string (no entitlement),
      // so the app stays installable with a free Apple ID.
      'expo-speech-recognition',
      {
        microphonePermission: MIC_PERMISSION,
        speechRecognitionPermission:
          'musica turns what you say to the voice assistant into text on this iPhone, to play your music.',
      },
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
    'react-native-fast-tflite',
    ['./plugins/withMusicaWidgets', WIDGETS_PLUGIN],
  ],
  extra: { ...config.extra, iosWidget: IOS_WIDGET },
});
