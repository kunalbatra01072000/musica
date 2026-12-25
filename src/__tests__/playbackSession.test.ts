const mockCalls: string[] = [];
const mockMedia: { enableLongFormAudio?: () => boolean } | null = {};

jest.mock('expo-audio', () => ({
  setAudioModeAsync: jest.fn(async (mode: { allowsRecording?: boolean }) => {
    mockCalls.push(`mode:${mode.allowsRecording ? 'record' : 'playback'}`);
  }),
}));
jest.mock('../native/media', () => ({
  get MusicaMedia() {
    return mockMedia;
  },
}));

// eslint-disable-next-line import/first
import { applyPlaybackSession } from '../player/session';

beforeEach(() => {
  mockCalls.length = 0;
});

test('switches to long-form audio after expo-audio sets the playback category', async () => {
  mockMedia!.enableLongFormAudio = () => {
    mockCalls.push('longForm');
    return true;
  };
  await applyPlaybackSession();
  // expo-audio's setCategory resets the route-sharing policy, so the order matters.
  expect(mockCalls).toEqual(['mode:playback', 'longForm']);
});

test('builds without the native call, or where it throws, still get the playback mode', async () => {
  delete mockMedia!.enableLongFormAudio;
  await applyPlaybackSession();
  mockMedia!.enableLongFormAudio = () => {
    throw new Error('no session');
  };
  await expect(applyPlaybackSession()).resolves.toBeUndefined();
  expect(mockCalls).toEqual(['mode:playback', 'mode:playback']);
});
