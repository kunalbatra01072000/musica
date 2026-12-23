import { Ionicons } from '@expo/vector-icons';
import { File, Paths } from 'expo-file-system';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useEffect, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { userMessage } from '@/lib/errors';

import { openDb } from '@/db/client';
import { getTrack, type TrackRow } from '@/db/repos/library';
import { getLyrics, removeLyrics, setLyrics } from '@/db/repos/lyrics';
import {
  activeEditIndex,
  type EditLine,
  linesFromLyrics,
  linesFromText,
  nudge,
  stamp,
  syncedCount,
  textOf,
  toLrc,
} from '@/lyrics/editor';
import { cancelGeneration, TranscribeCancelled, transcribeTrack } from '@/lyrics/generate';
import { withSpeechModel } from '@/lyrics/generateFlow';
import { playTracks, seek, skipBy, togglePlay } from '@/player/engine';
import { usePlayer } from '@/player/store';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type as typeScale } from '@/theme/tokens';
import { Button, fmtTime, haptic, IconButton, PressableScale, Txt } from '@/ui/primitives';
import { confirm, SheetHost } from '@/ui/sheets';
import { ToastHost } from '@/ui/ToastHost';

/** People tap a little after the line starts; stamps are moved back by this much. */
const REACTION = 0.2;
const ROW_H = 52;

/** m:ss.d */
const fmtStamp = (t: number) => `${fmtTime(t)}.${Math.floor(t * 10) % 10}`;

export default function LyricsEditor() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const trackId = Number(id);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [track, setTrack] = useState<TrackRow | null>(null);
  const [mode, setMode] = useState<'text' | 'sync'>('text');
  const [text, setText] = useState('');
  const [lines, setLines] = useState<EditLine[]>([]);
  const [next, setNext] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [hasOwn, setHasOwn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [finding, setFinding] = useState(false);
  const list = useRef<FlatList<EditLine>>(null);

  const isCurrent = usePlayer((s) => s.queue[s.index]?.id === trackId);
  const playing = usePlayer((s) => s.playing) && isCurrent;
  const position = usePlayer((s) => (s.queue[s.index]?.id === trackId ? s.position : 0));

  useEffect(() => {
    void (async () => {
      const db = await openDb();
      setTrack(await getTrack(db, trackId));
      const l = await getLyrics(db, trackId);
      setHasOwn(l?.source === 'user');
      if (l) {
        const parsed = linesFromLyrics(l.content);
        setLines(parsed);
        setText(textOf(parsed));
        // Synced lyrics open straight into timing; plain text starts in the text editor.
        if (syncedCount(parsed)) {
          setMode('sync');
          setNext(parsed.findIndex((x) => x.time === null) === -1 ? parsed.length : parsed.findIndex((x) => x.time === null));
        }
      }
    })();
  }, [trackId]);

  const active = activeEditIndex(lines, position + 0.1);
  useEffect(() => {
    const target = Math.min(lines.length - 1, Math.max(0, next < lines.length ? next : active));
    if (target >= 0 && lines.length) list.current?.scrollToIndex({ index: target, viewPosition: 0.35, animated: true });
  }, [next, active, lines.length]);

  const play = () => {
    if (!track) return;
    if (isCurrent) void togglePlay();
    else void playTracks([track], 0, { shuffle: false, context: 'Lyrics editor' });
  };

  const toSync = () => {
    const fresh = linesFromText(text);
    // Keep timings for lines whose text didn't change.
    const merged = fresh.map((l, i) => (lines[i]?.text === l.text ? { ...l, time: lines[i]!.time } : l));
    setLines(merged);
    const firstOpen = merged.findIndex((l) => l.time === null);
    setNext(firstOpen === -1 ? merged.length : firstOpen);
    setMode('sync');
  };

  const toText = () => {
    if (mode === 'sync') setText(textOf(lines));
    setMode('text');
  };

  const tap = () => {
    if (!isCurrent || next >= lines.length) return;
    haptic.tap();
    setLines((ls) => stamp(ls, next, position - REACTION));
    setSelected(null);
    setNext((n) => n + 1);
  };

  const undo = () => {
    if (next <= 0) return;
    const i = next - 1;
    setLines((ls) => ls.map((l, k) => (k === i ? { ...l, time: null } : l)));
    setNext(i);
    const prev = lines[i]?.time;
    if (isCurrent && prev !== null && prev !== undefined) void seek(Math.max(0, prev - 2));
  };

  const content = () => toLrc(mode === 'text' ? linesFromText(text).map((l, i) => ({ ...l, time: lines[i]?.text === l.text ? lines[i]!.time : null })) : lines, {
    title: track?.title,
    artist: track?.artist,
    album: track?.album,
  });

  const save = async () => {
    const lrc = content().trim();
    setSaving(true);
    try {
      const db = await openDb();
      if (lrc) await setLyrics(db, trackId, 'user', lrc);
      else await removeLyrics(db, trackId, 'user');
      bumpLibrary();
      toast(lrc ? (syncedCount(lines) ? 'Synced lyrics saved' : 'Lyrics saved') : 'Lyrics cleared', 'document-text');
      router.back();
    } finally {
      setSaving(false);
    }
  };

  const exportLrc = async () => {
    const lrc = content().trim();
    if (!lrc || !track) return;
    const safe = `${track.artist ? `${track.artist} - ` : ''}${track.title}`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
    const f = new File(Paths.cache, `${safe || 'lyrics'}.lrc`);
    f.create({ overwrite: true, intermediates: true });
    f.write(lrc);
    await Sharing.shareAsync(f.uri, { mimeType: 'text/plain', UTI: 'public.plain-text', dialogTitle: 'Export lyrics' });
  };

  /** Transcribes the song with the speech model and loads the result here to check the timing. */
  const generate = () =>
    withSpeechModel(async () => {
      if (!track) return;
      setFinding(true);
      try {
        const n = await transcribeTrack(track);
        if (!n) {
          toast('No words heard in this song', 'help-circle');
          return;
        }
        const row = await (await openDb()).get<{ content: string }>(
          "SELECT content FROM lyrics WHERE track_id = ? AND source = 'generated'",
          [track.id],
        );
        if (!row) return;
        const parsed = linesFromLyrics(row.content);
        setLines(parsed);
        setText(textOf(parsed));
        setMode('sync');
        setNext(parsed.length);
        toast('Lyrics ready · check the timing', 'document-text');
      } catch (e) {
        if (e instanceof TranscribeCancelled) toast('Stopped', 'stop-circle');
        else toast(userMessage(e, 'Something went wrong. Try again'), 'alert-circle');
      } finally {
        setFinding(false);
      }
    });
  const synced = syncedCount(lines);

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: track?.title ?? 'Lyrics',
          headerLeft: () => <IconButton name="close" label="Cancel" onPress={() => router.back()} />,
          headerRight: () => <Button title="Save" kind="ghost" loading={saving} onPress={() => void save()} />,
        }}
      />
      <View style={[styles.tabs, { backgroundColor: colors.fill }]}>
        {(['text', 'sync'] as const).map((m) => (
          <Pressable
            key={m}
            onPress={() => (m === 'sync' ? toSync() : toText())}
            style={[styles.tab, mode === m && { backgroundColor: colors.elevated }]}
            accessibilityRole="button"
            accessibilityState={{ selected: mode === m }}
          >
            <Ionicons name={m === 'text' ? 'create-outline' : 'timer-outline'} size={16} color={colors.text} />
            <Txt variant="subhead" style={{ fontWeight: '600' }}>
              {m === 'text' ? 'Words' : `Timing${lines.length ? ` · ${synced}/${lines.length}` : ''}`}
            </Txt>
          </Pressable>
        ))}
      </View>

      {mode === 'text' ? (
        <View style={{ flex: 1, padding: layout.gutter, gap: space.md }}>
          <TextInput
            value={text}
            onChangeText={setText}
            multiline
            placeholder="Paste or type the lyrics, one line per row"
            placeholderTextColor={colors.textTertiary}
            textAlignVertical="top"
            style={[typeScale.body, styles.input, { color: colors.text, backgroundColor: colors.fill }]}
            accessibilityLabel="Lyrics text"
          />
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <Button title={finding ? 'Stop' : 'Generate'} kind="secondary" icon={finding ? 'stop-circle-outline' : 'sparkles-outline'} style={{ flex: 1 }} onPress={finding ? cancelGeneration : generate} />
            <Button title="Sync timing" icon="timer-outline" disabled={!text.trim()} style={{ flex: 1 }} onPress={toSync} />
          </View>
          <View style={styles.footerRow}>
            {hasOwn && (
              <Button
                title="Remove my edits"
                kind="ghost"
                onPress={() =>
                  confirm({
                    title: 'Remove your lyrics?',
                    message: 'Imported or embedded lyrics show again.',
                    confirm: 'Remove',
                    destructive: true,
                    onConfirm: async () => {
                      await removeLyrics(await openDb(), trackId, 'user');
                      bumpLibrary();
                      router.back();
                    },
                  })
                }
              />
            )}
            <Button title="Export .lrc" kind="ghost" icon="share-outline" disabled={!text.trim()} onPress={() => void exportLrc()} />
          </View>
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          <FlatList
            ref={list}
            data={lines}
            keyExtractor={(_, i) => String(i)}
            getItemLayout={(_, index) => ({ length: ROW_H, offset: ROW_H * index, index })}
            onScrollToIndexFailed={() => undefined}
            contentContainerStyle={{ paddingVertical: space.lg }}
            renderItem={({ item, index }) => {
              const isNext = index === next;
              const isActive = index === active && playing;
              const isSel = index === selected;
              return (
                <Pressable
                  onPress={() => {
                    setSelected(isSel ? null : index);
                    setNext(index);
                    if (isCurrent && item.time !== null) void seek(Math.max(0, item.time - 1.5));
                  }}
                  style={[
                    styles.line,
                    isNext && { backgroundColor: colors.accentSoft },
                    isSel && { backgroundColor: colors.fill },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.text}${item.time !== null ? `, at ${fmtTime(item.time)}` : ', not synced'}`}
                >
                  <Txt variant="subhead" tone={item.time === null ? 'tertiary' : 'secondary'} style={styles.time}>
                    {item.time === null ? '—:——' : fmtStamp(item.time)}
                  </Txt>
                  <Txt
                    variant="callout"
                    numberOfLines={1}
                    tone={isActive ? 'accent' : 'primary'}
                    style={{ flex: 1, fontWeight: isActive || isNext ? '700' : '500' }}
                  >
                    {item.text}
                  </Txt>
                  {isSel && item.time !== null && (
                    <View style={{ flexDirection: 'row' }}>
                      <IconButton name="remove" size={18} label="Earlier" onPress={() => setLines((ls) => nudge(ls, index, -0.1))} />
                      <IconButton name="add" size={18} label="Later" onPress={() => setLines((ls) => nudge(ls, index, 0.1))} />
                    </View>
                  )}
                </Pressable>
              );
            }}
          />
          <View style={[styles.dock, { backgroundColor: colors.elevated, borderColor: colors.separator, paddingBottom: insets.bottom + space.md }]}>
            <View style={styles.controls}>
              <IconButton name="play-back" label="Back 5 seconds" onPress={() => void skipBy(-5)} disabled={!isCurrent} />
              <IconButton name={playing ? 'pause' : 'play'} size={28} label={playing ? 'Pause' : 'Play'} filled onPress={play} />
              <Txt variant="callout" tone="secondary" style={{ minWidth: 54, textAlign: 'center' }}>
                {fmtTime(position)}
              </Txt>
              <IconButton name="arrow-undo" label="Undo last" onPress={undo} disabled={next <= 0} />
            </View>
            <PressableScale
              onPress={tap}
              disabled={!isCurrent || next >= lines.length}
              scaleTo={0.97}
              style={[styles.tap, { backgroundColor: colors.accent, opacity: !isCurrent || next >= lines.length ? 0.45 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel="Stamp the next line"
            >
              <Txt variant="caption" tone="onAccent" style={{ opacity: 0.8 }}>
                {!isCurrent ? 'PRESS PLAY, THEN TAP AS EACH LINE STARTS' : next >= lines.length ? 'ALL LINES SYNCED' : 'TAP WHEN THIS LINE STARTS'}
              </Txt>
              <Txt variant="headline" tone="onAccent" numberOfLines={1}>
                {lines[next]?.text ?? 'Done — tap a line to adjust it'}
              </Txt>
            </PressableScale>
          </View>
        </View>
      )}
      <SheetHost />
      <ToastHost />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  tabs: {
    flexDirection: 'row',
    margin: layout.gutter,
    marginBottom: 0,
    borderRadius: radius.lg,
    padding: 4,
  },
  tab: {
    flex: 1,
    height: 36,
    borderRadius: radius.md,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: { flex: 1, borderRadius: radius.lg, padding: space.lg, lineHeight: 24 },
  footerRow: { flexDirection: 'row', justifyContent: 'space-between' },
  line: {
    height: ROW_H,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: layout.gutter,
  },
  time: { width: 58, fontVariant: ['tabular-nums'] },
  dock: { borderTopWidth: StyleSheet.hairlineWidth, padding: space.lg, gap: space.md },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around' },
  tap: { borderRadius: radius.xl, paddingVertical: space.lg, paddingHorizontal: space.xl, alignItems: 'center', gap: 4 },
});
