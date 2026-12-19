/** Pure queue helpers. `index` is the position of the current item. */

export type Rng = () => number;

export function shuffled<T>(items: T[], rng: Rng = Math.random): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Shuffles only the upcoming items; history and the current item keep their place. */
export function shuffleUpcoming<T>(queue: T[], index: number, rng: Rng = Math.random): T[] {
  return [...queue.slice(0, index + 1), ...shuffled(queue.slice(index + 1), rng)];
}

/** Restores the original order, keeping the current item current. */
export function unshuffle<T>(
  original: T[],
  current: T | undefined,
  key: (t: T) => unknown,
): { queue: T[]; index: number } {
  const index =
    current === undefined
      ? 0
      : Math.max(
          0,
          original.findIndex((t) => key(t) === key(current)),
        );
  return { queue: original.slice(), index };
}

export function insertAt<T>(queue: T[], at: number, items: T[]): T[] {
  return [...queue.slice(0, at), ...items, ...queue.slice(at)];
}

export function removeAt<T>(queue: T[], index: number, at: number): { queue: T[]; index: number } {
  const q = queue.filter((_, i) => i !== at);
  let idx = index;
  if (at < index) idx--;
  else if (at === index) idx = Math.min(index, q.length - 1);
  return { queue: q, index: Math.max(0, idx) };
}

export function move<T>(
  queue: T[],
  index: number,
  from: number,
  to: number,
): { queue: T[]; index: number } {
  if (from === to) return { queue, index };
  const q = queue.slice();
  const [item] = q.splice(from, 1);
  q.splice(to, 0, item!);
  let idx = index;
  if (from === index) idx = to;
  else if (from < index && to >= index) idx--;
  else if (from > index && to <= index) idx++;
  return { queue: q, index: idx };
}

/** Tracks listened time for one track; a play counts after 50% or 30 s, whichever comes first. */
export class PlayTracker {
  listened = 0;
  counted = false;
  private last = -1;

  constructor(
    public trackId: number,
    public duration: number,
  ) {}

  static threshold(duration: number) {
    return duration > 0 ? Math.min(30, duration * 0.5) : 30;
  }

  /** Feeds a position sample; returns true exactly once when the play should be counted. */
  sample(position: number, playing: boolean, duration?: number): boolean {
    if (duration && duration > 0) this.duration = duration;
    const delta = position - this.last;
    // Ignore seeks and stalls; only small forward progress counts as listening.
    if (playing && this.last >= 0 && delta > 0 && delta < 2) this.listened += delta;
    this.last = position;
    if (!this.counted && this.listened >= PlayTracker.threshold(this.duration)) {
      this.counted = true;
      return true;
    }
    return false;
  }

  get completed() {
    return this.duration > 0 && this.listened >= this.duration * 0.9;
  }
}
