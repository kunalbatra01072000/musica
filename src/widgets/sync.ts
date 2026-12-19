import Constants from 'expo-constants';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import { absUri } from '../lib/paths';
import { next, previous, togglePlay } from '../player/engine';
import { currentTrack, type PlayerState, usePlayer } from '../player/store';
import type { NowPlayingProps } from './types';

type WidgetsModule = typeof import('expo-widgets');

/** iOS widgets need App Groups and are only built when MUSICA_IOS_WIDGET=1 (see app.config.ts). */
const enabled = Platform.OS === 'android' || !!Constants.expoConfig?.extra?.iosWidget;

/** A file:// artwork URI the widget can read (iOS: copied into the shared App Group folder). */
function widgetArtwork(rel: string | null, widgetsDir: string | null): string | null {
  const src = rel ? absUri(rel) : undefined;
  if (!src) return null;
  if (Platform.OS !== 'ios') return src;
  if (!widgetsDir) return null;
  try {
    const dest = new File(`${widgetsDir.replace(/\/$/, '')}/now-playing.jpg`);
    if (dest.exists) dest.delete();
    new File(src).copy(dest);
    return dest.uri.replace(/^file:\/\//, '');
  } catch {
    return null;
  }
}

/** Keeps the Now Playing widget in sync and routes its buttons to the player. */
export function startWidgetSync(): void {
  if (!enabled) return;
  let mod: WidgetsModule;
  let widget: { updateSnapshot(p: NowPlayingProps): void };
  try {
    // Required lazily so a build without widgets never loads the native module.
    /* eslint-disable @typescript-eslint/no-require-imports */
    mod = require('expo-widgets') as WidgetsModule;
    widget = require('./NowPlayingWidget').default;
    /* eslint-enable @typescript-eslint/no-require-imports */
  } catch {
    return;
  }
  let lastKey = '';
  let artKey: string | null = null;
  let artwork: string | null = null;
  const push = (s: PlayerState) => {
    const t = currentTrack(s);
    const key = `${t?.id}|${t?.artwork}|${s.playing}|${t?.title}|${t?.artist}`;
    if (key === lastKey) return;
    lastKey = key;
    if ((t?.artwork ?? null) !== artKey) {
      artKey = t?.artwork ?? null;
      artwork = widgetArtwork(artKey, mod.widgetsDirectory);
    }
    try {
      widget.updateSnapshot({
        title: t?.title ?? '',
        artist: t?.artist ?? '',
        artwork,
        playing: s.playing,
        hasTrack: !!t,
      });
    } catch {
      // No widget on the home screen, or widgets unsupported: ignore.
    }
  };
  usePlayer.subscribe(push);
  push(usePlayer.getState());
  mod.addUserInteractionListener((e) => {
    if (e.source !== 'NowPlaying') return;
    if (e.target === 'toggle') void togglePlay();
    else if (e.target === 'next') void next();
    else if (e.target === 'previous') void previous();
  });
}
