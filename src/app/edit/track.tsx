import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';

import { openDb } from '@/db/client';
import {
  getTracksByIds,
  resetTracks,
  trackGenres,
  type TrackPatch,
  type TrackRow,
  updateTracks,
} from '@/db/repos/library';
import { getLyrics, removeLyrics } from '@/db/repos/lyrics';
import { attachLyrics } from '@/import/sources';
import { refreshQueue } from '@/player/engine';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { layout, space } from '@/theme/tokens';
import { Field, FieldRow } from '@/ui/Field';
import { Artwork, Button, Card, IconButton, plural, Txt } from '@/ui/primitives';
import { confirm, SheetHost } from '@/ui/sheets';

type Form = Record<
  | 'title'
  | 'artist'
  | 'album'
  | 'albumArtist'
  | 'genres'
  | 'trackNo'
  | 'discNo'
  | 'year'
  | 'composer',
  string
>;
const EMPTY: Form = {
  title: '',
  artist: '',
  album: '',
  albumArtist: '',
  genres: '',
  trackNo: '',
  discNo: '',
  year: '',
  composer: '',
};

const same = <T,>(xs: T[]): T | undefined =>
  xs.length && xs.every((x) => x === xs[0]) ? xs[0] : undefined;
const num = (s: string) => {
  const n = parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export default function EditTrack() {
  const { ids: raw } = useLocalSearchParams<{ ids: string }>();
  const ids = useMemo(() => (raw ?? '').split(',').map(Number).filter(Boolean), [raw]);
  const bulk = ids.length > 1;
  const [tracks, setTracks] = useState<TrackRow[]>([]);
  const [initial, setInitial] = useState<Form>(EMPTY);
  const [form, setForm] = useState<Form>(EMPTY);
  const [lyrics, setLyrics] = useState<'synced' | 'plain' | 'none'>('none');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      const db = await openDb();
      const rows = await getTracksByIds(db, ids);
      setTracks(rows);
      const genreLists = await Promise.all(
        rows.map((r) => trackGenres(db, r.id).then((g) => g.map((x) => x.name).join(', '))),
      );
      const pick = (f: (t: TrackRow) => unknown) => {
        const v = same(rows.map(f));
        return v === undefined || v === null ? '' : String(v);
      };
      const f: Form = {
        title: bulk ? '' : pick((t) => t.title),
        artist: pick((t) => t.artist),
        album: pick((t) => t.album),
        albumArtist: pick((t) => t.albumArtist),
        genres: same(genreLists) ?? '',
        trackNo: bulk ? '' : pick((t) => t.trackNo),
        discNo: pick((t) => t.discNo),
        year: pick((t) => t.year),
        composer: pick((t) => t.composer),
      };
      setInitial(f);
      setForm(f);
      if (!bulk && rows[0]) {
        const l = await getLyrics(db, rows[0].id);
        setLyrics(!l ? 'none' : l.synced ? 'synced' : 'plain');
      }
    })();
  }, [ids, bulk]);

  const set = (k: keyof Form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const changed = (k: keyof Form) => form[k] !== initial[k];

  const save = async () => {
    const patch: TrackPatch = {};
    if (changed('title') && form.title.trim()) patch.title = form.title;
    if (changed('artist')) patch.artist = form.artist;
    if (changed('album')) patch.album = form.album;
    if (changed('albumArtist')) patch.albumArtist = form.albumArtist;
    if (changed('trackNo')) patch.trackNo = num(form.trackNo);
    if (changed('discNo')) patch.discNo = num(form.discNo);
    if (changed('year')) patch.year = num(form.year);
    if (changed('composer')) patch.composer = form.composer;
    if (changed('genres'))
      patch.genres = form.genres
        .split(/[,;]/)
        .map((g) => g.trim())
        .filter(Boolean);
    if (!Object.keys(patch).length) return router.back();
    setSaving(true);
    try {
      await updateTracks(await openDb(), ids, patch);
      bumpLibrary();
      await refreshQueue();
      toast(bulk ? `Updated ${ids.length} songs` : 'Saved', 'checkmark-circle');
      router.back();
    } finally {
      setSaving(false);
    }
  };

  const reset = () =>
    confirm({
      title: 'Reset to original?',
      message: 'Restores the tags read from the file.',
      confirm: 'Reset',
      destructive: true,
      onConfirm: async () => {
        await resetTracks(await openDb(), ids);
        bumpLibrary();
        await refreshQueue();
        toast('Reset to original', 'refresh');
        router.back();
      },
    });

  const placeholder = bulk ? 'Keep' : '';
  const first = tracks[0];

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1 }}
    >
      <Stack.Screen
        options={{
          title: bulk ? plural(ids.length, 'song') : 'Edit info',
          headerRight: () => (
            <Button title="Save" kind="ghost" loading={saving} onPress={() => void save()} />
          ),
          headerLeft: () => (
            <IconButton name="close" label="Cancel" onPress={() => router.back()} />
          ),
        }}
      />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {first && !bulk && (
          <View style={styles.head}>
            <Artwork uri={first.artwork} size={64} seed={first.album ?? first.title} />
            <View style={{ flex: 1 }}>
              <Txt variant="headline" numberOfLines={1}>
                {first.title}
              </Txt>
              <Txt variant="subhead" tone="secondary">
                {first.format.toUpperCase()}
                {first.bitrate ? ` · ${first.bitrate} kbps` : ''}
              </Txt>
            </View>
          </View>
        )}
        {!bulk && <Field label="Title" value={form.title} onChangeText={set('title')} />}
        <Field
          label="Artist"
          value={form.artist}
          onChangeText={set('artist')}
          placeholder={placeholder}
        />
        <Field
          label="Album"
          value={form.album}
          onChangeText={set('album')}
          placeholder={placeholder}
        />
        <Field
          label="Album artist"
          value={form.albumArtist}
          onChangeText={set('albumArtist')}
          placeholder={placeholder}
        />
        <Field
          label="Genres"
          value={form.genres}
          onChangeText={set('genres')}
          placeholder={bulk ? 'Keep' : 'Rock, Indie'}
        />
        <FieldRow>
          {!bulk && (
            <Field
              label="Track"
              value={form.trackNo}
              onChangeText={set('trackNo')}
              keyboardType="number-pad"
            />
          )}
          <Field
            label="Disc"
            value={form.discNo}
            onChangeText={set('discNo')}
            keyboardType="number-pad"
            placeholder={placeholder}
          />
          <Field
            label="Year"
            value={form.year}
            onChangeText={set('year')}
            keyboardType="number-pad"
            placeholder={placeholder}
          />
        </FieldRow>
        <Field
          label="Composer"
          value={form.composer}
          onChangeText={set('composer')}
          placeholder={placeholder}
        />

        {!bulk && first && (
          <Card style={styles.lyrics}>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" style={{ fontWeight: '600' }}>
                Lyrics
              </Txt>
              <Txt variant="subhead" tone="secondary">
                {lyrics === 'synced' ? 'Synced' : lyrics === 'plain' ? 'Plain text' : 'None'}
              </Txt>
            </View>
            {lyrics !== 'none' && (
              <Button
                title="Remove"
                kind="ghost"
                onPress={async () => {
                  const db = await openDb();
                  await removeLyrics(db, first.id, 'lrc');
                  await removeLyrics(db, first.id, 'embedded');
                  setLyrics('none');
                  bumpLibrary();
                }}
              />
            )}
            <Button
              title={lyrics === 'none' ? 'Add' : 'Replace'}
              kind="secondary"
              onPress={async () => {
                if (await attachLyrics(first.id)) {
                  const l = await getLyrics(await openDb(), first.id);
                  setLyrics(!l ? 'none' : l.synced ? 'synced' : 'plain');
                }
              }}
            />
          </Card>
        )}

        <Button
          title="Reset to original"
          kind="ghost"
          icon="refresh"
          onPress={reset}
          style={{ marginTop: space.md }}
        />
      </ScrollView>
      <SheetHost />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  body: { padding: layout.gutter, gap: space.lg, paddingBottom: 60 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.xs },
  lyrics: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.lg },
});
