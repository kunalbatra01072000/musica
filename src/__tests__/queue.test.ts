import { insertAt, move, PlayTracker, removeAt, shuffleUpcoming, unshuffle } from '../player/queue';

const seq = (n: number) => Array.from({ length: n }, (_, i) => i);
const rng = () => {
  let s = 42;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
};

describe('queue ops', () => {
  it('shuffles only upcoming items and can restore order', () => {
    const q = seq(10);
    const s = shuffleUpcoming(q, 3, rng());
    expect(s.slice(0, 4)).toEqual([0, 1, 2, 3]);
    expect([...s].sort((a, b) => a - b)).toEqual(q);
    expect(s.slice(4)).not.toEqual(q.slice(4));
    expect(unshuffle(q, s[6], (x) => x)).toEqual({ queue: q, index: s[6] });
  });

  it('inserts, removes and moves while tracking the current index', () => {
    expect(insertAt([1, 2, 3], 1, [9, 8])).toEqual([1, 9, 8, 2, 3]);
    expect(removeAt([1, 2, 3, 4], 2, 0)).toEqual({ queue: [2, 3, 4], index: 1 });
    expect(removeAt([1, 2, 3, 4], 2, 3)).toEqual({ queue: [1, 2, 3], index: 2 });
    expect(removeAt([1, 2, 3], 2, 2)).toEqual({ queue: [1, 2], index: 1 });
    expect(move([0, 1, 2, 3, 4], 2, 2, 4)).toEqual({ queue: [0, 1, 3, 4, 2], index: 4 });
    expect(move([0, 1, 2, 3, 4], 2, 0, 3)).toEqual({ queue: [1, 2, 3, 0, 4], index: 1 });
    expect(move([0, 1, 2, 3, 4], 2, 4, 0)).toEqual({ queue: [4, 0, 1, 2, 3], index: 3 });
    expect(move([0, 1, 2, 3, 4], 2, 4, 3)).toEqual({ queue: [0, 1, 2, 4, 3], index: 2 });
  });
});

describe('PlayTracker', () => {
  it('counts after 30s on long tracks, ignoring seeks and pauses', () => {
    const t = new PlayTracker(1, 300);
    let counted = 0;
    let pos = 0;
    t.sample(0, true);
    for (let i = 0; i < 20; i++) counted += +t.sample((pos += 1), true);
    counted += +t.sample((pos = 200), true); // seek
    for (let i = 0; i < 5; i++) counted += +t.sample((pos += 1), false); // paused samples
    expect(counted).toBe(0);
    for (let i = 0; i < 11; i++) counted += +t.sample((pos += 1), true);
    expect(counted).toBe(1);
    expect(t.completed).toBe(false);
  });

  it('counts after half of a short track and reports completion', () => {
    const t = new PlayTracker(1, 20);
    let pos = 0;
    t.sample(0, true);
    const hits: number[] = [];
    for (let i = 0; i < 40; i++) if (t.sample((pos += 0.5), true)) hits.push(pos);
    expect(hits).toEqual([10]);
    expect(t.completed).toBe(true);
  });
});
