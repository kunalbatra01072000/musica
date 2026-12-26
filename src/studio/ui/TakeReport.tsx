import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, View } from 'react-native';

import { useTheme } from '../../theme/ThemeProvider';
import { radius, space } from '../../theme/tokens';
import { Button, Txt } from '../../ui/primitives';
import type { KaraokeLine } from '../melody';
import {
  lineBand,
  lineSnippet,
  noteName,
  type TakeReport as Report,
  timingText,
} from '../report';

const BAND = { good: '#34C759', ok: '#FFB800', weak: '#FF3B30' } as const;

/**
 * How a take went, line by line: a strip of the lines (green, amber, red), the best line and the
 * ones that need work, on-pitch share, range and timing, the personal best, and "Practice these".
 */
export function TakeReportView({
  report,
  lines,
  score,
  previousBest,
  onPractice,
  practiceTitle,
}: {
  report: Report;
  /** The song's karaoke lines, to quote the lines by their words. */
  lines: KaraokeLine[];
  score: number | null;
  /** Best score for this song before this take (null: first scored take). */
  previousBest: number | null | undefined;
  onPractice?: (lines: number[]) => void;
  /** Label of the practice button (default "Practice these"). */
  practiceTitle?: string;
}) {
  const { colors } = useTheme();
  const scored = report.lines.filter((s) => s !== null && s >= 0).length;
  const stats = [
    report.onPitch !== null ? { icon: 'pulse' as const, text: `${report.onPitch}% on pitch` } : null,
    report.range
      ? {
          icon: 'swap-vertical' as const,
          text: `${noteName(report.range[0])} – ${noteName(report.range[1])}`,
        }
      : null,
    report.timingMs !== null
      ? { icon: 'time-outline' as const, text: timingText(report.timingMs)! }
      : null,
  ].filter((s): s is { icon: 'pulse' | 'swap-vertical' | 'time-outline'; text: string } => !!s);
  const newBest = score !== null && previousBest !== undefined && (previousBest === null || score > previousBest);
  const quote = (i: number) => lineSnippet(lines[i]) || `Line ${i + 1}`;

  return (
    <View style={styles.wrap}>
      {score !== null && previousBest !== undefined && (
        <Txt
          variant="subhead"
          tone={newBest ? 'accent' : 'secondary'}
          style={{ textAlign: 'center', fontWeight: newBest ? '700' : '400' }}
        >
          {newBest
            ? previousBest === null
              ? 'Your first score for this song'
              : `New personal best! (was ${previousBest})`
            : `Your best for this song: ${previousBest}`}
        </Txt>
      )}
      {scored > 1 && (
        <View
          style={styles.strip}
          accessibilityLabel={`Lines: ${report.lines
            .map((s, i) => (s === null || s < 0 ? null : `line ${i + 1}, ${s}`))
            .filter(Boolean)
            .join('; ')}`}
        >
          {report.lines.map((s, i) => {
            const band = lineBand(s);
            return (
              <View
                key={i}
                style={[
                  styles.cell,
                  { backgroundColor: band === 'none' ? colors.fill : BAND[band] },
                ]}
              />
            );
          })}
        </View>
      )}
      {stats.length > 0 && (
        <View style={styles.stats}>
          {stats.map((s) => (
            <View key={s.text} style={[styles.stat, { backgroundColor: colors.fill }]}>
              <Ionicons name={s.icon} size={13} color={colors.textSecondary} />
              <Txt variant="caption" tone="secondary" style={{ letterSpacing: 0 }}>
                {s.text}
              </Txt>
            </View>
          ))}
        </View>
      )}
      {report.best !== null && (
        <Txt variant="subhead" style={{ alignSelf: 'stretch' }} numberOfLines={2}>
          <Txt variant="subhead" style={{ fontWeight: '700', color: BAND.good }}>
            Best line{' '}
          </Txt>
          “{quote(report.best)}” · {report.lines[report.best]}
        </Txt>
      )}
      {report.weakest.length > 0 && (
        <View style={{ alignSelf: 'stretch', gap: 2 }}>
          <Txt variant="subhead" style={{ fontWeight: '700', color: BAND.weak }}>
            Needs work
          </Txt>
          {report.weakest.map((i) => (
            <Txt key={i} variant="subhead" tone="secondary" numberOfLines={1}>
              “{quote(i)}” · {report.lines[i]}
            </Txt>
          ))}
        </View>
      )}
      {onPractice && report.weakest.length > 0 && (
        <Button
          title={
            practiceTitle ?? (report.weakest.length === 1 ? 'Practice this line' : 'Practice these')
          }
          icon="repeat"
          kind="secondary"
          onPress={() => onPractice(report.weakest)}
          style={{ alignSelf: 'stretch' }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch', gap: space.sm, alignItems: 'center' },
  strip: {
    flexDirection: 'row',
    alignSelf: 'stretch',
    height: 14,
    gap: 2,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  cell: { flex: 1 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.xs },
  stat: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.full,
  },
});
