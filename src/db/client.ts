import * as SQLite from 'expo-sqlite';

import { migrate } from './migrations';
import type { Db, Param } from './types';

export const DB_NAME = 'musica.db';

export function wrapExpoDb(native: SQLite.SQLiteDatabase): Db {
  // Transactions are serialized: expo-sqlite has one connection, so overlapping
  // withTransactionAsync calls would otherwise interleave (and commit each other's writes).
  // Repositories never nest db.tx calls.
  let chain: Promise<unknown> = Promise.resolve();
  return {
    exec: (sql) => native.execAsync(sql),
    run: async (sql, params: Param[] = []) => {
      const r = await native.runAsync(sql, params);
      return { lastInsertRowId: r.lastInsertRowId, changes: r.changes };
    },
    all: (sql, params: Param[] = []) => native.getAllAsync(sql, params),
    get: async (sql, params: Param[] = []) => (await native.getFirstAsync(sql, params)) ?? null,
    tx: (fn) => {
      const run = chain.then(async () => {
        let out: Awaited<ReturnType<typeof fn>> | undefined;
        await native.withTransactionAsync(async () => {
          out = await fn();
        });
        return out as Awaited<ReturnType<typeof fn>>;
      });
      chain = run.catch(() => undefined);
      return run;
    },
  };
}

let nativeDb: SQLite.SQLiteDatabase | null = null;
let db: Db | null = null;
let opening: Promise<Db> | null = null;

export async function openDb(): Promise<Db> {
  if (db) return db;
  opening ??= (async () => {
    nativeDb = await SQLite.openDatabaseAsync(DB_NAME);
    await nativeDb.execAsync('PRAGMA journal_mode = WAL;');
    const wrapped = wrapExpoDb(nativeDb);
    await migrate(wrapped);
    db = wrapped;
    return wrapped;
  })().finally(() => {
    opening = null;
  });
  return opening;
}

export function getDb(): Db {
  if (!db) throw new Error('Database not opened yet');
  return db;
}

/** Closes the connection (used by backup restore before swapping the file). */
export async function closeDb(): Promise<void> {
  const n = nativeDb;
  db = null;
  nativeDb = null;
  if (n) await n.closeAsync();
}

export function dbDirectory(): string {
  return SQLite.defaultDatabaseDirectory;
}

/** Absolute filesystem path of the open database file. */
export async function dbFilePath(): Promise<string> {
  await openDb();
  return nativeDb!.databasePath;
}
