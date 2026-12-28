import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useIncomingShare } from 'expo-sharing';
import { useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openDb } from '@/db/client';
import { handleIncomingFiles } from '@/import/sources';
import { clearStaging } from '@/lib/maintenance';
import { ensureDirs } from '@/lib/paths';
import { restoreQueue } from '@/player/engine';
import { PlayerOverlay } from '@/player/ui/PlayerOverlay';
import { usePlayer } from '@/player/store';
// Registers its listener at load: replaced remixes are pruned whenever albums are edited.
import '@/remix/prune';
import { RemixPill } from '@/remix/ui/RemixProgress';
import { AppThemeProvider, useTheme } from '@/theme/ThemeProvider';
import { layout, space } from '@/theme/tokens';
import { AlbumDropLayer } from '@/ui/albumDrag';
import { showMic } from '@/ui/chrome';
import { SheetHost } from '@/ui/sheets';
import { useHasMusic } from '@/ui/Welcome';
import { ToastHost } from '@/ui/ToastHost';
import { MIC_SIZE, VoiceAssistant } from '@/voice/ui/VoiceAssistant';

void SplashScreen.preventAutoHideAsync();
SplashScreen.setOptions({ fade: true, duration: 250 });

export default function RootLayout() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let unmounted = false;
    (async () => {
      try {
        ensureDirs();
        clearStaging();
        const db = await openDb();
        // The queue first: the mini player shows it on the first screen.
        void restoreQueue().catch(() => {});
        if (unmounted) return;
        // Listeners, housekeeping and background loops, loaded and started after the first render.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { startBackgroundWork } = require('../startup') as typeof import('../startup');
        stop = startBackgroundWork(db);
      } finally {
        setReady(true);
        void SplashScreen.hideAsync();
      }
    })();
    return () => {
      unmounted = true;
      stop?.();
    };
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
    ['edit', 'smart', 'pick', 'lyrics', 'wrapped', 'sing', 'guitar', 'tuner'].includes(segments[0] as string) ||
    (segments[0] === 'remix' && (segments as string[])[1] === 'new');
  const bottomOffset = insets.bottom + (inTabs ? layout.tabBarHeight : 0) + space.sm;
  const hasQueue = usePlayer((s) => s.queue.length > 0);
  const aboveMini = bottomOffset + (hasQueue ? layout.miniPlayerHeight + space.sm : 0);
  // The voice assistant's mic floats above the tab bar; pills and toasts go above it.
  // No mic until there's something to play.
  const hasMusic = useHasMusic();
  const showVoice = inTabs && !inEditor && !!hasMusic;
  const micRoom = showVoice ? MIC_SIZE + space.sm : 0;
  const route = segments.join('/');
  useEffect(() => showMic(), [route]);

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
          <Stack.Screen
            name="guitar/[id]"
            options={{ presentation: 'fullScreenModal', animation: 'fade', gestureEnabled: false }}
          />
          <Stack.Screen name="tuner" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
          <Stack.Screen name="guitar/sheet/[id]" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
          <Stack.Screen name="recordings" />
          <Stack.Screen name="karaoke" />
          <Stack.Screen name="recording/[id]" />
          <Stack.Screen name="studio" />
          <Stack.Screen name="tips" />
          <Stack.Screen name="edit/track" options={{ ...modal, title: 'Edit info' }} />
          <Stack.Screen name="edit/album/[id]" options={{ ...modal, title: 'Edit album' }} />
          <Stack.Screen name="lyrics/[id]" options={{ ...modal, title: 'Lyrics' }} />
          <Stack.Screen name="smart/[id]" options={{ ...modal, title: 'Smart playlist' }} />
          <Stack.Screen name="pick/[id]" options={{ ...modal, title: 'Add songs' }} />
          <Stack.Screen name="remix/new" options={{ ...modal, title: 'New remix' }} />
          <Stack.Screen name="remix/[id]" />
          <Stack.Screen name="remixes" />
        </Stack>
        {/* Under the player, so the full-screen player covers it. */}
        {!inEditor && <RemixPill bottom={aboveMini + micRoom} />}
        {showVoice && <VoiceAssistant bottom={aboveMini} />}
        {!inEditor && <PlayerOverlay bottomOffset={bottomOffset} />}
        <AlbumDropLayer playerBottom={inEditor ? insets.bottom + space.sm : bottomOffset} />
        <ToastHost bottomOffset={bottomOffset + micRoom} aboveMiniPlayer={!inEditor} />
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
