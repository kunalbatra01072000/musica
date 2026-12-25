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

jest.mock('expo-audio', () => ({
  createAudioPlaylist: () => mockNative,
  createAudioPlayer: jest.fn(),
  setAudioModeAsync: async () => undefined,
  requestNotificationPermissionsAsync: async () => undefined,
}));
jest.mock('expo-asset', () => ({
  Asset: { fromModule: () => ({ downloadAsync: async () => undefined, localUri: null }) },
}));
jest.mock('../db/client', () => ({
  openDb: async () => ({ get: async () => null, run: async () => ({ changes: 0 }), all: async () => [] }),
}));

// eslint-disable-next-line import/first
import { pause, playCurrentFrom, playTracks } from '../player/engine';
// eslint-disable-next-line import/first
import { usePlayer } from '../player/store';

const remix = { id: 7, title: 'Evolution', duration: 540, filePath: 'music/remix-x.m4a' } as TrackRow;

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
