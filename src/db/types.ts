export type Param = string | number | null;

export interface RunResult {
  lastInsertRowId: number;
  changes: number;
}

/** Minimal async SQLite surface, implemented by expo-sqlite on device and node:sqlite in tests. */
export interface Db {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: Param[]): Promise<RunResult>;
  all<T>(sql: string, params?: Param[]): Promise<T[]>;
  get<T>(sql: string, params?: Param[]): Promise<T | null>;
  tx<T>(fn: () => Promise<T>): Promise<T>;
}
