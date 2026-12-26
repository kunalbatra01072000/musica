import { type ComponentRef, memo, useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { space, type as typeScale } from '../../theme/tokens';
import { Button, Txt } from '../../ui/primitives';
import { useLive } from '../live';
import { type KaraokeLine, lineAt } from '../melody';
import type { Part, Singing } from '../parts';
import type { Section } from '../section';
import { PART_COLOR } from './PartsSheet';

/** How long auto-follow waits after you scroll the lyrics yourself. */
const BROWSE_MS = 3500;

/**
 * All the lyrics, scrolling with the song: the current line is large with its words lighting up
 * as they're sung. Scroll to browse (following resumes shortly after), tap a line to jump there,
 * long-press for more (e.g. start or end the recording there). Lines outside the part that Record
 * covers are faded.
 */
export function KaraokeLyrics({
  lines,
  accent,
  section,
  onLine,
  onLineLongPress,
  onGetLyrics,
  onWriteLyrics,
  parts,
  singing,
}: {
  lines: KaraokeLine[];
  accent: string;
  section?: Section | null;
  onLine?: (index: number) => void;
  onLineLongPress?: (index: number) => void;
  /** No lyrics yet: offer to get them (online or the speech model), like the player does. */
  onGetLyrics?: () => void;
  /** No lyrics yet: write them and sync them line by line. */
  onWriteLyrics?: () => void;
  /** Duets: each line's part, and the part you sing (the other part's lines sit on the right). */
  parts?: Part[];
  singing?: Singing;
}) {
  // Re-renders only when the line or the number of sung words changes.
  const key = useLive((s) => {
    const li = lineAt(lines, s.position);
    if (li < 0) return '-1:0';
    const sung = lines[li]!.words.filter((w) => w.start <= s.position).length;
    return `${li}:${sung}`;
  });
  const [li, sung] = key.split(':').map(Number) as [number, number];

  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const tops = useRef<number[]>([]);
  const heights = useRef<number[]>([]);
  const [viewport, setViewport] = useState(0);
  const browsedAt = useRef(0);
  const resume = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Handlers read the latest props, so rows can stay memoised.
  const handlers = useRef({ onLine, onLineLongPress });
  useEffect(() => {
    handlers.current = { onLine, onLineLongPress };
  });
  const press = useCallback((i: number) => handlers.current.onLine?.(i), []);
  const longPress = useCallback((i: number) => handlers.current.onLineLongPress?.(i), []);

  /** Puts a line a little above the middle. */
  const follow = useCallback(
    (index: number, animated = true) => {
      const y = tops.current[index];
      if (y === undefined || !viewport) return;
      const h = heights.current[index] ?? 0;
      scroller.current?.scrollTo({ y: Math.max(0, y + h / 2 - viewport * 0.4), animated });
    },
    [viewport],
  );

  const current = Math.max(li, 0);
  useEffect(() => {
    if (Date.now() - browsedAt.current < BROWSE_MS) return;
    follow(current);
  }, [current, follow]);

  // Rows report where they are; the current one is placed as soon as it's measured.
  const latest = useRef({ current, follow });
  useEffect(() => {
    latest.current = { current, follow };
  });
  const measure = useCallback((i: number, y: number, h: number) => {
    tops.current[i] = y;
    heights.current[i] = h;
    if (i === latest.current.current && Date.now() - browsedAt.current >= BROWSE_MS)
      latest.current.follow(i, false);
  }, []);

  useEffect(
    () => () => {
      if (resume.current) clearTimeout(resume.current);
    },
    [],
  );

  const browse = () => {
    browsedAt.current = Date.now();
    if (resume.current) clearTimeout(resume.current);
  };
  const settle = () => {
    if (resume.current) clearTimeout(resume.current);
    resume.current = setTimeout(() => {
      browsedAt.current = 0;
      follow(Math.max(lineAt(lines, useLive.getState().position), 0));
    }, BROWSE_MS);
  };

  if (!lines.length)
    return (
      <View style={styles.empty}>
        <Txt variant="headline" tone="white" style={{ opacity: 0.7, textAlign: 'center' }}>
          No lyrics for this song
        </Txt>
        <Txt variant="subhead" tone="white" style={{ opacity: 0.75, textAlign: 'center' }}>
          You can still sing freely, without a score. Get lyrics to sing along word by word.
        </Txt>
        {(onGetLyrics || onWriteLyrics) && (
          <View style={styles.emptyButtons}>
            {onGetLyrics && (
              <Button
                title="Get lyrics"
                icon="sparkles-outline"
                kind="secondary"
                onDark
                onPress={onGetLyrics}
              />
            )}
            {onWriteLyrics && (
              <Button
                title="Write & sync"
                icon="create-outline"
                kind="secondary"
                onDark
                onPress={onWriteLyrics}
              />
            )}
          </View>
        )}
      </View>
    );

  return (
    <ScrollView
      ref={scroller}
      style={{ flex: 1 }}
      onLayout={(e) => setViewport(e.nativeEvent.layout.height)}
      onScrollBeginDrag={browse}
      onScrollEndDrag={settle}
      onMomentumScrollEnd={settle}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={[styles.list, { paddingVertical: viewport * 0.4 }]}
    >
      {lines.map((line, i) => (
        <LyricRow
          key={i}
          index={i}
          line={line}
          state={
            i === li ? 'current' : i < current ? 'past' : i === 0 && li < 0 ? 'next' : 'future'
          }
          sung={i === li ? sung : 0}
          accent={accent}
          part={singing ? (parts?.[i] ?? 'both') : 'both'}
          mine={!singing || !parts || (parts[i] ?? 'both') === 'both' || parts[i] === singing}
          outside={!!section && (line.end < section.start || line.start > section.end)}
          canPress={!!onLine}
          onPress={press}
          onLongPress={longPress}
          onLayout={measure}
        />
      ))}
    </ScrollView>
  );
}

const LyricRow = memo(function LyricRow({
  index,
  line,
  state,
  sung,
  accent,
  part,
  mine,
  outside,
  canPress,
  onPress,
  onLongPress,
  onLayout,
}: {
  index: number;
  line: KaraokeLine;
  state: 'past' | 'current' | 'next' | 'future';
  sung: number;
  accent: string;
  part: Part;
  mine: boolean;
  outside: boolean;
  canPress: boolean;
  onPress: (i: number) => void;
  onLongPress: (i: number) => void;
  onLayout: (i: number, y: number, h: number) => void;
}) {
  const text = line.words.map((w) => w.text).join(' ');
  const faded = outside ? 0.5 : 1;
  // Duet: your lines on the left, the other part's on the right in its colour.
  const align = part === 'both' ? 'center' : mine ? 'left' : 'right';
  const tint = !mine && part !== 'both' ? PART_COLOR[part] : null;
  return (
    <Pressable
      onPress={canPress ? () => onPress(index) : undefined}
      onLongPress={() => onLongPress(index)}
      onLayout={(e) => onLayout(index, e.nativeEvent.layout.y, e.nativeEvent.layout.height)}
      style={styles.row}
      accessibilityRole={canPress ? 'button' : 'text'}
      accessibilityLabel={text}
      accessibilityHint={canPress ? 'Sing from this line' : undefined}
    >
      {state === 'current' ? (
        <Text
          style={[styles.current, { opacity: faded, textAlign: align }]}
          accessibilityLiveRegion="polite"
        >
          {line.words.map((w, i) => (
            <Text
              key={i}
              style={{ color: i < sung ? (tint ?? accent) : 'rgba(255,255,255,0.55)' }}
            >
              {w.text}
              {i < line.words.length - 1 ? ' ' : ''}
            </Text>
          ))}
        </Text>
      ) : (
        <Text
          style={[
            state === 'next' ? styles.current : typeScale.headline,
            styles.other,
            { opacity: (state === 'past' ? 0.3 : state === 'next' ? 0.55 : 0.6) * faded },
            { textAlign: align },
            tint ? { color: tint } : null,
          ]}
        >
          {text}
        </Text>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  list: { paddingHorizontal: 24 },
  row: { paddingVertical: 9 },
  emptyButtons: { alignSelf: 'stretch', gap: space.sm, marginTop: space.md },
  empty: { flex: 1, gap: 8, paddingHorizontal: 32, alignItems: 'center', justifyContent: 'center' },
  current: {
    fontSize: 30,
    lineHeight: 38,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  other: { color: '#fff', textAlign: 'center' },
});
