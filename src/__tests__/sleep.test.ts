import {
  fadeGain,
  sleepLabel,
  songsSecondsLeft,
  startSleep,
  cancelSleep,
  useSleep,
} from '../player/sleep';
import { usePlayer } from '../player/store';

const mockPause = jest.fn(() => Promise.resolve());
const mockGain = jest.fn();
jest.mock('../player/engine', () => ({
  pause: () => mockPause(),
  setSleepGain: (g: number) => mockGain(g),
}));

const track = (id: number, duration: number) => ({ id, duration }) as never;

describe('sleep timer', () => {
  afterEach(() => {
    cancelSleep();
    jest.useRealTimers();
    mockPause.mockClear();
    mockGain.mockClear();
  });

  it('fades over the last seconds', () => {
    expect(fadeGain(30)).toBe(1);
    expect(fadeGain(10)).toBe(1);
    expect(fadeGain(5)).toBe(0.5);
    expect(fadeGain(0)).toBe(0);
  });

  it('counts the rest of this song and the next ones', () => {
    expect(songsSecondsLeft(100, 240, [180, 200], 1)).toBe(140);
    expect(songsSecondsLeft(100, 240, [180, 200], 3)).toBe(520);
  });

  it('labels the countdown', () => {
    const now = 1_000_000;
    expect(
      sleepLabel(
        { mode: { kind: 'minutes', minutes: 15 }, endsAt: now + 754_000, songsLeft: 0 },
        now,
      ),
    ).toBe('Stops in 12:34');
    expect(sleepLabel({ mode: { kind: 'songs', songs: 1 }, endsAt: null, songsLeft: 1 })).toBe(
      'Stops after this song',
    );
    expect(sleepLabel({ mode: null, endsAt: null, songsLeft: 0 })).toBeNull();
  });

  it('fades out and pauses when the minutes are up, then restores the volume', () => {
    jest.useFakeTimers();
    usePlayer.setState({ queue: [track(1, 3600)], index: 0, position: 0, duration: 3600 });
    startSleep({ kind: 'minutes', minutes: 1 });
    jest.advanceTimersByTime(55_000);
    expect(mockGain).toHaveBeenLastCalledWith(expect.closeTo(0.5, 1));
    expect(mockPause).not.toHaveBeenCalled();
    jest.advanceTimersByTime(6_000);
    expect(mockPause).toHaveBeenCalledTimes(1);
    expect(useSleep.getState().mode).toBeNull();
    jest.advanceTimersByTime(500);
    expect(mockGain).toHaveBeenLastCalledWith(1);
  });

  it('after N songs: stops when the Nth song moves on', () => {
    jest.useFakeTimers();
    const queue = [track(1, 200), track(2, 200), track(3, 200), track(4, 200)];
    usePlayer.setState({ queue, index: 0, position: 10, duration: 200 });
    startSleep({ kind: 'songs', songs: 2 });
    usePlayer.setState({ index: 1, position: 0 });
    expect(useSleep.getState().songsLeft).toBe(1);
    expect(mockPause).not.toHaveBeenCalled();
    usePlayer.setState({ index: 2, position: 0 });
    expect(mockPause).toHaveBeenCalledTimes(1);
  });

  it('cancelling puts the volume back', () => {
    startSleep({ kind: 'minutes', minutes: 5 });
    cancelSleep();
    expect(useSleep.getState().mode).toBeNull();
    expect(mockGain).toHaveBeenLastCalledWith(1);
  });
});
