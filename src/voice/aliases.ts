import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';
import type { PlayKind } from './grammar';
import { fold } from './phonetic';
import type { Entity } from './resolve';

/**
 * Learned names: when you pick from "Which one?", what was heard is remembered for that choice,
 * so saying it again plays it straight away. Stored in the app settings (on this phone only).
 */

const KEY = 'voice.aliases';
/** Keeps the newest this many. */
const MAX = 300;

type Aliases = Record<string, { kind: PlayKind; id: number; name: string; at: number }>;

let cache: Aliases | null = null;

async function load(): Promise<Aliases> {
  cache ??= await getSetting<Aliases>(await openDb(), KEY, {});
  return cache;
}

async function save(a: Aliases): Promise<void> {
  cache = a;
  await setSetting(await openDb(), KEY, a);
}

export async function learnAlias(
  heard: string,
  e: Pick<Entity, 'kind' | 'id' | 'name'>,
): Promise<void> {
  const key = fold(heard);
  if (!key) return;
  const a = { ...(await load()), [key]: { kind: e.kind, id: e.id, name: e.name, at: Date.now() } };
  const keys = Object.keys(a);
  if (keys.length > MAX)
    for (const k of keys.sort((x, y) => a[x]!.at - a[y]!.at).slice(0, keys.length - MAX))
      delete a[k];
  await save(a);
}

/** What a heard name was learned as, if it was. */
export async function aliasFor(heard: string): Promise<{ kind: PlayKind; id: number } | null> {
  return (await load())[fold(heard)] ?? null;
}

/** Names of learned choices (for the recognizer's hints). */
export async function learnedNames(): Promise<string[]> {
  return Object.values(await load())
    .sort((a, b) => b.at - a.at)
    .map((a) => a.name);
}

export async function aliasCount(): Promise<number> {
  return Object.keys(await load()).length;
}

export async function forgetAliases(): Promise<void> {
  await save({});
}

/** Tests start from a clean slate. */
export const resetAliasCache = () => {
  cache = null;
};
