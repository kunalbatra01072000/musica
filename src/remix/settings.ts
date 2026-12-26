import { create } from 'zustand';

import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';
import { REMIX_LENGTHS, type RemixLength } from './length';

type AutoKind = 'album' | 'evolution';

/** Settings → Remixes: how long album and artist evolution remixes are; the weekly mix. */
export const useRemixLengths = create<
  Record<AutoKind, RemixLength> & { loaded: boolean; weeklyAuto: boolean }
>(() => ({
  album: 'medium',
  evolution: 'medium',
  weeklyAuto: false,
  loaded: false,
}));

const key = (kind: AutoKind) => `remix.length.${kind}`;
const WEEKLY_KEY = 'remix.weekly.auto';

export async function loadRemixLengths(): Promise<void> {
  if (useRemixLengths.getState().loaded) return;
  const db = await openDb();
  const [album, evolution, weeklyAuto] = await Promise.all([
    getSetting<RemixLength>(db, key('album'), 'medium'),
    getSetting<RemixLength>(db, key('evolution'), 'medium'),
    getSetting<boolean>(db, WEEKLY_KEY, false),
  ]);
  useRemixLengths.setState({ album, evolution, weeklyAuto, loaded: true });
}

/** "Your week in a mix" made automatically once a week (while musica is open). */
export async function setWeeklyAuto(on: boolean): Promise<void> {
  useRemixLengths.setState({ weeklyAuto: on });
  await setSetting(await openDb(), WEEKLY_KEY, on);
}

export async function setRemixLength(kind: AutoKind, length: RemixLength): Promise<void> {
  useRemixLengths.setState({ [kind]: length });
  await setSetting(await openDb(), key(kind), length);
}

/** The length multiplier for a new album or evolution remix. */
export async function remixLengthScale(kind: AutoKind): Promise<number> {
  await loadRemixLengths();
  return REMIX_LENGTHS[useRemixLengths.getState()[kind]]?.scale ?? 1;
}
