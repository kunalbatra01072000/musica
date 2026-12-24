import { act, renderHook } from '@testing-library/react-native';
import { IsFocusedContext } from 'expo-router/build/react-navigation/core/useIsFocused';

import { useQuery, WITH_PLAYS } from '../hooks/useQuery';
import {
  bumpLibrary,
  bumpLibrarySoon,
  bumpLyricsSoon,
  bumpPlays,
  SOON_MS,
  useLibraryVersion,
} from '../store/library';

jest.mock('../db/client', () => ({ openDb: async () => ({}) }));

const flush = () => act(async () => {});

describe('library versions', () => {
  afterEach(() => jest.useRealTimers());

  it('bumpLibrarySoon coalesces a burst into one bump after SOON_MS', () => {
    jest.useFakeTimers();
    const start = useLibraryVersion.getState().library;
    for (let i = 0; i < 20; i++) bumpLibrarySoon();
    expect(useLibraryVersion.getState().library).toBe(start);
    jest.advanceTimersByTime(SOON_MS);
    expect(useLibraryVersion.getState().library).toBe(start + 1);
    // A later burst bumps again.
    bumpLibrarySoon();
    jest.advanceTimersByTime(SOON_MS);
    expect(useLibraryVersion.getState().library).toBe(start + 2);
  });

  it('bumpLibrary covers a pending soon bump and refreshes every domain', () => {
    jest.useFakeTimers();
    const s0 = useLibraryVersion.getState();
    bumpLyricsSoon();
    bumpLibrarySoon();
    bumpLibrary();
    jest.advanceTimersByTime(SOON_MS * 2);
    const s1 = useLibraryVersion.getState();
    expect([s1.library, s1.plays, s1.lyrics]).toEqual([s0.library + 1, s0.plays + 1, s0.lyrics + 1]);
  });
});

describe('useQuery refresh scoping', () => {
  async function setup(opts?: Parameters<typeof useQuery>[2]) {
    const fn = jest.fn(async () => 1);
    await renderHook(() => useQuery(fn, [], opts), {
      wrapper: ({ children }) => <IsFocusedContext value>{children}</IsFocusedContext>,
    });
    return { fn };
  }

  it('re-runs on library edits but not on plays unless asked to', async () => {
    const lib = await setup();
    const plays = await setup({ on: WITH_PLAYS });
    await flush();
    expect(lib.fn).toHaveBeenCalledTimes(1);
    expect(plays.fn).toHaveBeenCalledTimes(1);

    await act(() => bumpPlays());
    await flush();
    expect(lib.fn).toHaveBeenCalledTimes(1);
    expect(plays.fn).toHaveBeenCalledTimes(2);

    await act(() => bumpLibrary());
    await flush();
    expect(lib.fn).toHaveBeenCalledTimes(2);
    expect(plays.fn).toHaveBeenCalledTimes(3);
  });

  it('holds changes while the screen is hidden and re-runs once on focus', async () => {
    const fn = jest.fn(async () => 1);
    let focused = true;
    const { rerender } = await renderHook((_: { n: number }) => useQuery(fn), {
      initialProps: { n: 0 },
      wrapper: ({ children }) => <IsFocusedContext value={focused}>{children}</IsFocusedContext>,
    });
    await flush();
    expect(fn).toHaveBeenCalledTimes(1);

    focused = false;
    await rerender({ n: 1 });
    await act(() => {
      bumpLibrary();
      bumpLibrary();
    });
    await flush();
    expect(fn).toHaveBeenCalledTimes(1);

    focused = true;
    await rerender({ n: 2 });
    await flush();
    expect(fn).toHaveBeenCalledTimes(2);

    // Hidden and shown again with nothing new: no refetch.
    focused = false;
    await rerender({ n: 3 });
    focused = true;
    await rerender({ n: 4 });
    await flush();
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
