import type { TrackRow } from '../db/repos/library';

const mockNative: { playing: boolean; trackCount: number; [k: string]: unknown } & Record<string, any> = {
  playing: false,
  trackCount: 0,
  loop: 'none',
  playbackRate: 1,
  add: jest.fn(() => mockNative.trackCount++),
  clear: jest.fn(() => (mockNative.trackCount = 0)),
  skipTo: jest.fn(),
  seekTo: jest.fn(async () => undefined),
  play: jest.fn(() => (mockNative.playing = true)),
  pause: jest.fn(() => (mockNative.playing = false)),
  addListener: jest.fn(),
  setActiveForLockScreen: jest.fn(),
  updateLockScreenMetadata: jest.fn(),
  clearLockScreenControls: jest.fn(),
};

const mockAskNotifications = jest.fn(async () => undefined);
jest.mock('expo-audio', () => ({
  createAudioPlaylist: () => mockNative,
  createAudioPlayer: jest.fn(),
  setAudioModeAsync: async () => undefined,
  requestNotificationPermissionsAsync: () => mockAskNotifications(),
}));
jest.mock('../store/toast', () => ({ toast: jest.fn() }));
jest.mock('expo-asset', () => ({
  Asset: { fromModule: () => ({ downloadAsync: async () => undefined, localUri: null }) },
}));
jest.mock('../db/client', () => ({
  openDb: async () => ({ get: async () => null, run: async () => ({ changes: 0 }), all: async () => [] }),
}));

// eslint-disable-next-line import/first
import {
  addToQueue,
  clearQueue,
  clearUpcoming,
  onSourceError,
  pause,
  playCurrentFrom,
  playTracks,
} from '../player/engine';
// eslint-disable-next-line import/first
import { usePlayer } from '../player/store';
// eslint-disable-next-line import/first
import { toast } from '../store/toast';

const remix = { id: 7, title: 'Evolution', duration: 540, filePath: 'music/remix-x.m4a' } as TrackRow;

describe('first play', () => {
  it("doesn't ask for notifications (media controls don't need them)", async () => {
    await playTracks([remix], 0);
    expect(mockAskNotifications).not.toHaveBeenCalled();
  });
});

describe('playCurrentFrom (remix page Play)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('resumes a paused current song from the given point', async () => {
    await playTracks([remix], 0);
    await pause();
    expect(mockNative.playing).toBe(false);

    await playCurrentFrom(0);
    expect(mockNative.seekTo).toHaveBeenCalledWith(0);
    expect(mockNative.playing).toBe(true);
  });

  it('builds the mockNative list first when only the queue was restored', async () => {
    await playTracks([remix], 0);
    await pause();
    mockNative.trackCount = 0; // relaunch: the queue is in JS, the mockNative list is empty
    await playCurrentFrom(47);
    expect(mockNative.add).toHaveBeenCalled();
    expect(mockNative.playing).toBe(true);
    expect(usePlayer.getState().position).toBe(47);
  });
});

describe('lock screen session (Android Media3 crash)', () => {
  const songs = [1, 2, 3].map((id) => ({ ...remix, id, title: `Song ${id}` }) as TrackRow);

  it('switches controls on once and then only updates the metadata when the queue is replaced', async () => {
    await playTracks([remix], 0);
    jest.clearAllMocks();
    // A restored one-item queue replaced by the third song of a list.
    await playTracks(songs, 2);
    expect(mockNative.setActiveForLockScreen).not.toHaveBeenCalled();
    expect(mockNative.updateLockScreenMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Song 3' }),
    );
  });

  it('switches them on again after the queue was cleared, or for long-form options', async () => {
    await playTracks([remix], 0);
    clearQueue();
    jest.clearAllMocks();
    await playTracks(songs, 0);
    expect(mockNative.setActiveForLockScreen).toHaveBeenCalledTimes(1);
    jest.clearAllMocks();
    await playTracks([{ ...remix, id: 9, longForm: 1 } as TrackRow], 0);
    expect(mockNative.setActiveForLockScreen).toHaveBeenCalledWith(
      true,
      expect.anything(),
      expect.objectContaining({ showSeekForward: true }),
    );
  });
});

describe('songs that can\'t be played', () => {
  const songs = [1, 2, 3].map((id) => ({ ...remix, id, title: `Song ${id}` }) as TrackRow);

  it('tells the user and goes on with the next song', async () => {
    await playTracks(songs, 0);
    jest.clearAllMocks();
    onSourceError(0);
    await new Promise((r) => setImmediate(r));
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('Song 1'), 'alert-circle');
    expect(usePlayer.getState().index).toBe(1);
    expect(mockNative.play).toHaveBeenCalled();
    // A repeat of the same failure isn't reported twice.
    onSourceError(0);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('stops at the end of the queue', async () => {
    await playTracks(songs, 2);
    jest.clearAllMocks();
    onSourceError(2);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(usePlayer.getState().index).toBe(2);
    expect(usePlayer.getState().playing).toBe(false);
  });
});

describe('clearing up next', () => {
  const songs = [1, 2, 3, 4].map((id) => ({ ...remix, id, title: `Song ${id}` }) as TrackRow);

  it('keeps the playing song (and what played before), and Undo puts the rest back', async () => {
    await playTracks(songs, 1);
    const removed = clearUpcoming();
    expect(removed.map((t) => t.id)).toEqual([3, 4]);
    expect(usePlayer.getState().queue.map((t) => t.id)).toEqual([1, 2]);
    expect(usePlayer.getState().index).toBe(1);
    addToQueue(removed);
    expect(usePlayer.getState().queue.map((t) => t.id)).toEqual([1, 2, 3, 4]);
    expect(clearUpcoming().length).toBe(2);
    expect(clearUpcoming()).toEqual([]);
  });
});
