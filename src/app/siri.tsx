import { Ionicons } from '@expo/vector-icons';
import { Linking, ScrollView, StyleSheet, View } from 'react-native';

import { useQuery } from '@/hooks/useQuery';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, space } from '@/theme/tokens';
import { Button, Card, Divider, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';

const STEPS = [
  'Open musica and keep it on screen.',
  'Say “Hey Siri, shuffle musica”.',
  'When Siri asks to turn on musica with Siri, tap Turn On.',
];

export default function Siri() {
  const { colors } = useTheme();
  const pad = useBottomPad();
  const { data: names } = useQuery((db) =>
    db.get<{ artist: string | null; playlist: string | null }>(
      `SELECT
         (SELECT a.name FROM artists a JOIN track_artists ta ON ta.artist_id = a.id
            JOIN tracks t ON t.id = ta.track_id GROUP BY a.id
            ORDER BY SUM(t.play_count) DESC, a.name LIMIT 1) AS artist,
         (SELECT name FROM playlists ORDER BY updated_at DESC LIMIT 1) AS playlist`,
    ),
  );
  const examples = [
    'Shuffle musica',
    `Play ${names?.artist ?? 'Coldplay'} in musica`,
    ...(names?.playlist ? [`Start ${names.playlist} in musica`] : []),
    'Play something happy in musica',
    'Search musica',
  ];

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }}>
      <PageHeader title="Siri" subtitle="Play your music by voice" />
      <View style={styles.body}>
        <Txt variant="caption" tone="secondary" style={styles.label}>
          FIRST TIME
        </Txt>
        <Card style={styles.card}>
          {STEPS.map((s, i) => (
            <View key={s} style={styles.step}>
              <View style={[styles.num, { backgroundColor: colors.accentSoft }]}>
                <Txt variant="subhead" style={{ color: colors.accent, fontWeight: '700' }}>
                  {i + 1}
                </Txt>
              </View>
              <Txt variant="callout" style={{ flex: 1 }}>
                {s}
              </Txt>
            </View>
          ))}
          <Txt variant="subhead" tone="secondary" style={styles.hint}>
            If Siri still says musica hasn’t added support, turn on “Use with Siri” in musica’s Siri
            settings.
          </Txt>
          <Button
            title="Open Siri settings"
            icon="settings-outline"
            kind="secondary"
            onPress={() => void Linking.openSettings()}
          />
        </Card>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          TRY SAYING
        </Txt>
        <Card>
          {examples.map((e, i) => (
            <View key={e}>
              {i > 0 && <Divider inset={52} />}
              <View style={styles.phrase}>
                <Ionicons name="mic" size={18} color={colors.accent} />
                <Txt variant="body" style={{ flex: 1 }}>
                  “{e}”
                </Txt>
              </View>
            </View>
          ))}
        </Card>
        <Txt variant="subhead" tone="tertiary" style={styles.note}>
          Siri knows your playlists and most played artists and albums by name. For anything else,
          say “Search musica” and then the song. musica’s actions are also in the Shortcuts app.
        </Txt>
        <Button
          title="Open Shortcuts"
          icon="layers-outline"
          kind="ghost"
          onPress={() => void Linking.openURL('shortcuts://').catch(() => {})}
          style={{ marginTop: space.md }}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter },
  label: { marginTop: space.xl, marginBottom: space.sm, marginLeft: space.xs },
  card: { padding: space.lg, gap: space.md },
  step: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  num: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  hint: { lineHeight: 19 },
  phrase: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    height: 52,
  },
  note: { marginTop: space.sm, marginHorizontal: space.xs, lineHeight: 18 },
});
