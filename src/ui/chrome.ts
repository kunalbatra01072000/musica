import { useCallback, useEffect, useRef } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { create } from 'zustand';

/** Floating chrome over the tab screens (the voice mic) that steps aside while you scroll. */
export const useChrome = create<{ micHidden: boolean }>(() => ({ micHidden: false }));

export const showMic = () => {
  if (useChrome.getState().micHidden) useChrome.setState({ micHidden: false });
};

const SLACK = 12;

/**
 * Whether the mic should hide after a scroll from `prevY` to `y`; null keeps it as it is.
 * Hidden while scrolling down; shown again near the top, at the end (the list's bottom padding
 * leaves room for it there) or when scrolling back up.
 */
export function micHiddenAfterScroll(
  prevY: number,
  y: number,
  contentHeight: number,
  viewHeight: number,
): boolean | null {
  if (y <= 40) return false;
  if (y + viewHeight >= contentHeight - 8) return false;
  if (y - prevY > SLACK) return true;
  if (prevY - y > SLACK) return false;
  return null;
}

/** onScroll for tab screens' lists; pass `scrollEventThrottle={32}` too. */
export function useHideMicOnScroll() {
  const last = useRef(0);
  // A list that appears (a new tab, a new Library section) starts at its top.
  useEffect(() => {
    showMic();
    return showMic;
  }, []);
  return useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const y = contentOffset.y;
    const next = micHiddenAfterScroll(
      last.current,
      y,
      contentSize.height,
      layoutMeasurement.height,
    );
    if (next === null) return;
    last.current = y;
    if (next !== useChrome.getState().micHidden) useChrome.setState({ micHidden: next });
  }, []);
}
