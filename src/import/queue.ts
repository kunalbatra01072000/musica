import { create } from 'zustand';

import { bumpLibrary } from '../store/library';
import { useToast } from '../store/toast';
import { deviceEnv, type DeviceImportItem } from './deviceEnv';
import { placeImported } from './destination';
import { importOne, type ImportEnv } from './pipeline';

export interface ImportState {
  running: boolean;
  total: number;
  processed: number;
  added: number;
  duplicates: number;
  unsupported: number;
  failed: { name: string; error: string }[];
  current?: string;
}

const initial: ImportState = {
  running: false,
  total: 0,
  processed: 0,
  added: 0,
  duplicates: 0,
  unsupported: 0,
  failed: [],
};

export const useImport = create<ImportState>(() => initial);

const pending: DeviceImportItem[] = [];
let toastId: number | null = null;
const afterRun: (() => void)[] = [];

/** Runs [fn] once everything queued so far is imported (e.g. to match lyrics files to the songs). */
export function whenImported(fn: () => void): void {
  if (useImport.getState().running) afterRun.push(fn);
  else fn();
}

export function summarize(s: ImportState): string {
  const parts: string[] = [];
  if (s.added) parts.push(`${s.added} added`);
  if (s.duplicates) parts.push(`${s.duplicates} already in library`);
  if (s.failed.length + s.unsupported) parts.push(`${s.failed.length + s.unsupported} skipped`);
  return parts.join(' · ') || 'Nothing imported';
}

/** Queues files for import; processing runs in the background and survives individual failures. */
export function enqueueImport(items: DeviceImportItem[]): void {
  if (!items.length) return;
  pending.push(...items);
  const s = useImport.getState();
  useImport.setState(
    s.running
      ? { total: s.total + items.length }
      : { ...initial, running: true, total: items.length },
  );
  if (!s.running) void run();
}

async function run() {
  const t = useToast.getState();
  const placed = new Map<string, { name: string; count: number }>();
  toastId = t.show({ message: 'Importing…', icon: 'download', progress: 0, sticky: true });
  try {
    // Fresh env per run: a backup restore may have reopened the database since the last import.
    const env: ImportEnv = await deviceEnv();
    let sinceBump = 0;
    while (pending.length) {
      const item = pending.shift()!;
      useImport.setState({ current: item.name });
      const out = await importOne(env, item);
      if (item.dest && (out.status === 'added' || out.status === 'duplicate')) {
        try {
          if (await placeImported(env.db, out.trackId, item.dest)) {
            const key = `${item.dest.kind}:${item.dest.name}`;
            placed.set(key, { name: item.dest.name, count: (placed.get(key)?.count ?? 0) + 1 });
          }
        } catch {
          // The song is still in the library, just not placed.
        }
      }
      useImport.setState((s) => ({
        processed: s.processed + 1,
        added: s.added + (out.status === 'added' ? 1 : 0),
        duplicates: s.duplicates + (out.status === 'duplicate' ? 1 : 0),
        unsupported: s.unsupported + (out.status === 'unsupported' ? 1 : 0),
        failed:
          out.status === 'failed' ? [...s.failed, { name: item.name, error: out.error }] : s.failed,
      }));
      const s = useImport.getState();
      if (toastId)
        useToast
          .getState()
          .update(toastId, {
            message: `Importing ${s.processed}/${s.total}`,
            progress: s.processed / s.total,
          });
      if (out.status === 'added' && ++sinceBump >= 10) {
        sinceBump = 0;
        bumpLibrary();
      }
    }
  } catch (e) {
    useImport.setState((s) => ({
      failed: [...s.failed, { name: 'import', error: (e as Error).message }],
    }));
  } finally {
    const s = useImport.getState();
    useImport.setState({ running: false, current: undefined });
    bumpLibrary();
    if (toastId) useToast.getState().hide(toastId);
    toastId = null;
    const into = [...placed.values()];
    const skipped = s.failed.length + s.unsupported;
    const message =
      into.length === 1
        ? `${into[0]!.count} song${into[0]!.count > 1 ? 's' : ''} added to ${into[0]!.name}${
            skipped ? ` · ${skipped} skipped` : ''
          }`
        : summarize(s);
    useToast
      .getState()
      .show(
        { message, icon: s.added || into.length ? 'checkmark-circle' : 'information-circle' },
        3200,
      );
    for (const fn of afterRun.splice(0)) fn();
  }
}
