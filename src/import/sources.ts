import * as DocumentPicker from 'expo-document-picker';
import { Directory, File } from 'expo-file-system';
import { Platform } from 'react-native';

import { openDb } from '../db/client';
import { matchLyricsFile, setLyrics } from '../db/repos/lyrics';
import { bumpLibrary } from '../store/library';
import { toast } from '../store/toast';
import { EXT_FORMAT, extOf } from '../tags/types';
import type { DeviceImportItem } from './deviceEnv';
import type { ImportDestination } from './destination';
import { enqueueImport, whenImported } from './queue';

const MIME_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/aacp': 'aac',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
};

/** Ensures the display name carries a usable extension (content:// names can be opaque). */
export function nameFor(uri: string, name?: string | null, mime?: string | null): string {
  let n = name || decodeURIComponent(uri.split('/').pop() ?? 'track').split('?')[0]!;
  if (!EXT_FORMAT[extOf(n)] && !n.toLowerCase().endsWith('.lrc')) {
    let m = mime;
    if (!m) {
      try {
        m = new File(uri).type;
      } catch {
        m = null;
      }
    }
    const ext = m ? MIME_EXT[m.toLowerCase()] : undefined;
    if (ext) n = `${n}.${ext}`;
  }
  return n;
}

export const isAudioName = (name: string) => !!EXT_FORMAT[extOf(name)];
export const isLyricsName = (name: string) => ['lrc', 'txt'].includes(extOf(name));

export async function pickAudioFiles(dest?: ImportDestination): Promise<void> {
  const res = await DocumentPicker.getDocumentAsync({
    // expo-document-picker takes MIME types (it maps them to UTTypes on iOS).
    type: Platform.OS === 'ios' ? ['audio/*', 'audio/flac'] : ['audio/*'],
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (res.canceled) return;
  enqueueImport(
    res.assets.map((a) => ({
      uri: a.uri,
      name: nameFor(a.uri, a.name, a.mimeType),
      temporary: true,
      dest,
    })),
  );
}

function collectAudio(
  dir: Directory,
  out: DeviceImportItem[],
  lyrics: { uri: string; name: string }[],
  depth = 0,
) {
  if (depth > 8 || out.length > 10_000) return;
  for (const entry of dir.list()) {
    if (entry instanceof Directory) collectAudio(entry, out, lyrics, depth + 1);
    else {
      const name = nameFor(entry.uri, entry.name);
      if (isAudioName(name)) out.push({ uri: entry.uri, name });
      else if (name.toLowerCase().endsWith('.lrc')) lyrics.push({ uri: entry.uri, name });
    }
  }
}

/** Folder scan via the system directory picker (Android SAF; iOS where supported). */
export async function pickFolder(dest?: ImportDestination): Promise<void> {
  let dir: Directory;
  try {
    dir = await Directory.pickDirectoryAsync();
  } catch (e) {
    const msg = (e as Error).message ?? '';
    if (/cancel/i.test(msg)) return;
    toast('Folders unavailable — pick files instead', 'folder-open');
    return pickAudioFiles(dest);
  }
  const items: DeviceImportItem[] = [];
  const lyrics: { uri: string; name: string }[] = [];
  try {
    collectAudio(dir, items, lyrics);
  } catch {
    toast("Couldn't read that folder", 'alert-circle');
    return;
  }
  if (!items.length) {
    toast('No music in that folder', 'musical-note');
    return;
  }
  enqueueImport(dest ? items.map((i) => ({ ...i, dest })) : items);
  // .lrc files beside the songs are matched once the songs are in.
  if (lyrics.length) whenImported(() => importLyricsFiles(lyrics, { quiet: true }));
}

async function readText(uri: string): Promise<string> {
  return new File(uri).text();
}

/** Imports .lrc files and matches them to tracks by filename / "Artist - Title". */
export async function pickLyricsFiles(): Promise<void> {
  const res = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: true });
  if (res.canceled) return;
  await importLyricsFiles(res.assets.map((a) => ({ uri: a.uri, name: a.name })));
}

/**
 * Matches .lrc files to songs and returns the summary ("Lyrics added to 2 songs"). It's shown as a
 * toast unless `quiet` (the caller then shows it, e.g. in the import summary).
 */
export async function importLyricsFiles(
  files: { uri: string; name: string }[],
  { quiet = false } = {},
): Promise<string> {
  const db = await openDb();
  let matched = 0;
  for (const f of files) {
    if (!isLyricsName(f.name)) continue;
    const trackId = await matchLyricsFile(db, f.name);
    if (!trackId) continue;
    await setLyrics(db, trackId, 'lrc', await readText(f.uri));
    matched++;
  }
  const unmatched = files.length - matched;
  const message = matched
    ? `Lyrics added to ${matched} song${matched > 1 ? 's' : ''}${unmatched ? ` · ${unmatched} unmatched` : ''}`
    : 'No matching songs for the lyrics';
  if (!quiet) toast(message, matched ? 'document-text' : 'help-circle');
  if (matched) bumpLibrary();
  return message;
}

/** Attaches a picked lyrics file to a specific track. */
export async function attachLyrics(trackId: number): Promise<boolean> {
  const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
  if (res.canceled || !res.assets[0]) return false;
  const db = await openDb();
  await setLyrics(db, trackId, 'lrc', await readText(res.assets[0].uri));
  bumpLibrary();
  toast('Lyrics added', 'document-text');
  return true;
}

/** Handles files opened from other apps ("Open in musica" / "Open with"). */
export function handleIncomingFiles(entries: { uri: string; name?: string | null; mime?: string | null }[]): void {
  const audio: DeviceImportItem[] = [];
  const lyrics: { uri: string; name: string }[] = [];
  for (const e of entries) {
    const name = nameFor(e.uri, e.name, e.mime);
    // iOS copies "Open in" files into Documents/Inbox; we own and can move them.
    const temporary = e.uri.includes('/Inbox/');
    if (isAudioName(name)) audio.push({ uri: e.uri, name, temporary });
    else if (name.toLowerCase().endsWith('.lrc')) lyrics.push({ uri: e.uri, name });
  }
  if (audio.length) enqueueImport(audio);
  if (lyrics.length) whenImported(() => importLyricsFiles(lyrics, { quiet: true }));
}
