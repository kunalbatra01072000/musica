/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';

import { migrate } from '../../db/migrations';
import type { Db, Param } from '../../db/types';

/** In-memory node:sqlite implementation of the Db interface for tests. */
export async function testDb(): Promise<Db & { raw: DatabaseSync }> {
  const raw = new DatabaseSync(':memory:');
  let depth = 0;
  const db = {
    raw,
    exec: async (sql: string) => {
      raw.exec(sql);
    },
    run: async (sql: string, params: Param[] = []) => {
      const r = raw.prepare(sql).run(...params);
      return { lastInsertRowId: Number(r.lastInsertRowid), changes: Number(r.changes) };
    },
    all: async <T,>(sql: string, params: Param[] = []) => raw.prepare(sql).all(...params) as T[],
    get: async <T,>(sql: string, params: Param[] = []) => (raw.prepare(sql).get(...params) as T) ?? null,
    tx: async <T,>(fn: () => Promise<T>) => {
      // Mirrors production: transactions are serialized and must never nest.
      if (depth > 0) throw new Error('Nested db.tx() is not supported');
      depth++;
      raw.exec('BEGIN');
      try {
        const out = await fn();
        raw.exec('COMMIT');
        return out;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      } finally {
        depth--;
      }
    },
  };
  await migrate(db);
  return db;
}
