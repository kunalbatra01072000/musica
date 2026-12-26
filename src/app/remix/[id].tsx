import { Ionicons } from '@expo/vector-icons';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { getTrack, getTracksByIds, type TrackRow } from '@/db/repos/library';
import { artistSongsByYear, getRemixByTrack, smartRemixSongs } from '@/db/repos/remix';
import { describeRules } from '@/playlists/rules';
import { useQuery } from '@/hooks/useQuery';
import { playCurrentFrom, playTracks } from '@/player/engine';
import { useCurrentTrack, usePlayer } from '@/player/store';
import { useRemixJob } from '@/remix/job';
import { remixLabel } from '@/remix/labels';
import { missingEras } from '@/remix/select';
import type { TransitionKind } from '@/remix/plan';
import { replacedBy } from '@/remix/prune';
import { startRemix } from '@/remix/start';
import { chapterIndex } from '@/remix/useRemix';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { openTrackActions } from '@/ui/actions';
import type { IconName } from '@/ui/primitives';
import {
  Artwork,
  Button,
  EmptyState,
  fmtDuration,
  fmtTime,
  IconButton,
  plural,
  Txt,
} from '@/ui/primitives';
import { FloatingBar, useBottomPad } from '@/ui/Screen';

const HOW: Record<TransitionKind | 'start' | 'cut', { label: string; icon: IconName }> = {
  start: { label: 'Opens the mix', icon: 'play-circle-outline' },
  cut: { label: 'Edit', icon: 'cut-outline' },
  blend: { label: 'Beat-matched blend', icon: 'git-merge-outline' },
  filter: { label: 'Filter sweep', icon: 'options-outline' },
  echo: { label: 'Echo out, drop in', icon: 'pulse-outline' },
  mashup: { label: 'Mashup: vocals over its beat', icon: 'layers-outline' },
  acapella: { label: 'Its vocals over the last beat', icon: 'mic-outline' },
  fade: { label: 'Crossfade', icon: 'swap-horizontal-outline' },
  dropswap: { label: 'Drop swap: a stutter roll into its drop', icon: 'flash-outline' },
  loopout: { label: 'Loop out: the last bar loops away', icon: 'repeat-outline' },
  brake: { label: 'Vinyl brake, drop in', icon: 'stop-circle-outline' },
  spinback: { label: 'Spin-back, drop in', icon: 'refresh-outline' },
};

export default function RemixScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const trackId = Number(id);
  const insets = useSafeAreaInsets();
  const pad = useBottomPad();
  const { colors } = useTheme();
  const running = useRemixJob((s) => s.running);
  const [scrolled, setScrolled] = useState(false);
  const current = useCurrentTrack();
  const { data, loading } = useQuery(
    async (db) => {
      const [track, remix] = await Promise.all([
        getTrack(db, trackId),
        getRemixByTrack(db, trackId),
      ]);
      const sources = remix ? await getTracksByIds(db, remix.plan.order) : [];
      // Albums or years of the artist added to the library since this evolution was made.
      const newEras =
        remix?.kind === 'evolution' && remix.artistId !== null
          ? missingEras(
              await artistSongsByYear(db, remix.artistId),
              remix.sources,
              remix.createdAt,
            ).filter((e) => e.isNew)
          : [];
      // Smart remixes: songs that match the rules now but aren't in this take.
      const inMix = new Set(remix?.sources ?? []);
      const newMatches = remix?.rules
        ? (
            await smartRemixSongs(db, remix.rules).catch(() => ({ tracks: [] as TrackRow[] }))
          ).tracks
            .filter((t) => !inMix.has(t.id))
            .map((t) => t.title)
        : [];
      return {
        track,
        remix,
        newEras,
        newMatches,
        sources: new Map<number, TrackRow>(sources.map((t) => [t.id, t])),
      };
    },
    [trackId],
  );
  const isCurrent = current?.id === trackId;
  const chapters = data?.remix?.plan.chapters ?? [];
  const nowIndex = usePlayer((s) =>
    isCurrent && chapters.length ? chapterIndex(chapters, s.position) : -1,
  );

  // A newer evolution or album remix replaced this one: show that instead.
  const newer = replacedBy.get(trackId);
  if (!loading && (!data?.track || !data.remix)) {
    if (newer !== undefined) return <Redirect href={`/remix/${newer}`} />;
    return <EmptyState icon="color-wand-outline" title="Remix not found" style={{ flex: 1 }} />;
  }
  const track = data?.track;
  const remix = data?.remix;

  const playAt = (at: number) => {
    if (!track) return;
    if (isCurrent) void playCurrentFrom(at);
    else void playTracks([track], 0, { context: 'Remix', position: at });
  };
  const remixAgain = () => {
    if (!remix) return;
    void startRemix({
      kind: remix.kind,
      trackIds: remix.sources,
      artistId: remix.artistId ?? undefined,
      albumId: remix.albumId ?? undefined,
      keepOrder: remix.keepOrder,
      scale: remix.plan.scale ?? 1,
      // As long as the first take (its scale was fitted to this).
      target: remix.plan.target,
      // A smart remix picks its songs from its rules again, so new matches can join.
      rules: remix.rules ?? undefined,
      rulesName: remix.rulesName ?? undefined,
      // The same kind of take (medley, decade megamix…).
      recipe: remix.plan.recipe,
      // An evolution keeps its songs (as picked or swapped) and their captions.
      captions: Object.fromEntries(
        remix.plan.chapters.filter((c) => c.caption).map((c) => [c.trackId, c.caption!]),
      ),
    });
  };
  const years = chapters.map((c) => /^\d{4}/.exec(c.caption ?? '')?.[0]).filter(Boolean);

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 220)}
        scrollEventThrottle={32}
        contentContainerStyle={{ paddingBottom: pad }}
      >
        <View style={[styles.hero, { paddingTop: insets.top + 56 }]}>
          <Artwork
            uri={track?.artwork}
            size={220}
            seed={track?.title ?? 'remix'}
            rounded={radius.xl}
          />
          <Txt variant="display" style={{ textAlign: 'center' }} numberOfLines={2}>
            {track?.title ?? ''}
          </Txt>
          {remix && track && (
            <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
              {remix.kind === 'evolution'
                ? `Evolution${years.length > 1 ? ` · ${years[0]}–${years[years.length - 1]}` : ''}`
                : remixLabel(remix.kind, remix.plan.recipe, !!remix.rules)}{' '}
              · {plural(chapters.length, remix.plan.recipe?.mode === 'edit' ? 'part' : 'song')} ·{' '}
              {fmtDuration(track.duration)}
            </Txt>
          )}
          <View style={styles.buttons}>
            <Button title="Play" icon="play" onPress={() => playAt(0)} style={{ flex: 1 }} />
            <Button
              title="Remix again"
              icon="color-wand-outline"
              kind="secondary"
              disabled={running}
              onPress={remixAgain}
              style={{ flex: 1 }}
            />
          </View>
          {!!remix?.rules && (
            <View style={[styles.rules, { backgroundColor: colors.fill }]}>
              <Ionicons name="sparkles" size={16} color={colors.accent} />
              <Txt variant="subhead" style={{ flex: 1 }} accessibilityLabel="Rules">
                {describeRules(remix.rules.root)}
              </Txt>
            </View>
          )}
          {!!data?.newMatches.length && (
            <Txt variant="subhead" tone="accent" style={{ textAlign: 'center' }}>
              New matches since this remix: {data.newMatches.slice(0, 3).join(', ')}
              {data.newMatches.length > 3 ? ` and ${data.newMatches.length - 3} more` : ''}
            </Txt>
          )}
          <Txt variant="caption" tone="tertiary" style={{ textAlign: 'center' }}>
            {remix?.plan.recipe?.mode === 'weekly'
              ? 'Remix again mixes the songs you played most in the last seven days, replacing this one (there’s one weekly mix).'
              : remix?.rules
                ? 'Remix again keeps this one and makes a new take from the songs that match the rules now.'
                : remix?.kind === 'mix'
                  ? 'Remix again keeps this one and makes a new take: another order, other parts and transitions.'
                  : `Remix again makes a new take (other parts and transitions) that replaces this one: ${remix?.kind === 'album' ? 'an album' : 'an artist'} has one ${remix?.kind === 'album' ? 'album remix' : 'evolution'}.`}
          </Txt>
          {remix?.kind === 'evolution' && remix.artistId !== null && (
            <>
              {!!data?.newEras.length && (
                <Txt variant="subhead" tone="accent" style={{ textAlign: 'center' }}>
                  New since this remix: {data.newEras.map((e) => e.caption).join(', ')}
                </Txt>
              )}
              <Button
                title={data?.newEras.length ? 'Add new eras' : 'Change songs'}
                icon={data?.newEras.length ? 'add-circle-outline' : 'swap-horizontal-outline'}
                kind={data?.newEras.length ? 'secondary' : 'ghost'}
                disabled={running}
                onPress={() =>
                  router.push({
                    pathname: '/remix/new',
                    params: {
                      artist: String(remix.artistId),
                      ids: remix.sources.join(','),
                      since: String(remix.createdAt),
                    },
                  })
                }
              />
            </>
          )}
        </View>

        <Txt variant="headline" style={styles.section}>
          Tracklist
        </Txt>
        {chapters.map((c, i) => {
          const src = data?.sources.get(c.trackId);
          const how = HOW[c.transition];
          const now = i === nowIndex;
          return (
            <Pressable
              key={`${c.trackId}-${i}`}
              onPress={() => playAt(c.at)}
              onLongPress={() => src && openTrackActions(src)}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
              accessibilityRole="button"
              accessibilityLabel={`${c.title} at ${fmtTime(c.at)}. Play from here`}
            >
              <Txt variant="caption" tone={now ? 'accent' : 'tertiary'} style={styles.time}>
                {fmtTime(c.at)}
              </Txt>
              <Artwork uri={src?.artwork} size={48} seed={src?.album ?? c.title} />
              <View style={{ flex: 1 }}>
                {!!c.caption && (
                  <Txt variant="caption" tone="accent" style={{ fontWeight: '700' }}>
                    {c.caption}
                  </Txt>
                )}
                <Txt
                  variant="callout"
                  numberOfLines={1}
                  tone={now ? 'accent' : 'primary'}
                  style={{ fontWeight: '600' }}
                >
                  {c.title}
                </Txt>
                <View style={styles.how}>
                  <Ionicons name={how.icon} size={13} color={colors.textTertiary} />
                  <Txt variant="caption" tone="tertiary" numberOfLines={1}>
                    {c.artist ? `${c.artist} · ` : ''}
                    {how.label}
                  </Txt>
                </View>
              </View>
              {now && <Ionicons name="volume-medium" size={18} color={colors.accent} />}
            </Pressable>
          );
        })}
      </ScrollView>
      <FloatingBar
        title={track?.title ?? ''}
        visible={scrolled}
        right={
          track ? (
            <IconButton
              name="ellipsis-horizontal"
              label="More"
              onPress={() => openTrackActions(track)}
            />
          ) : undefined
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  rules: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.lg,
    alignSelf: 'stretch',
  },
  hero: { alignItems: 'center', gap: space.sm, paddingHorizontal: layout.gutter },
  buttons: { flexDirection: 'row', gap: space.md, alignSelf: 'stretch', marginTop: space.md },
  section: { paddingHorizontal: layout.gutter, marginTop: space.xxl, marginBottom: space.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    paddingVertical: space.sm,
  },
  time: { width: 40, fontVariant: ['tabular-nums'] },
  how: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
