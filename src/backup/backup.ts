import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as SQLite from 'expo-sqlite';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';

import { closeDb, dbFilePath, openDb } from '../db/client';
import { SCHEMA_VERSION } from '../db/migrations';
import { cleanupOrphans, countTracks } from '../db/repos/library';
import { useImport } from '../import/queue';
import { openSource } from '../lib/device';
import { decodeUtf8, encodeUtf8 } from '../lib/text';
import { ARTWORK, ensureDirs, MUSIC } from '../lib/paths';
import { clearQueue } from '../player/engine';
import { bumpLibrary } from '../store/library';
import { extractEntry, readCentralDirectory } from './zip';

const CHUNK = 512 * 1024;

export interface Manifest {
  app: 'musica';
  format: 1;
  schemaVersion: number;
  createdAt: number;
  includesAudio: boolean;
  tracks: number;
}

export type Progress = (fraction: number) => void;

const toPath = (uriOrPath: string) =>
  uriOrPath.startsWith('file://') ? decodeURI(uriOrPath.slice(7)) : uriOrPath;
const toUri = (path: string) => (path.includes('://') ? path : `file://${encodeURI(path)}`);
const tick = () => new Promise((r) => setTimeout(r, 0));

function listFiles(dir: Directory, prefix: string): { file: File; name: string }[] {
  if (!dir.exists) return [];
  const out: { file: File; name: string }[] = [];
  for (const e of dir.list()) {
    if (e instanceof File) out.push({ file: e, name: `${prefix}/${e.name}` });
  }
  return out;
}

/** Writes a zip with manifest, DB snapshot, artwork and (optionally) audio; returns its URI. */
export async function createBackup(includeAudio: boolean, onProgress?: Progress): Promise<string> {
  const db = await openDb();
  const tmp = new Directory(Paths.cache, 'backup');
  if (tmp.exists) tmp.delete();
  tmp.create({ intermediates: true });

  // VACUUM INTO gives a consistent single-file snapshot even with WAL enabled.
  const snapshot = new File(tmp, 'musica.db');
  await db.exec(`VACUUM INTO '${toPath(snapshot.uri).replace(/'/g, "''")}'`);

  const manifest: Manifest = {
    app: 'musica',
    format: 1,
    schemaVersion: SCHEMA_VERSION,
    createdAt: Date.now(),
    includesAudio: includeAudio,
    tracks: await countTracks(db),
  };
  const files = [
    { file: snapshot, name: 'musica.db', compress: true },
    ...listFiles(new Directory(Paths.document, ARTWORK), ARTWORK).map((f) => ({
      ...f,
      compress: false,
    })),
    ...(includeAudio
      ? listFiles(new Directory(Paths.document, MUSIC), MUSIC).map((f) => ({
          ...f,
          compress: false,
        }))
      : []),
  ];
  const total = files.reduce((n, f) => n + (f.file.size ?? 0), 0) || 1;

  const stamp = new Date().toISOString().slice(0, 10);
  const out = new File(Paths.cache, `musica-backup-${stamp}.zip`);
  if (out.exists) out.delete();
  out.create();
  const handle = out.open(FileMode.WriteOnly);
  let failed: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) failed = err;
    else handle.writeBytesSync(chunk);
  });

  try {
    const m = new ZipDeflate('manifest.json', { level: 6 });
    zip.add(m);
    m.push(encodeUtf8(JSON.stringify(manifest, null, 2)), true);

    let done = 0;
    for (const f of files) {
      const entry = f.compress ? new ZipDeflate(f.name, { level: 6 }) : new ZipPassThrough(f.name);
      zip.add(entry);
      const h = f.file.open(FileMode.ReadOnly);
      try {
        const size = h.size ?? 0;
        if (size === 0) entry.push(new Uint8Array(0), true);
        while ((h.offset ?? size) < size) {
          const chunk = await h.readBytes(CHUNK);
          const last = (h.offset ?? size) >= size;
          entry.push(chunk, last);
          done += chunk.length;
          onProgress?.(done / total);
          if (failed) throw failed;
          await tick();
        }
      } finally {
        h.close();
      }
    }
    zip.end();
    if (failed) throw failed;
  } finally {
    handle.close();
    tmp.delete();
  }
  return out.uri;
}

export async function exportBackup(includeAudio: boolean, onProgress?: Progress): Promise<void> {
  const uri = await createBackup(includeAudio, onProgress);
  await Sharing.shareAsync(uri, {
    mimeType: 'application/zip',
    UTI: 'public.zip-archive',
    dialogTitle: 'Save backup',
  });
}

const ALLOWED = /^(manifest\.json|musica\.db|artwork\/[\w.-]+|music\/[\w.-]+)$/;

/** Extracts a backup zip into `dest` using the central directory; every entry is CRC-checked. */
async function extract(zipUri: string, dest: Directory, onProgress?: Progress): Promise<void> {
  const src = openSource(zipUri);
  try {
    const entries = await readCentralDirectory(src);
    for (const e of entries) {
      if (e.name.endsWith('/')) continue;
      if (!ALLOWED.test(e.name)) throw new Error(`Unexpected file in backup: ${e.name}`);
    }
    const total = entries.reduce((n, e) => n + e.compressedSize, 0) || 1;
    let done = 0;
    for (const e of entries) {
      if (e.name.endsWith('/')) continue;
      const parts = e.name.split('/');
      const dir = parts.length > 1 ? new Directory(dest, parts[0]!) : dest;
      dir.create({ idempotent: true, intermediates: true });
      const out = new File(dir, parts[parts.length - 1]!);
      out.create({ overwrite: true });
      const wh = out.open(FileMode.WriteOnly);
      try {
        await extractEntry(src, e, (chunk) => wh.writeBytesSync(chunk), CHUNK);
      } finally {
        wh.close();
      }
      done += e.compressedSize;
      onProgress?.(done / total);
      await tick();
    }
  } finally {
    src.close();
  }
}

/** Opens the staged DB read-only-ish to make sure it is a sane, compatible musica library. */
async function validateStagedDb(dir: Directory): Promise<void> {
  const staged = await SQLite.openDatabaseAsync('musica.db', undefined, toPath(dir.uri));
  try {
    const ok = await staged.getFirstAsync<{ integrity_check: string }>('PRAGMA integrity_check');
    if (ok?.integrity_check !== 'ok') throw new Error('Backup library is damaged');
    const v = await staged.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
    if (!v || v.user_version < 1 || v.user_version > SCHEMA_VERSION)
      throw new Error('Backup library version is not supported');
    await staged.getFirstAsync('SELECT COUNT(*) AS n FROM tracks');
  } finally {
    await staged.closeAsync();
  }
}

/** Replaces `parent/name` with files from `incoming`; returns undo/commit actions. */
function swapDir(parent: Directory, name: string, incoming: Directory) {
  const bakName = `${name}.bak`;
  const bak = () => new Directory(parent, bakName);
  const live = () => new Directory(parent, name);
  if (bak().exists) bak().delete();
  if (live().exists) live().rename(bakName);
  const undo = () => {
    if (live().exists) live().delete();
    if (bak().exists) bak().rename(name);
  };
  try {
    const target = live();
    target.create({ intermediates: true });
    for (const e of incoming.list()) if (e instanceof File) e.moveSync(new File(target, e.name));
  } catch (e) {
    undo();
    throw e;
  }
  return { undo, commit: () => bak().exists && bak().delete() };
}

/** Replaces the live DB file (fresh File handles each time: moveSync mutates the instance). */
function swapDbFile(dbPath: string, staged: File) {
  const live = () => new File(toUri(dbPath));
  const bak = () => new File(toUri(`${dbPath}.bak`));
  const side = (s: string) => new File(toUri(dbPath + s));
  if (bak().exists) bak().delete();
  if (live().exists) live().moveSync(bak());
  for (const s of ['-wal', '-shm']) if (side(s).exists) side(s).delete();
  const undo = () => {
    if (live().exists) live().delete();
    for (const s of ['-wal', '-shm']) if (side(s).exists) side(s).delete();
    if (bak().exists) bak().moveSync(live());
  };
  try {
    staged.moveSync(live());
  } catch (e) {
    undo();
    throw e;
  }
  return { undo, commit: () => bak().exists && bak().delete() };
}

export interface RestoreResult {
  tracks: number;
  missing: number;
}

/** Restores a backup picked by the user. Replaces the library DB and artwork (and audio if included). */
export async function pickAndRestore(onProgress?: Progress): Promise<RestoreResult | null> {
  const res = await DocumentPicker.getDocumentAsync({
    type: ['application/zip', 'application/x-zip-compressed', 'public.zip-archive'],
    copyToCacheDirectory: true,
  });
  if (res.canceled || !res.assets[0]) return null;
  return restoreBackup(res.assets[0].uri, onProgress);
}

export async function restoreBackup(zipUri: string, onProgress?: Progress): Promise<RestoreResult> {
  if (useImport.getState().running) throw new Error('Wait for the import to finish');
  const stage = new Directory(Paths.cache, 'restore');
  if (stage.exists) stage.delete();
  stage.create({ intermediates: true });
  try {
    await extract(zipUri, stage, (f) => onProgress?.(f * 0.8));
    const mf = new File(stage, 'manifest.json');
    if (!mf.exists) throw new Error('Not a musica backup');
    const manifest = JSON.parse(decodeUtf8(await mf.bytes())) as Manifest;
    if (manifest.app !== 'musica' || manifest.format !== 1) throw new Error('Not a musica backup');
    if (manifest.schemaVersion > SCHEMA_VERSION)
      throw new Error('Backup is from a newer version of musica');
    if (!new File(stage, 'musica.db').exists) throw new Error('Backup has no library');
    await validateStagedDb(stage);

    clearQueue();
    const dbPath = await dbFilePath();
    await closeDb();

    // Swap everything, keeping undo actions until the new library opens successfully.
    const swaps: { undo: () => void; commit: () => unknown }[] = [];
    try {
      swaps.push(swapDbFile(dbPath, new File(stage, 'musica.db')));
      const art = new Directory(stage, ARTWORK);
      if (!art.exists) art.create();
      swaps.push(swapDir(Paths.document, ARTWORK, art));
      if (manifest.includesAudio) {
        const music = new Directory(stage, MUSIC);
        if (!music.exists) music.create();
        swaps.push(swapDir(Paths.document, MUSIC, music));
      }
      await openDb(); // runs migrations for older backups
    } catch (e) {
      await closeDb().catch(() => undefined);
      for (const s of swaps.reverse()) {
        try {
          s.undo();
        } catch {
          // keep undoing the rest
        }
      }
      await openDb();
      throw e;
    }
    for (const s of swaps) s.commit();
    ensureDirs();

    // Drop tracks whose audio isn't on this device (e.g. a library-only backup on a new phone).
    const db = await openDb();
    const rows = await db.all<{ id: number; file_path: string }>(
      'SELECT id, file_path FROM tracks',
    );
    const missingIds = rows
      .filter((r) => !new File(Paths.document, r.file_path).exists)
      .map((r) => r.id);
    if (missingIds.length) {
      await db.tx(async () => {
        for (const id of missingIds) await db.run('DELETE FROM tracks WHERE id = ?', [id]);
        await cleanupOrphans(db);
      });
    }
    onProgress?.(1);
    bumpLibrary();
    return { tracks: rows.length - missingIds.length, missing: missingIds.length };
  } finally {
    if (stage.exists) stage.delete();
  }
}
