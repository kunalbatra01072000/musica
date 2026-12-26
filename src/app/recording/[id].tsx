import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, useRef, useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { userMessage } from '@/lib/errors';

import { openDb } from '@/db/client';
import { getTrack } from '@/db/repos/library';
import {
  bestScore,
  getRecording,
  getStudioAsset,
  type StudioMixSettings,
} from '@/db/repos/studio';
import { useQuery } from '@/hooks/useQuery';
import { playTracks } from '@/player/engine';
import { useCurrentTrack, usePlayer } from '@/player/store';
import {
  canUndoPunchIn,
  fmtDate,
  layeringAvailable,
  punchInAvailable,
  recordingAsTrack,
  remixRecording,
  removeRecording,
  renameRecording,
  setRecordingCover,
  shareRecording,
  undoPunchIn,
} from '@/studio/recordings';
import { sing, singOver } from '@/studio/sing';
import { stars } from '@/studio/scoring';
import { linesFor } from '@/studio/lines';
import { otherPart, recordingPart } from '@/studio/parts';
import { preparedAsset } from '@/studio/prepare';
import { savedLineScores, takeReport } from '@/studio/report';
import { TakeReportView } from '@/studio/ui/TakeReport';
import { MixSheet } from '@/studio/ui/MixSheet';
import { toast, useToast } from '@/store/toast';
import { cancelLyricVideo, shareLyricVideo, videoAvailable } from '@/studio/video';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type as typeScale } from '@/theme/tokens';
import { pickArtworkImage } from '@/ui/artworkPicker';
import {
  Artwork,
  Button,
  Card,
  EmptyState,
  fmtTime,
  IconButton,
  PressableScale,
  Txt,
} from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';
import { confirm, showActions } from '@/ui/sheets';
import { Slider } from '@/ui/Slider';

/** Timing tweak range, ms either way. */
const NUDGE = 300;

export default function RecordingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const recId = Number(id);
  const { colors } = useTheme();
  const pad = useBottomPad();
  const { data: r, loading } = useQuery((db) => getRecording(db, recId), [recId]);
  // How the take went (per line) and the song's best, for scored takes.
  const { data: review } = useQuery(
    async (db) => {
      const rec = await getRecording(db, recId);
      if (!rec || rec.score === null || rec.trackId === null || !rec.lineScores?.length) return null;
      const [t, asset] = await Promise.all([getTrack(db, rec.trackId), getStudioAsset(db, rec.trackId)]);
      return {
        lines: t ? await linesFor(rec.trackId, { words: asset?.words ?? null }, t.duration) : [],
        best: await bestScore(db, rec.trackId, rec.id),
        prepared: !!asset,
      };
    },
    [recId],
  );
  // Duets: the part this take was sung as (its partner sings the other one over it).
  const { data: part } = useQuery(() => recordingPart(recId), [recId]);
  // A line was re-sung on this take and can be undone.
  const { data: canUndo, refresh: refreshUndo } = useQuery(() => canUndoPunchIn(recId), [recId]);
  const current = useCurrentTrack();
  const playing = usePlayer((s) => s.playing);
  const [title, setTitle] = useState('');
  const [mix, setMix] = useState<StudioMixSettings | null>(null);
  const [nudge, setNudge] = useState(0);
  const [mixOpen, setMixOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<ComponentRef<typeof TextInput>>(null);

  // Start editing from the saved values (again whenever they change, e.g. after Apply).
  const savedKey = r ? `${r.id}|${r.title}|${JSON.stringify(r.mix)}|${r.nudgeMs}` : '';
  const [seenKey, setSeenKey] = useState('');
  if (r && savedKey !== seenKey) {
    setSeenKey(savedKey);
    setTitle(r.title);
    setMix(r.mix);
    setNudge(r.nudgeMs);
  }

  if (!loading && !r)
    return <EmptyState icon="mic-off-outline" title="Recording not found" style={{ flex: 1 }} />;
  if (!r || !mix) return <View style={{ flex: 1 }} />;

  const isCurrent = current?.id === -r.id;
  const changed = JSON.stringify(mix) !== JSON.stringify(r.mix) || nudge !== r.nudgeMs;

  /** Re-mixes, then plays it (or keeps playing from the same spot) so the change is heard. */
  const apply = async () => {
    setBusy(true);
    try {
      await remixRecording(r.id, mix, nudge);
      toast('Re-mixed', 'checkmark-circle');
      if (!isCurrent) {
        const fresh = await getRecording(await openDb(), r.id);
        if (fresh) await playTracks([recordingAsTrack(fresh)], 0, { context: 'My recordings' });
      }
    } catch (e) {
      toast(userMessage(e, 'Couldn’t re-mix this recording'), 'alert-circle');
    } finally {
      setBusy(false);
    }
  };

  /** Makes the lyric video (a progress toast with Cancel), then opens the share sheet. */
  const shareVideo = async () => {
    const id = useToast.getState().show({
      message: 'Making your lyric video… 0%',
      icon: 'film',
      progress: 0,
      sticky: true,
      action: { label: 'Cancel', onPress: cancelLyricVideo },
    });
    setBusy(true);
    try {
      await shareLyricVideo(r, (p) =>
        useToast
          .getState()
          .update(id, { progress: p, message: `Making your lyric video… ${Math.round(p * 100)}%` }),
      );
      useToast.getState().hide(id);
    } catch (e) {
      useToast.getState().hide(id);
      const msg = String((e as Error)?.message ?? e);
      if (msg.includes('Cancelled')) toast('Video cancelled', 'close-circle');
      else toast(userMessage(e, 'Couldn’t make the video'), 'alert-circle');
    } finally {
      setBusy(false);
    }
  };

  const changeCover = () =>
    showActions({
      title: 'Cover',
      actions: [
        {
          label: 'Choose a photo',
          icon: 'image-outline',
          onPress: async () => {
            const picked = await pickArtworkImage();
            if (picked) await setRecordingCover(r, picked.path);
          },
        },
        ...(r.ownArtwork
          ? [
              {
                label: 'Use the song’s cover',
                icon: 'refresh' as const,
                onPress: () => void setRecordingCover(r, null),
              },
            ]
          : []),
      ],
    });

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }} keyboardShouldPersistTaps="handled">
      <PageHeader title="Recording" />
      <View style={styles.body}>
        <View style={styles.hero}>
          <PressableScale onPress={changeCover} accessibilityLabel="Change cover">
            <Artwork uri={r.artwork} size={180} seed={r.title} icon="mic" rounded={radius.xl} />
            <View style={[styles.coverBadge, { backgroundColor: colors.accent }]}>
              <Ionicons name="camera" size={16} color="#fff" />
            </View>
          </PressableScale>
          <View style={styles.titleRow}>
            <TextInput
              ref={titleRef}
              value={title}
              onChangeText={setTitle}
              onEndEditing={() => {
                if (title.trim() && title !== r.title) void renameRecording(r.id, title);
              }}
              style={[typeScale.title, styles.title, { color: colors.text }]}
              accessibilityLabel="Recording name"
              returnKeyType="done"
              selectTextOnFocus
            />
            <IconButton name="pencil" label="Rename" onPress={() => titleRef.current?.focus()} />
          </View>
          <Txt variant="subhead" tone="secondary">
            {[
              r.artist,
              r.layers > 1 ? `${r.layers} voices` : null,
              fmtDate(r.createdAt),
              fmtTime(r.duration),
            ]
              .filter(Boolean)
              .join(' · ')}
          </Txt>
          {r.score !== null && (
            <View style={{ flexDirection: 'row', gap: 3, alignItems: 'center' }}>
              {Array.from({ length: 5 }, (_, i) => (
                <Ionicons
                  key={i}
                  name={i < stars(r.score!) ? 'star' : 'star-outline'}
                  size={18}
                  color="#FFB800"
                />
              ))}
              <Txt variant="subhead" tone="secondary" style={{ marginLeft: 6 }}>
                Score {r.score}
              </Txt>
            </View>
          )}
          {r.score !== null && review && (
            <>
              <Txt variant="subhead" tone={review.best === null || r.score >= review.best ? 'accent' : 'secondary'}>
                {review.best === null || r.score >= review.best
                  ? 'Your best take of this song'
                  : `Your best for this song: ${review.best}`}
              </Txt>
              <TakeReportView
                report={takeReport(savedLineScores(r.lineScores))}
                lines={review.lines}
                score={null}
                previousBest={undefined}
                onPractice={
                  review.prepared && r.trackId !== null
                    ? async (ls) => {
                        if (!(await preparedAsset(r.trackId!))) {
                          toast('Prepare the song for karaoke again first (Sing on the song)', 'mic');
                          return;
                        }
                        router.push({
                          pathname: '/sing/[id]',
                          params: { id: String(r.trackId), practice: ls.join(',') },
                        });
                      }
                    : undefined
                }
              />
            </>
          )}
        </View>

        <View style={styles.row}>
          <Button
            title={isCurrent && playing ? 'Playing' : 'Play'}
            icon={isCurrent && playing ? 'musical-note' : 'play'}
            disabled={!r.mixPath || busy}
            onPress={() => void playTracks([recordingAsTrack(r)], 0, { context: 'My recordings' })}
            style={{ flex: 1 }}
          />
          <Button
            title="Share"
            icon="share-outline"
            kind="secondary"
            disabled={!r.mixPath || busy}
            onPress={() => {
              const audio = () =>
                void shareRecording(r).catch((e) =>
                  toast(userMessage(e, 'Couldn’t open sharing. Try again'), 'alert-circle'),
                );
              if (!videoAvailable()) return audio();
              showActions({
                title: 'Share',
                subtitle: r.title,
                actions: [
                  { label: 'Audio (M4A)', icon: 'musical-note-outline', onPress: audio },
                  {
                    label: 'Lyric video (MP4)',
                    icon: 'film-outline',
                    onPress: () => void shareVideo(),
                  },
                ],
              });
            }}
            style={{ flex: 1 }}
          />
        </View>

        {r.trackId !== null && layeringAvailable() && (
          <PressableScale
            style={[styles.layer, { backgroundColor: colors.accentSoft }]}
            disabled={busy || !r.mixPath}
            onPress={() => void singOver(r)}
            accessibilityRole="button"
            accessibilityLabel="Sing over this recording"
          >
            <View style={[styles.layerIcon, { backgroundColor: colors.accent }]}>
              <Ionicons name="layers" size={20} color="#fff" />
            </View>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" style={{ fontWeight: '700' }}>
                Sing over this
              </Txt>
              <Txt variant="subhead" tone="secondary">
                Add a harmony, a double or ad-libs on top of this take, in karaoke
              </Txt>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
          </PressableScale>
        )}

        {r.trackId !== null && part && layeringAvailable() && (
          <PressableScale
            style={[styles.layer, { backgroundColor: colors.accentSoft }]}
            disabled={busy || !r.mixPath}
            onPress={() => void singOver(r, otherPart(part))}
            accessibilityRole="button"
            accessibilityLabel={`Sing the other part, part ${otherPart(part)}`}
          >
            <View style={[styles.layerIcon, { backgroundColor: colors.accent }]}>
              <Ionicons name="people" size={20} color="#fff" />
            </View>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" style={{ fontWeight: '700' }}>
                Sing the other part ({otherPart(part)})
              </Txt>
              <Txt variant="subhead" tone="secondary">
                You sang part {part}: add part {otherPart(part)} over it to finish the duet
              </Txt>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
          </PressableScale>
        )}
        {r.trackId !== null && !r.backingPath && punchInAvailable() && (
          <PressableScale
            style={[styles.layer, { backgroundColor: colors.fill }]}
            disabled={busy || !r.mixPath}
            onPress={async () => {
              if (!(await preparedAsset(r.trackId!))) {
                toast('Prepare the song for karaoke again first (Sing on the song)', 'mic');
                return;
              }
              router.push({
                pathname: '/sing/[id]',
                params: { id: String(r.trackId), punch: String(r.id) },
              });
            }}
            accessibilityRole="button"
            accessibilityLabel="Re-sing a line"
          >
            <View style={[styles.layerIcon, { backgroundColor: colors.accent }]}>
              <Ionicons name="mic" size={20} color="#fff" />
            </View>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" style={{ fontWeight: '700' }}>
                Re-sing a line
              </Txt>
              <Txt variant="subhead" tone="secondary">
                Fix one line without singing the whole song again
              </Txt>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
          </PressableScale>
        )}
        {canUndo && (
          <Button
            title="Undo re-sung line"
            icon="arrow-undo"
            kind="ghost"
            disabled={busy}
            onPress={async () => {
              setBusy(true);
              try {
                await undoPunchIn(r.id);
                refreshUndo();
                toast('Your take is back as it was', 'arrow-undo');
              } catch (e) {
                toast(userMessage(e, 'Couldn’t undo'), 'alert-circle');
              } finally {
                setBusy(false);
              }
            }}
            style={{ marginTop: space.sm }}
          />
        )}

        <Txt variant="caption" tone="secondary" style={styles.label}>
          RE-MIX
        </Txt>
        <Card style={styles.card}>
          <Button
            title="Levels & effects"
            icon="options"
            kind="secondary"
            disabled={busy}
            onPress={() => setMixOpen(true)}
          />
          <View style={{ gap: 2 }}>
            <View style={styles.nudgeRow}>
              <Txt variant="callout" style={{ flex: 1 }}>
                Voice timing
              </Txt>
              <Txt variant="subhead" tone="tertiary">
                {nudge === 0
                  ? 'As recorded'
                  : `${Math.abs(nudge)} ms ${nudge > 0 ? 'earlier' : 'later'}`}
              </Txt>
            </View>
            <Txt variant="caption" tone="tertiary" style={{ letterSpacing: 0 }}>
              If your voice sounds behind the music, move it earlier.
            </Txt>
            <Slider
              value={(nudge + NUDGE) / (2 * NUDGE)}
              onChange={(v) => setNudge(Math.round((v * 2 * NUDGE - NUDGE) / 10) * 10)}
              accessibilityLabel="Voice timing"
            />
          </View>
          <Button
            title={busy ? 'Mixing…' : 'Apply'}
            icon="checkmark"
            loading={busy}
            disabled={!changed}
            onPress={() => void apply()}
          />
        </Card>

        <View style={[styles.row, { marginTop: space.xl }]}>
          {r.trackId !== null && (
            <Button
              title="Sing again"
              icon="mic"
              kind="secondary"
              onPress={async () => {
                const t = await getTrack(await openDb(), r.trackId!);
                if (t) await sing(t);
              }}
              style={{ flex: 1 }}
            />
          )}
          <Button
            title="Delete"
            icon="trash-outline"
            kind="danger"
            onPress={() =>
              confirm({
                title: 'Delete this recording?',
                message: 'Your voice and the mix are removed from this phone.',
                confirm: 'Delete',
                destructive: true,
                onConfirm: async () => {
                  await removeRecording(r);
                  router.back();
                },
              })
            }
            style={{ flex: 1 }}
          />
        </View>
      </View>
      <MixSheet
        visible={mixOpen}
        onClose={() => {
          setMixOpen(false);
          if (changed && !busy) void apply();
        }}
        mix={mix}
        onChange={setMix}
        monitor={null}
        layered={r.backingPath ? { guideBaked: r.guideBaked } : null}
        note={
          r.onSpeaker
            ? 'Sung over the phone speaker: the mic also picked up the song, so some music (and the singer, if the guide vocal was on) is part of your voice and can’t be mixed out. Headphones give a clean take.'
            : undefined
        }
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  layer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    borderRadius: radius.lg,
    marginTop: space.lg,
  },
  layerIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { paddingHorizontal: layout.gutter },
  hero: { alignItems: 'center', gap: space.sm, marginBottom: space.xl },
  titleRow: { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch', paddingLeft: 40 },
  title: { flex: 1, textAlign: 'center', paddingVertical: 4 },
  coverBadge: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: { flexDirection: 'row', gap: space.md },
  label: { marginTop: space.xl, marginBottom: space.sm, marginLeft: space.xs },
  card: { padding: space.lg, gap: space.lg },
  nudgeRow: { flexDirection: 'row', alignItems: 'center' },
});
