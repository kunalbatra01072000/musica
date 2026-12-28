import type { ChordSpan } from '../../guitar/chords';
import type { Db } from '../types';

/** A song's chords for Guitar mode (src/guitar/analyze.ts). */
export interface GuitarChart {
  /** 'btc': the chord model; 'template': basic chords without it. */
  source: 'btc' | 'template';
  duration: number;
  bpm: number;
  steady: boolean;
  beats: number[];
  bars: number[];
  /** Detected key: tonic pitch class (0 = C) and mode. */
  key: number;
  minor: boolean;
  keyConfidence: number;
  chords: ChordSpan[];
  /** Suggested strumming: pattern id, how sure, and whether it came from the song's accents. */
  strum: { pattern: string; confidence: 'high' | 'medium' | 'low'; fromSong: boolean };
}

export async function getGuitarChart(
  db: Db,
  trackId: number,
  version: number,
): Promise<GuitarChart | null> {
  const r = await db.get<{ chart: string }>(
    'SELECT chart FROM guitar_charts WHERE track_id = ? AND version = ?',
    [trackId, version],
  );
  if (!r) return null;
  try {
    return JSON.parse(r.chart) as GuitarChart;
  } catch {
    return null;
  }
}

export async function saveGuitarChart(
  db: Db,
  trackId: number,
  version: number,
  chart: GuitarChart,
): Promise<void> {
  await db.run(
    'INSERT OR REPLACE INTO guitar_charts (track_id, version, chart, created_at) VALUES (?, ?, ?, ?)',
    [trackId, version, JSON.stringify(chart), Date.now()],
  );
}

export async function deleteGuitarChart(db: Db, trackId: number): Promise<void> {
  await db.run('DELETE FROM guitar_charts WHERE track_id = ?', [trackId]);
}
