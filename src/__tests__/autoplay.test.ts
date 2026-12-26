import type { TrackRow } from '../db/repos/library';
import { shouldAutoplay } from '../radio/start';
import { type PlayerState, usePlayer } from '../player/store';

jest.mock('../db/client', () => ({ openDb: async () => ({ all: async () => [] }) }));
jest.mock('../player/engine', () => ({ playTracks: jest.fn(), addToQueue: jest.fn() }));

const song = (id: number, extra: Partial<TrackRow> = {}) =>
  ({ id, duration: 200, ...extra }) as TrackRow;
const state = (over: Partial<PlayerState>): PlayerState => ({
  ...usePlayer.getState(),
  queue: [song(1), song(2), song(3)],
  index: 2,
  playing: true,
  repeat: 'off',
  autoplay: true,
  ...over,
});

describe('autoplay', () => {
  it('adds songs while the last song plays', () => {
    expect(shouldAutoplay(state({}), false)).toBe(true);
  });

  it('waits until the last song', () => {
    expect(shouldAutoplay(state({ index: 1 }), false)).toBe(false);
  });

  it('stays out of the way of repeat, radio, pauses and the switch', () => {
    expect(shouldAutoplay(state({ repeat: 'all' }), false)).toBe(false);
    expect(shouldAutoplay(state({ repeat: 'one' }), false)).toBe(false);
    expect(shouldAutoplay(state({}), true)).toBe(false);
    expect(shouldAutoplay(state({ playing: false }), false)).toBe(false);
    expect(shouldAutoplay(state({ autoplay: false }), false)).toBe(false);
  });

  it('never follows an audiobook or a recording', () => {
    expect(
      shouldAutoplay(state({ queue: [song(1), song(2, { longForm: 1 })], index: 1 }), false),
    ).toBe(false);
    expect(shouldAutoplay(state({ queue: [song(-4)], index: 0 }), false)).toBe(false);
  });
});
