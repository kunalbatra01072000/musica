import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';

import { openDb } from '@/db/client';
import {
  acceptSuggestion,
  dismissSuggestion,
  pendingSuggestions,
  type SuggestionGroup,
} from '@/db/repos/analysis';
import { useQuery } from '@/hooks/useQuery';
import { redoGenresAndMoods, useEnrich } from '@/online/enrich';
import { useOnline } from '@/online/settings';
import { analysisAvailable } from '@/ml/analyzer';
import {
  refreshAnalysisProgress,
  setAutoGenres,
  startAnalysis,
  stopAnalysis,
  useAnalysis,
} from '@/ml/queue';
import { refreshQueue } from '@/player/engine';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { Artwork, Button, Card, EmptyState, haptic, plural, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';
import { confirm } from '@/ui/sheets';

async function accept(ids: number[], name: string) {
  haptic.success();
  await acceptSuggestion(await openDb(), ids, name);
  bumpLibrary();
  void refreshQueue();
}

async function dismiss(ids: number[], name: string) {
  haptic.tap();
  await dismissSuggestion(await openDb(), ids, name);
  bumpLibrary();
}

export function AnalysisCard() {
  const { colors } = useTheme();
  const { running, done, failed, total, current, autoGenres, genresAdded } = useAnalysis();
  useEffect(() => {
    void refreshAnalysisProgress();
  }, []);
  if (!analysisAvailable())
    return (
      <Card style={styles.card}>
        <Txt variant="callout" tone="secondary">
          Install the latest musica build to analyse your music.
        </Txt>
      </Card>
    );
  const pct = total ? done / total : 0;
  const complete = total > 0 && done + failed >= total;
  return (
    <Card style={styles.card}>
      <View style={styles.row}>
        <View style={[styles.icon, { backgroundColor: colors.accentSoft }]}>
          <Ionicons name="sparkles" size={18} color={colors.accent} />
        </View>
        <View style={{ flex: 1 }}>
          <Txt variant="callout" style={{ fontWeight: '700' }}>
            {running
              ? 'Listening to your music…'
              : complete
                ? done
                  ? 'All songs listened to'
                  : 'Couldn’t analyse your music'
                : 'Detect genres & moods'}
          </Txt>
          <Txt variant="subhead" tone="secondary" numberOfLines={2}>
            {running && current
              ? current
              : complete
                ? done
                  ? 'New songs are listened to as you add them'
                  : 'Try again, or re-import the files'
                : 'musica listens to each song on this phone. Nothing is uploaded.'}
          </Txt>
        </View>
        {(!complete || failed > 0 || running) && (
          <Button
            title={running ? 'Pause' : complete ? 'Retry' : done ? 'Resume' : 'Start'}
            kind={running ? 'secondary' : 'primary'}
            onPress={() => (running ? stopAnalysis() : startAnalysis(true))}
            style={{ height: 36, paddingHorizontal: space.lg }}
          />
        )}
      </View>
      {total > 0 && (
        <View style={{ gap: 6 }}>
          <View style={[styles.track, { backgroundColor: colors.fill }]}>
            <View style={{ width: `${pct * 100}%`, height: 6, borderRadius: 3, backgroundColor: colors.accent }} />
          </View>
          <Txt variant="caption" tone="tertiary" style={{ letterSpacing: 0 }}>
            {done.toLocaleString()} of {plural(total, 'song')}
            {failed ? ` · ${failed.toLocaleString()} couldn’t be read` : ''}
            {genresAdded ? ` · genres added to ${plural(genresAdded, 'song')}` : ''}
          </Txt>
        </View>
      )}
      <View style={[styles.row, styles.autoRow, { borderTopColor: colors.separator }]}>
        <View style={{ flex: 1 }}>
          <Txt variant="callout" style={{ fontWeight: '600' }}>
            Add genres automatically
          </Txt>
          <Txt variant="subhead" tone="secondary">
            Songs without a genre get the one heard. Songs you’ve tagged stay as they are.
          </Txt>
        </View>
        <Switch
          value={autoGenres}
          onValueChange={(v) => {
            haptic.tap();
            void setAutoGenres(v);
          }}
          trackColor={{ true: colors.accent }}
          thumbColor="#FFFFFF"
          accessibilityLabel="Add genres automatically"
        />
      </View>
    </Card>
  );
}

function Group({ g }: { g: SuggestionGroup }) {
  const { colors } = useTheme();
  return (
    <Animated.View entering={FadeIn} exiting={FadeOut} layout={LinearTransition}>
      <Card style={styles.group}>
        <Pressable
          style={styles.row}
          onPress={() => g.albumId && router.push(`/album/${g.albumId}`)}
          accessibilityRole="button"
        >
          <Artwork uri={g.artwork} size={52} seed={g.album} icon="disc" />
          <View style={{ flex: 1 }}>
            <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '700' }}>
              {g.album}
            </Txt>
            <Txt variant="subhead" tone="secondary" numberOfLines={1}>
              {[g.artist, plural(g.trackIds.length, 'song')].filter(Boolean).join(' · ')}
            </Txt>
          </View>
        </Pressable>
        <View style={styles.chips}>
          {g.names.map((n) => (
            <View key={n.name} style={[styles.chip, { backgroundColor: colors.fill }]}>
              <Pressable
                onPress={() => void accept(n.ids, n.name)}
                style={styles.chipMain}
                accessibilityRole="button"
                accessibilityLabel={`Add genre ${n.name}`}
              >
                <Ionicons name="add" size={16} color={colors.accent} />
                <Txt variant="subhead" style={{ fontWeight: '600' }}>
                  {n.name}
                </Txt>
                {n.tracks < g.trackIds.length && (
                  <Txt variant="caption" tone="tertiary" style={{ letterSpacing: 0 }}>
                    {n.tracks}
                  </Txt>
                )}
              </Pressable>
              <Pressable
                onPress={() => void dismiss(n.ids, n.name)}
                hitSlop={8}
                style={styles.chipX}
                accessibilityRole="button"
                accessibilityLabel={`Dismiss ${n.name}`}
              >
                <Ionicons name="close" size={14} color={colors.textTertiary} />
              </Pressable>
            </View>
          ))}
        </View>
      </Card>
    </Animated.View>
  );
}

export default function Suggestions() {
  const pad = useBottomPad();
  const analysed = useAnalysis((s) => s.done);
  const online = useOnline((s) => s.enabled);
  const enrichOn = useEnrich((s) => s.enabled);
  const onlineFirst = online && enrichOn;
  const { data: groups } = useQuery((db) => pendingSuggestions(db));
  const acceptTop = async () => {
    if (!groups) return;
    const db = await openDb();
    let n = 0;
    for (const g of groups) {
      const top = g.names[0];
      if (!top) continue;
      await acceptSuggestion(db, top.ids, top.name);
      n += top.ids.length;
    }
    bumpLibrary();
    void refreshQueue();
    toast(`Added genres to ${plural(n, 'song')}`, 'pricetags');
  };

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }} showsVerticalScrollIndicator={false}>
      <PageHeader
        title="Genres"
        subtitle="Detected on your phone. Extra suggestions below: tap to add, × to skip."
      />
      <View style={styles.body}>
        <AnalysisCard />
        {(analysed > 0 || onlineFirst) && (
          <Button
            title="Redo genres & moods"
            icon="refresh"
            kind="ghost"
            onPress={() =>
              confirm({
                title: 'Redo genres & moods?',
                message: onlineFirst
                  ? 'Genres musica added are removed and every song is looked up again: genres and moods from music services first, then what your phone detects for songs they don’t know. Genres from your music files, and ones you added yourself, stay. Takes a few minutes in the background.'
                  : 'Genres that came from detection, including suggestions you accepted, are replaced with fresh ones. Genres from your music files stay. Turn on internet lookups to use music services first.',
                confirm: 'Redo',
                onConfirm: () =>
                  void (async () => {
                    const r = await redoGenresAndMoods();
                    bumpLibrary();
                    toast(
                      r === 'online'
                        ? 'Looking up genres and moods again · see Settings'
                        : r
                          ? `Genres updated for ${plural(r, 'song')}`
                          : 'Genres are up to date',
                      'pricetags',
                    );
                  })(),
              })
            }
          />
        )}
        {!!groups?.length && (
          <Button
            title={`Add the top genre to ${plural(groups.length, 'album')}`}
            icon="checkmark-done"
            kind="secondary"
            onPress={() => void acceptTop()}
          />
        )}
        {groups && !groups.length && (
          <EmptyState icon="pricetags-outline" title="No suggestions right now" style={{ paddingTop: space.xl }} />
        )}
        {groups?.map((g) => <Group key={`${g.albumId ?? g.trackIds[0]}`} g={g} />)}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter, gap: space.md },
  card: { padding: space.lg, gap: space.md },
  group: { padding: space.lg, gap: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  autoRow: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.md },
  icon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.full, paddingLeft: 10 },
  chipMain: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 34 },
  chipX: { paddingHorizontal: 10, height: 34, justifyContent: 'center' },
});
