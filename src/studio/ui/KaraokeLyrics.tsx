import { StyleSheet, Text, View } from 'react-native';

import { type as typeScale } from '../../theme/tokens';
import { Txt } from '../../ui/primitives';
import { useLive } from '../live';
import { type KaraokeLine, lineAt } from '../melody';

/**
 * Lyrics with the current line large and its words lighting up as they're sung. Lines can be
 * tapped (jump there) and long-pressed (e.g. to start or end the recording there).
 */
export function KaraokeLyrics({
  lines,
  accent,
  onLine,
  onLineLongPress,
}: {
  lines: KaraokeLine[];
  accent: string;
  onLine?: (index: number) => void;
  onLineLongPress?: (index: number) => void;
}) {
  // Re-renders only when the line or the number of sung words changes.
  const key = useLive((s) => {
    const li = lineAt(lines, s.position);
    if (li < 0) return '-1:0';
    const sung = lines[li]!.words.filter((w) => w.start <= s.position).length;
    return `${li}:${sung}`;
  });
  const [li, sung] = key.split(':').map(Number) as [number, number];

  if (!lines.length)
    return (
      <View style={styles.empty}>
        <Txt variant="headline" tone="white" style={{ opacity: 0.7, textAlign: 'center' }}>
          No lyrics for this song
        </Txt>
        <Txt variant="subhead" tone="white" style={{ opacity: 0.5, textAlign: 'center' }}>
          Add or generate lyrics to sing along word by word.
        </Txt>
      </View>
    );

  const current = li >= 0 ? lines[li] : undefined;
  // Before the first line it's shown (dimmed) in the middle, so the list starts after it.
  const upcoming = lines.slice(Math.max(li, 0) + 1, Math.max(li, 0) + 3);
  const previous = li > 0 ? lines[li - 1] : undefined;
  const lineText = (l: KaraokeLine) => l.words.map((w) => w.text).join(' ');
  const touch = (index: number) => ({
    onPress: onLine ? () => onLine(index) : undefined,
    onLongPress: onLineLongPress ? () => onLineLongPress(index) : undefined,
    suppressHighlighting: true,
  });
  return (
    <View style={styles.wrap}>
      <Text style={[typeScale.callout, styles.dim]} numberOfLines={2} {...(previous ? touch(li - 1) : {})}>
        {previous ? lineText(previous) : ' '}
      </Text>
      {current ? (
        <Text style={styles.current} accessibilityLiveRegion="polite" {...touch(li)}>
          {current.words.map((w, i) => (
            <Text key={i} style={{ color: i < sung ? accent : 'rgba(255,255,255,0.55)' }}>
              {w.text}
              {i < current.words.length - 1 ? ' ' : ''}
            </Text>
          ))}
        </Text>
      ) : (
        <Text style={[styles.current, { color: 'rgba(255,255,255,0.55)' }]} {...touch(0)}>
          {lines[0] ? lineText(lines[0]) : ''}
        </Text>
      )}
      {upcoming.map((l, i) => (
        <Text
          key={Math.max(li, 0) + 1 + i}
          style={[typeScale.headline, styles.next, { opacity: i === 0 ? 0.6 : 0.35 }]}
          numberOfLines={2}
          {...touch(Math.max(li, 0) + 1 + i)}
        >
          {lineText(l)}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 14, paddingHorizontal: 24, alignItems: 'center' },
  empty: { gap: 8, paddingHorizontal: 32, alignItems: 'center' },
  dim: { color: 'rgba(255,255,255,0.35)', textAlign: 'center' },
  current: {
    fontSize: 30,
    lineHeight: 38,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  next: { color: '#fff', textAlign: 'center' },
});
