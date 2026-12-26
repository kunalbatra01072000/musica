import { create } from 'zustand';

import { bumpLibrary } from '../store/library';
import { useToast } from '../store/toast';
import { deviceEnv, type DeviceImportItem } from './deviceEnv';
import { placeImported } from './destination';
import { importOne, type ImportEnv, type ImportOutcome } from './pipeline';

export interface SkippedFile {
  name: string;
  reason: string;
}

export interface ImportState {
  running: boolean;
  total: number;
  processed: number;
  added: number;
  duplicates: number;
  /** Files not imported, and why (not audio, damaged, unsupported or failed). */
  skipped: SkippedFile[];
  current?: string;
}

const initial: ImportState = {
  running: false,
  total: 0,
  processed: 0,
  added: 0,
  duplicates: 0,
  skipped: [],
};

export const useImport = create<ImportState>(() => initial);

const pending: DeviceImportItem[] = [];
let toastId: number | null = null;
/** Work to run after an import; what it returns is added to the import summary. */
type AfterImport = () => Promise<string | null | void> | string | null | void;
const afterRun: AfterImport[] = [];

/**
 * Runs [fn] once everything queued so far is imported (e.g. to match lyrics files to the songs).
 * Its result ("Lyrics added to 2 songs") joins the import summary instead of replacing it, so the
 * skipped files' Details stay reachable; with no import running it's shown on its own.
 */
export function whenImported(fn: AfterImport): void {
  if (useImport.getState().running) {
    afterRun.push(fn);
    return;
  }
  void Promise.resolve(fn())
    .then((line) => {
      if (line) useToast.getState().show({ message: line, icon: 'document-text' });
    })
    .catch(() => {});
}

/** Why an import outcome left the file out, or null when it's in the library. */
export function skipReason(out: ImportOutcome): string | null {
  switch (out.status) {
    case 'invalid':
      return out.reason;
    case 'unsupported':
      return 'Not a supported audio format';
    case 'failed':
      return out.error;
    default:
      return null;
  }
}

export function summarize(s: ImportState): string {
  const parts: string[] = [];
  if (s.added) parts.push(`${s.added} added`);
  if (s.duplicates) parts.push(`${s.duplicates} already in library`);
  if (s.skipped.length) parts.push(`${s.skipped.length} skipped`);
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
        skipped: skipReason(out)
          ? [...s.skipped, { name: item.name, reason: skipReason(out)! }]
          : s.skipped,
      }));
      const s = useImport.getState();
      if (toastId)
        useToast.getState().update(toastId, {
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
      skipped: [...s.skipped, { name: 'Import', reason: (e as Error).message }],
    }));
  } finally {
    const s = useImport.getState();
    useImport.setState({ running: false, current: undefined });
    bumpLibrary();
    if (toastId) useToast.getState().hide(toastId);
    toastId = null;
    const into = [...placed.values()];
    const skipped = s.skipped.length;
    // Follow-up work (lyrics beside the songs) reports into this one summary.
    const extra: string[] = [];
    for (const fn of afterRun.splice(0)) {
      try {
        const line = await fn();
        if (line) extra.push(line);
      } catch {
        // A failed follow-up doesn't hide the import summary.
      }
    }
    const base =
      into.length === 1
        ? `${into[0]!.count} song${into[0]!.count > 1 ? 's' : ''} added to ${into[0]!.name}${
            skipped ? ` · ${skipped} skipped` : ''
          }`
        : summarize(s);
    const message = [base, ...extra].join(' · ');
    useToast.getState().show(
      {
        message,
        icon: s.added || into.length ? 'checkmark-circle' : 'information-circle',
        // Which files were skipped, and why.
        action: skipped
          ? {
              label: 'Details',
              // Loaded on tap: the import queue stays free of UI code.
              onPress: () => {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const ui = require('../ui/importSkipped') as typeof import('../ui/importSkipped');
                ui.showSkipped(s.skipped);
              },
            }
          : undefined,
      },
      skipped ? 6000 : 3200,
    );
  }
}
