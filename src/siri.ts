import { AppState, Platform } from 'react-native';

import { resolveSiri } from './auto/tree';
import { openDb } from './db/client';
import { MusicaMedia } from './native/media';
import { playTracks } from './player/engine';
import { toast } from './store/toast';

/** Sent by the App Intents in plugins/ios/MusicaSiri.swift. */
export interface SiriCommand {
  action?: string;
  /** A list ID from src/auto/tree.ts (album:3, artist:5, pl:2, shuffle) or song:<trackId>. */
  id?: string;
  query?: string;
  name?: string;
  /** Unix seconds when Siri sent it. */
  at?: string;
}

/** Commands older than this are from an earlier session and are ignored. */
const MAX_AGE_S = 120;

async function handle(cmd: SiriCommand | null) {
  if (!cmd) return;
  if (cmd.at && Date.now() / 1000 - Number(cmd.at) > MAX_AGE_S) return;
  const req = await resolveSiri(await openDb(), cmd);
  if (!req) {
    const what = cmd.query ?? cmd.name;
    toast(what ? `Couldn’t find “${what}” in your library` : 'Nothing to play yet', 'search');
    return;
  }
  await playTracks(req.tracks, req.index, { shuffle: req.shuffle, context: req.context });
}

/** Plays whatever Siri asked for, now and whenever another shortcut runs. iOS only. */
export function startSiri(): void {
  const media = MusicaMedia;
  if (Platform.OS !== 'ios' || !media?.takeSiriCommand) return;
  const take = () => void handle(media.takeSiriCommand!() as SiriCommand | null).catch(() => {});
  media.addListener('onSiri', take);
  AppState.addEventListener('change', (s) => {
    if (s === 'active') take();
  });
  take();
}
