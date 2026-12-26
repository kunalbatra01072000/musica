import { MIN_REMIX_SECONDS } from '../db/repos/remix';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface Candidate {
  id: number;
  duration: number;
  longForm?: boolean | number | null;
}

/** Whether a song can join a remix: not a remix itself, not an audiobook, long enough. */
export const remixable = (t: Candidate, remixIds: ReadonlySet<number>) =>
  !remixIds.has(t.id) && !t.longForm && t.duration >= MIN_REMIX_SECONDS;

/** Why none of these songs can be remixed, for an empty song list. */
export function whyNoneRemixable(all: Candidate[], remixIds: ReadonlySet<number>): string {
  if (!all.length) return 'Import some music first.';
  const parts: string[] = [];
  const short = all.filter(
    (t) => !remixIds.has(t.id) && !t.longForm && t.duration < MIN_REMIX_SECONDS,
  );
  const books = all.filter((t) => !remixIds.has(t.id) && t.longForm);
  const mixes = all.filter((t) => remixIds.has(t.id));
  if (short.length)
    parts.push(`${plural(short.length, 'song')} under ${MIN_REMIX_SECONDS} seconds`);
  if (books.length) parts.push(plural(books.length, 'audiobook'));
  if (mixes.length) parts.push(plural(mixes.length, 'remix', 'remixes'));
  return `Remixes need songs of ${MIN_REMIX_SECONDS} seconds or more. Left out: ${parts.join(', ')}.`;
}
