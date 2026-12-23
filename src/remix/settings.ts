import { create } from 'zustand';

import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';
import { REMIX_LENGTHS, type RemixLength } from './length';

type AutoKind = 'album' | 'evolution';

/** Settings → Remixes: how long album and artist evolution remixes are. */
export const useRemixLengths = create<Record<AutoKind, RemixLength> & { loaded: boolean }>(() => ({
  album: 'medium',
  evolution: 'medium',
  loaded: false,
}));

const key = (kind: AutoKind) => `remix.length.${kind}`;

export async function loadRemixLengths(): Promise<void> {
  if (useRemixLengths.getState().loaded) return;
  const db = await openDb();
  const [album, evolution] = await Promise.all([
    getSetting<RemixLength>(db, key('album'), 'medium'),
    getSetting<RemixLength>(db, key('evolution'), 'medium'),
  ]);
  useRemixLengths.setState({ album, evolution, loaded: true });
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
