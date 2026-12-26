import { type ComponentRef, memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { LONG_FORM_SECONDS, type TrackRow } from '../../db/repos/library';
import { awaitingAutoLyrics, getLyrics } from '../../db/repos/lyrics';
import { getRecording } from '../../db/repos/studio';
import { useQuery, WITH_LYRICS } from '../../hooks/useQuery';
import { attachLyrics } from '../../import/sources';
import { useAutoLyrics } from '../../lyrics/auto';
import { generatorAvailable, installedModel } from '../../lyrics/generate';
import {
  generateLyricsFlow,
  meaningFlow,
  stopLyricsJob,
  useMeaning,
  useLyricsJob,
  useLyricsWriting,
} from '../../lyrics/generateFlow';
import { activeLineIndex, type LyricLine, parseLyrics } from '../../lyrics/lrc';
import { alignMeaning, getMeaning } from '../../lyrics/meaning';
import { syncRemixLyrics } from '../../remix/lyrics';
import { isRemixTrack } from '../../remix/useRemix';
import { radius, space } from '../../theme/tokens';
import { Button, IconButton, Txt } from '../../ui/primitives';
import { showActions } from '../../ui/sheets';
import { isRecording, seek } from '../engine';
import { usePlayer } from '../store';

export function LyricsPanel({ track, onEdit }: { track: TrackRow; onEdit: () => void }) {
  const trackId = track.id;
  const recording = isRecording(track);
  const remix = isRemixTrack(track);
  // A recording shows its song's lyrics, moved to where the take starts in the song.
  const { data, loading } = useQuery(
    async (db) => {
      if (remix) return { row: await syncRemixLyrics(db, trackId), offset: 0 };
      if (!recording)
        return {
          row: await getLyrics(db, trackId),
          offset: 0,
          meaning: await getMeaning(db, trackId),
        };
      const r = await getRecording(db, -trackId);
      return r?.trackId != null
        ? { row: await getLyrics(db, r.trackId), offset: r.mixStart }
        : { row: null, offset: 0, meaning: null };
    },
    [trackId, recording, remix],
    { on: WITH_LYRICS },
  );
  const parsed = useMemo(() => {
    const p = data?.row ? parseLyrics(data.row.content) : null;
    if (!p || !data?.offset || !p.synced) return p;
    const lines = p.lines
      .map((l) => ({ ...l, time: l.time - data.offset }))
      .filter((l, i, all) => l.time >= 0 || (all[i + 1]?.time ?? 1) > 0)
      .map((l) => ({ ...l, time: Math.max(0, l.time) }));
    return { ...p, lines };
  }, [data]);
  const meaningShown = useMeaning((s) => s.shown);
  const meaning = data && 'meaning' in data ? data.meaning : null;
  const meanings = useMemo(
    () => (parsed?.synced && meaning && meaningShown ? alignMeaning(parsed.lines, meaning) : null),
    [parsed, meaning, meaningShown],
  );
  // Lyrics for every song: this song is being written now, or will be soon.
  const writing = useLyricsWriting(trackId);
  const askedFor = useLyricsJob((s) => s.trackId === trackId);
  const autoOn = useAutoLyrics((s) => s.enabled);
  const { data: waiting } = useQuery(
    (db) =>
      autoOn
        ? awaitingAutoLyrics(
            db,
            trackId,
            LONG_FORM_SECONDS,
            generatorAvailable() && !!installedModel(),
          )
        : Promise.resolve(false),
    [trackId, autoOn],
    { on: WITH_LYRICS },
  );
  if (loading) return <View style={{ flex: 1 }} />;
  if ((recording || remix) && (!parsed || (!parsed.synced && !parsed.text)))
    return (
      <View style={styles.empty}>
        <Txt variant="headline" tone="white">
          No lyrics
        </Txt>
        <Txt variant="subhead" tone="white" style={styles.note}>
          {remix
            ? 'When its songs have synced lyrics, they show here in time with the mix'
            : 'Add lyrics to the song and they show here too'}
        </Txt>
      </View>
    );
  if (!parsed || (!parsed.synced && !parsed.text)) {
    if (writing !== null)
      return (
        <View style={styles.empty} accessibilityLiveRegion="polite">
          <Txt variant="headline" tone="white">
            Writing lyrics…
          </Txt>
          <View style={styles.bar}>
            <View style={[styles.fill, { width: `${Math.max(4, writing * 100)}%` }]} />
          </View>
          <Txt variant="subhead" tone="white" style={styles.note}>
            musica is listening to this song · {Math.round(writing * 100)}%
          </Txt>
          {askedFor && (
            <Button title="Stop" icon="stop" kind="ghost" onDark onPress={stopLyricsJob} />
          )}
        </View>
      );
    return (
      <View style={styles.empty}>
        <Txt variant="headline" tone="white">
          {waiting ? 'Lyrics on the way' : 'No lyrics'}
        </Txt>
        {waiting && (
          <Txt variant="subhead" tone="white" style={styles.note}>
            Lyrics for every song will add them soon
          </Txt>
        )}
        <View style={{ gap: space.sm, alignSelf: 'stretch', paddingHorizontal: space.xxxl }}>
          <Button
            title={waiting ? 'Get them now' : 'Get lyrics'}
            icon="sparkles-outline"
            kind="secondary"
            onDark
            onPress={() => void generateLyricsFlow(track)}
          />
          <Button
            title="Write & sync"
            icon="create-outline"
            kind="secondary"
            onDark
            onPress={onEdit}
          />
          <Button
            title="Add .lrc file"
            icon="document-text-outline"
            kind="ghost"
            onDark
            onPress={() => void attachLyrics(trackId)}
          />
        </View>
      </View>
    );
  }
  return (
    <View style={{ flex: 1 }}>
      {parsed.synced ? (
        <SyncedLyrics key={trackId} lines={parsed.lines} meanings={meanings} />
      ) : (
        <ScrollView
          key={trackId}
          contentContainerStyle={{ padding: space.xl }}
          showsVerticalScrollIndicator={false}
        >
          <Txt variant="title" tone="white" style={{ lineHeight: 34, opacity: 0.92 }}>
            {parsed.text}
          </Txt>
          {meaning && meaningShown && (
            <Txt variant="callout" tone="white" style={styles.meaningBlock}>
              {meaning.map((l) => l.text).join('\n')}
            </Txt>
          )}
        </ScrollView>
      )}
      <View style={[styles.edit, recording && { display: 'none' }]} pointerEvents="box-none">
        {!remix && (
          <IconButton
            name={meaning && meaningShown ? 'language' : 'language-outline'}
            label={
              meaning
                ? meaningShown
                  ? 'Hide the meaning'
                  : 'Show the meaning in English'
                : 'Meaning: translate the lyrics to English'
            }
            color="#fff"
            filled
            onPress={() => {
              if (meaning) useMeaning.setState({ shown: !meaningShown });
              else
                showActions({
                  title: 'Show the meaning in English?',
                  subtitle:
                    'musica listens to the song and translates it on this phone with the speech model (a minute or two). Translations are approximate.',
                  actions: [
                    { label: 'Translate', icon: 'language', onPress: () => meaningFlow(track) },
                  ],
                });
            }}
          />
        )}
        <IconButton
          name="create-outline"
          label={parsed.synced ? 'Edit lyrics' : 'Sync lyrics'}
          color="#fff"
          filled
          onPress={onEdit}
        />
      </View>
    </View>
  );
}

function SyncedLyrics({
  lines,
  meanings,
}: {
  lines: LyricLine[];
  meanings: (string | null)[] | null;
}) {
  // Re-renders when the active line changes, not on every position tick.
  const active = usePlayer((s) => activeLineIndex(lines, s.position + 0.25));
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const userScrolledAt = useRef(0);
  // Lines wrap to any height, so scroll targets come from each line's measured position.
  const tops = useRef<number[]>([]);
  const viewport = useRef(0);
  const onLine = useCallback((index: number, y: number) => {
    tops.current[index] = y;
  }, []);

  useEffect(() => {
    // Pause auto-follow for a few seconds after the user scrolls.
    if (Date.now() - userScrolledAt.current < 4000) return;
    // Before the first line (a new song's intro): the top.
    if (active < 0) {
      scroller.current?.scrollTo({ y: 0, animated: true });
      return;
    }
    const y = tops.current[active];
    if (y === undefined) return;
    scroller.current?.scrollTo({ y: Math.max(0, y - viewport.current * 0.3), animated: true });
  }, [active, lines]);

  return (
    <ScrollView
      ref={scroller}
      onLayout={(e) => (viewport.current = e.nativeEvent.layout.height)}
      onScrollBeginDrag={() => (userScrolledAt.current = Date.now())}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{ paddingVertical: 160, paddingHorizontal: space.xl }}
    >
      {lines.map((item, index) => (
        <LyricLineRow
          key={`${index}-${item.time}`}
          index={index}
          time={item.time}
          text={item.text}
          meaning={meanings?.[index] ?? null}
          opacity={index === active ? 1 : index < active ? 0.32 : 0.5}
          onLine={onLine}
        />
      ))}
    </ScrollView>
  );
}

/** One line; only the lines whose state changes re-render when the song moves on. */
const LyricLineRow = memo(function LyricLineRow({
  index,
  time,
  text,
  meaning,
  opacity,
  onLine,
}: {
  index: number;
  time: number;
  text: string;
  meaning: string | null;
  opacity: number;
  onLine: (index: number, y: number) => void;
}) {
  return (
    <Pressable
      onPress={() => void seek(time)}
      onLayout={(e) => onLine(index, e.nativeEvent.layout.y)}
      style={styles.line}
      accessibilityRole="button"
    >
      <Txt variant="title" tone="white" style={{ opacity }}>
        {text || '♪'}
      </Txt>
      {meaning && (
        <Txt variant="callout" tone="white" style={{ opacity: opacity * 0.75, marginTop: 2 }}>
          {meaning}
        </Txt>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.lg },
  note: { opacity: 0.7, textAlign: 'center', paddingHorizontal: space.xxxl },
  bar: {
    alignSelf: 'stretch',
    marginHorizontal: space.xxxl,
    height: 4,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.2)',
    overflow: 'hidden',
  },
  fill: { height: 4, borderRadius: radius.full, backgroundColor: '#fff' },
  line: { paddingVertical: space.sm },
  edit: { position: 'absolute', right: space.lg, top: 0, flexDirection: 'row', gap: space.sm },
  meaningBlock: { marginTop: space.xl, opacity: 0.7, lineHeight: 24 },
});
