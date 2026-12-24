import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useIncomingShare } from 'expo-sharing';
import { useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openDb } from '@/db/client';
import { onSongsEdited } from '@/db/repos/library';
import { onLyricsChanged } from '@/db/repos/lyrics';
import { handleIncomingFiles } from '@/import/sources';
import { useImport } from '@/import/queue';
import { recoverSinglesArtwork } from '@/import/singlesArtwork';
import { clearStaging, gcArtwork } from '@/lib/maintenance';
import { ensureDirs } from '@/lib/paths';
import { autoLyricsForNewTracks } from '@/lyrics/auto';
import { analyzeNewTracks } from '@/ml/queue';
import { startEnrich } from '@/online/enrich';
import { loadOnline, useOnline } from '@/online/settings';
import { restoreQueue } from '@/player/engine';
import { PlayerOverlay } from '@/player/ui/PlayerOverlay';
import { usePlayer } from '@/player/store';
import { refreshRemixLyrics } from '@/remix/lyrics';
import { pruneReplacedRemixes } from '@/remix/prune';
import { bumpLibrary } from '@/store/library';
import { RemixPill } from '@/remix/ui/RemixProgress';
import { loadStudioSettings } from '@/studio/model';
import { cleanupStudioFiles } from '@/studio/prepare';
import { resumePrepareQueue } from '@/studio/queue';
import { AppThemeProvider, useTheme } from '@/theme/ThemeProvider';
import { layout, space } from '@/theme/tokens';
import { AlbumDropLayer } from '@/ui/albumDrag';
import { SheetHost } from '@/ui/sheets';
import { ToastHost } from '@/ui/ToastHost';

void SplashScreen.preventAutoHideAsync();
SplashScreen.setOptions({ fade: true, duration: 250 });

export default function RootLayout() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        ensureDirs();
        clearStaging();
        const db = await openDb();
        void gcArtwork(db).catch(() => {});
        // Covers for songs that became singles (they used to share "Unknown Album").
        void recoverSinglesArtwork().catch(() => {});
        // Remix lyrics follow their songs' lyrics.
        onLyricsChanged((ids) => {
          void refreshRemixLyrics(db, ids)
            .then((n) => n && bumpLibrary())
            .catch(() => {});
        });
        // Renamed songs are looked up again online (genres, mood, lyrics); their remixes follow.
        onSongsEdited(({ identity }) => {
          if (!identity.length) return;
          startEnrich();
          void autoLyricsForNewTracks().catch(() => {});
          void refreshRemixLyrics(db, identity).catch(() => {});
        });
        // One evolution per artist and one remix per album: older ones are replaced.
        void pruneReplacedRemixes().catch(() => {});
        void restoreQueue().catch(() => {});
        // Fills in missing genres, moods and years from free services (when lookups are on).
        void loadOnline()
          .then(() => startEnrich())
          .catch(() => {});
        // Resume on-device analysis if the user turned it on.
        void analyzeNewTracks().catch(() => {});
        void autoLyricsForNewTracks().catch(() => {});
        void loadStudioSettings().catch(() => {});
        // Clean up first: it removes folders of songs that aren't prepared (yet).
        void cleanupStudioFiles()
          .catch(() => {})
          .then(() => resumePrepareQueue())
          .catch(() => {});
      } finally {
        setReady(true);
        void SplashScreen.hideAsync();
      }
    })();
  }, []);

  if (!ready) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <AppThemeProvider>
        <Shell />
      </AppThemeProvider>
    </GestureHandlerRootView>
  );
}

function Shell() {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const segments = useSegments();
  const inTabs = segments[0] === '(tabs)';
  // Editors are full-screen modals; on Android they share the window with the mini player.
  const inEditor =
    ['edit', 'smart', 'pick', 'lyrics', 'wrapped', 'sing'].includes(segments[0] as string) ||
    (segments[0] === 'remix' && (segments as string[])[1] === 'new');
  const bottomOffset = insets.bottom + (inTabs ? layout.tabBarHeight : 0) + space.sm;
  const hasQueue = usePlayer((s) => s.queue.length > 0);

  const navTheme = useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.bg,
        card: colors.surface,
        text: colors.text,
        primary: colors.accent,
        border: colors.separator,
      },
    };
  }, [isDark, colors]);

  // New songs join the analysis and lyrics queues once an import finishes.
  useEffect(
    () =>
      useImport.subscribe((s, prev) => {
        if (prev.running && !s.running && s.added) {
          void analyzeNewTracks().catch(() => {});
          void autoLyricsForNewTracks(true).catch(() => {});
          startEnrich();
        }
      }),
    [],
  );

  // Turning internet lookups on starts filling in missing info.
  useEffect(
    () =>
      useOnline.subscribe((s, prev) => {
        if (s.enabled && !prev.enabled) startEnrich();
      }),
    [],
  );

  // Page-sheet modals: iOS formSheets don't lay content out below a native header.
  const modal = {
    presentation: 'modal' as const,
    headerShown: true,
    headerShadowVisible: false,
    headerStyle: { backgroundColor: colors.elevated },
    contentStyle: { backgroundColor: colors.elevated },
    headerTintColor: colors.accent,
    headerTitleStyle: { color: colors.text },
  };

  return (
    <ThemeProvider value={navTheme}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.bg },
            animation: 'default',
          }}
        >
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="album/[id]" />
          <Stack.Screen name="artist/[id]" />
          <Stack.Screen name="genre/[id]" />
          <Stack.Screen name="playlist/[id]" />
          <Stack.Screen name="collection/[key]" />
          <Stack.Screen name="stats" />
          <Stack.Screen name="suggestions" />
          <Stack.Screen name="transfer" />
          <Stack.Screen name="health/index" />
          <Stack.Screen name="health/[check]" />
          <Stack.Screen
            name="wrapped/[period]"
            options={{ presentation: 'fullScreenModal', animation: 'fade' }}
          />
          <Stack.Screen
            name="sing/[id]"
            options={{ presentation: 'fullScreenModal', animation: 'fade', gestureEnabled: false }}
          />
          <Stack.Screen name="recordings" />
          <Stack.Screen name="karaoke" />
          <Stack.Screen name="recording/[id]" />
          <Stack.Screen name="studio" />
          <Stack.Screen name="edit/track" options={{ ...modal, title: 'Edit info' }} />
          <Stack.Screen name="edit/album/[id]" options={{ ...modal, title: 'Edit album' }} />
          <Stack.Screen name="lyrics/[id]" options={{ ...modal, title: 'Lyrics' }} />
          <Stack.Screen name="smart/[id]" options={{ ...modal, title: 'Smart playlist' }} />
          <Stack.Screen name="pick/[id]" options={{ ...modal, title: 'Add songs' }} />
          <Stack.Screen name="remix/new" options={{ ...modal, title: 'New remix' }} />
          <Stack.Screen name="remix/[id]" />
        </Stack>
        {/* Under the player, so the full-screen player covers it. */}
        {!inEditor && (
          <RemixPill bottom={bottomOffset + (hasQueue ? layout.miniPlayerHeight + space.sm : 0)} />
        )}
        {!inEditor && <PlayerOverlay bottomOffset={bottomOffset} />}
        <AlbumDropLayer playerBottom={inEditor ? insets.bottom + space.sm : bottomOffset} />
        <ToastHost bottomOffset={bottomOffset} aboveMiniPlayer={!inEditor} />
        <SheetHost />
        {Platform.OS === 'android' && <AndroidShareReceiver />}
      </View>
    </ThemeProvider>
  );
}

/**
 * Android "Share to musica" (ACTION_SEND / SEND_MULTIPLE with audio/*). Android only: on iOS
 * expo-sharing reads payloads from an App Group, which free Apple IDs can't have, and throws.
 */
function AndroidShareReceiver() {
  const { resolvedSharedPayloads, clearSharedPayloads } = useIncomingShare();
  useEffect(() => {
    if (!resolvedSharedPayloads.length) return;
    const files = resolvedSharedPayloads
      .filter((p) => p.contentUri)
      .map((p) => ({ uri: p.contentUri!, name: p.originalName, mime: p.contentMimeType }));
    if (files.length) handleIncomingFiles(files);
    clearSharedPayloads();
  }, [resolvedSharedPayloads, clearSharedPayloads]);
  return null;
}
