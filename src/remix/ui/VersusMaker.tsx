import { Ionicons } from '@expo/vector-icons';
import { router, Stack } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openDb } from '../../db/client';
import { getTrack, getTracksByIds, type TrackRow } from '../../db/repos/library';
import { getRhythm, remixTrackIds } from '../../db/repos/remix';
import { getStudioAsset, preparedTrackIds } from '../../db/repos/studio';
import type { Db } from '../../db/types';
import { useQuery } from '../../hooks/useQuery';
import { heavyJobBusy } from '../../lib/heavyJobs';
import { useStudio } from '../../studio/model';
import { queuePrepare } from '../../studio/queue';
import { toast } from '../../store/toast';
import { useTheme } from '../../theme/ThemeProvider';
import { layout, radius, space } from '../../theme/tokens';
import { Artwork, Button, Chip, EmptyState, haptic, IconButton, Txt } from '../../ui/primitives';
import { ANALYSIS_VERSION } from '../analyze';
import { type RemixRequest, rhythmFor } from '../job';
import type { RemixSong } from '../plan';
import { mashability, type Mashability } from '../versus';

interface Candidate {
  track: TrackRow;
  song: RemixSong | null;
}

const asSong = async (db: Db, t: TrackRow): Promise<RemixSong | null> => {
  const [rhythm, asset] = await Promise.all([
    getRhythm(db, t.id, ANALYSIS_VERSION),
    getStudioAsset(db, t.id),
  ]);
  if (!rhythm || !asset) return null;
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    path: t.filePath,
    rhythm,
    stems: { vocals: asset.vocalsPath, instrumental: asset.instrumentalPath },
    plays: t.playCount,
    favorite: !!t.favorite,
  };
};

/**
 * A vs B: this song's vocals over another prepared song's instrumental (or the other way round),
 * the whole way through. Partners are ranked by how well they fit; ones that don't say why.
 */
export function VersusMaker({
  trackId,
  onStart,
}: {
  trackId: number;
  onStart: (r: RemixRequest) => void;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const studioOn = useStudio((s) => s.enabled);
  const [version, setVersion] = useState(0);
  const { data, loading } = useQuery(
    async (db) => {
      const [track, prepared, remixes] = await Promise.all([
        getTrack(db, trackId),
        preparedTrackIds(db),
        remixTrackIds(db),
      ]);
      const others = (
        await getTracksByIds(
          db,
          [...prepared].filter((id) => id !== trackId && !remixes.has(id)),
        )
      ).filter((t) => !t.longForm);
      const me = track && prepared.has(trackId) ? await asSong(db, track) : null;
      const cands: Candidate[] = [];
      for (const t of others) cands.push({ track: t, song: await asSong(db, t) });
      return { track, prepared: prepared.has(trackId), me, cands };
    },
    [trackId, version],
  );
  const [mine, setMine] = useState(true);
  const [pick, setPick] = useState<number | null>(null);
  const [checking, setChecking] = useState<string | null>(null);

  const ranked = useMemo(() => {
    const me = data?.me;
    return (data?.cands ?? [])
      .map((c) => {
        const fit: Mashability | null =
          me && c.song ? (mine ? mashability(me, c.song) : mashability(c.song, me)) : null;
        return { ...c, fit };
      })
      .sort((a, b) => (b.fit?.ok ? b.fit.score : -1) - (a.fit?.ok ? a.fit.score : -1));
  }, [data, mine]);
  const unchecked = ranked.filter((c) => !c.song).length + (data?.prepared && !data.me ? 1 : 0);

  const check = async () => {
    if (heavyJobBusy()) {
      toast('musica is busy with something heavy. Try again when it’s done', 'hourglass-outline');
      return;
    }
    const db = await openDb();
    const todo = [
      ...(data?.track && !data.me ? [data.track] : []),
      ...ranked.filter((c) => !c.song).map((c) => c.track),
    ];
    try {
      for (const [i, t] of todo.entries()) {
        setChecking(`Checking ${i + 1} of ${todo.length}…`);
        await rhythmFor(db, t);
      }
    } catch {
      toast('Couldn’t check some songs', 'alert-circle');
    } finally {
      setChecking(null);
      setVersion((v) => v + 1);
    }
  };

  const chosen = ranked.find((c) => c.track.id === pick && c.fit?.ok);
  const track = data?.track;
  const header = (
    <Stack.Screen
      options={{
        title: 'A vs B mashup',
        headerLeft: () => <IconButton name="close" label="Cancel" onPress={() => router.back()} />,
      }}
    />
  );
  if (!loading && data && !data.prepared)
    return (
      <View style={{ flex: 1 }}>
        {header}
        <EmptyState
          icon="layers-outline"
          title="A vs B needs this song’s singing separated: prepare it for karaoke first"
          action={
            studioOn && track
              ? {
                  label: 'Prepare for karaoke',
                  icon: 'layers-outline',
                  onPress: () =>
                    void queuePrepare(track, true).then(() =>
                      toast('Preparing in the background', 'layers'),
                    ),
                }
              : undefined
          }
          style={{ flex: 1 }}
        />
      </View>
    );
  return (
    <View style={{ flex: 1 }}>
      {header}
      <ScrollView
        contentContainerStyle={{ padding: layout.gutter, gap: space.md, paddingBottom: 220 }}
      >
        <View style={styles.head}>
          <Artwork uri={track?.artwork} size={72} seed={track?.album ?? track?.title ?? 'song'} />
          <View style={{ flex: 1, gap: 2 }}>
            <Txt variant="headline" numberOfLines={2}>
              {track?.title ?? ''}
            </Txt>
            <Txt variant="caption" tone="secondary">
              One song’s singing over the other’s music, the whole way through, choruses lined up.
              Keys are never changed, so only songs that fit can mash.
            </Txt>
          </View>
        </View>
        <View style={styles.chips}>
          <Chip label="Its vocals, their beat" active={mine} onPress={() => setMine(true)} />
          <Chip label="Their vocals, its beat" active={!mine} onPress={() => setMine(false)} />
        </View>
        {unchecked > 0 && (
          <Button
            title={
              checking ?? `Check ${unchecked} song${unchecked === 1 ? '' : 's'} (tempo and key)`
            }
            kind="secondary"
            icon="pulse-outline"
            disabled={!!checking}
            onPress={() => void check()}
          />
        )}
        {!ranked.length && !loading && (
          <Txt variant="subhead" tone="secondary">
            No other songs are prepared for karaoke yet. Prepare a few (Sing, or Karaoke) and
            they’ll show up here.
          </Txt>
        )}
        {ranked.map((c) => {
          const ok = !!c.fit?.ok;
          const on = pick === c.track.id && ok;
          return (
            <Pressable
              key={c.track.id}
              disabled={!ok}
              onPress={() => {
                haptic.tap();
                setPick(c.track.id);
              }}
              style={[
                styles.row,
                { backgroundColor: on ? colors.accentSoft : colors.fill, opacity: ok ? 1 : 0.5 },
              ]}
              accessibilityRole="radio"
              accessibilityState={{ selected: on, disabled: !ok }}
            >
              <Artwork uri={c.track.artwork} size={44} seed={c.track.album ?? c.track.title} />
              <View style={{ flex: 1 }}>
                <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
                  {c.track.title}
                </Txt>
                <Txt variant="caption" tone="secondary" numberOfLines={2}>
                  {c.fit ? c.fit.why : 'Not checked yet'}
                </Txt>
              </View>
              {ok && (
                <Txt variant="caption" tone="accent" style={{ fontWeight: '700' }}>
                  {c.fit!.score >= 0.75 ? 'Great' : c.fit!.score >= 0.5 ? 'Good' : 'OK'}
                </Txt>
              )}
              {on && <Ionicons name="checkmark-circle" size={20} color={colors.accent} />}
            </Pressable>
          );
        })}
      </ScrollView>
      <View
        style={[
          styles.panel,
          {
            backgroundColor: colors.elevated,
            borderColor: colors.separator,
            paddingBottom: insets.bottom + space.md,
          },
        ]}
      >
        <Button
          title={
            chosen
              ? `Make ${mine ? track?.title : chosen.track.title} vs ${mine ? chosen.track.title : track?.title}`
              : 'Pick a song that fits'
          }
          icon="layers"
          disabled={!chosen}
          onPress={() =>
            chosen &&
            onStart({
              kind: 'mix',
              trackIds: mine ? [trackId, chosen.track.id] : [chosen.track.id, trackId],
              keepOrder: true,
              recipe: { mode: 'versus' },
            })
          }
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', gap: space.lg, alignItems: 'center' },
  chips: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.sm,
    borderRadius: radius.lg,
  },
  panel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    padding: layout.gutter,
    gap: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
  },
});
