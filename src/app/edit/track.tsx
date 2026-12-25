import * as ImagePicker from 'expo-image-picker';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';

import { openDb } from '@/db/client';
import {
  getTracksByIds,
  resetTracks,
  setTrackArtwork,
  trackGenres,
  type TrackPatch,
  type TrackRow,
  updateTracks,
} from '@/db/repos/library';
import { getLyrics, removeAllLyrics } from '@/db/repos/lyrics';
import { WITH_LYRICS, useQuery } from '@/hooks/useQuery';
import { storeArtwork } from '@/lib/device';
import { gcArtwork } from '@/lib/maintenance';
import { generateLyricsFlow } from '@/lyrics/generateFlow';
import { refreshQueue } from '@/player/engine';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { layout, radius, space } from '@/theme/tokens';
import { Field, FieldRow } from '@/ui/Field';
import { Artwork, Button, Card, IconButton, plural, PressableScale, Txt } from '@/ui/primitives';
import { confirm, SheetHost } from '@/ui/sheets';
import { ToastHost } from '@/ui/ToastHost';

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
  const [saving, setSaving] = useState(false);
  const [artwork, setArtwork] = useState<string | null>(null);
  const [ownArt, setOwnArt] = useState(false);
  const [artBusy, setArtBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const db = await openDb();
      const rows = await getTracksByIds(db, ids);
      setTracks(rows);
      setArtwork(same(rows.map((r) => r.artwork)) ?? null);
      setOwnArt(rows.some((r) => r.ownArtwork));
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
    })();
  }, [ids, bulk]);

  const { data: lyricsRow } = useQuery((db) => (bulk || !ids[0] ? Promise.resolve(null) : getLyrics(db, ids[0])), [ids[0], bulk], { on: WITH_LYRICS });
  const lyrics = !lyricsRow ? 'none' : lyricsRow.synced ? 'synced' : 'plain';

  const set = (k: keyof Form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const changed = (k: keyof Form) => form[k] !== initial[k];

  const artworkChanged = async (db: Awaited<ReturnType<typeof openDb>>) => {
    const rows = await getTracksByIds(db, ids);
    setArtwork(same(rows.map((r) => r.artwork)) ?? null);
    setOwnArt(rows.some((r) => r.ownArtwork));
    bumpLibrary();
    void refreshQueue();
    void gcArtwork(db);
  };

  const pickArtwork = async () => {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 1,
    });
    if (res.canceled || !res.assets[0]) return;
    setArtBusy(true);
    try {
      const db = await openDb();
      const art = await storeArtwork({ uri: res.assets[0].uri });
      await setTrackArtwork(db, ids, art.path, art.palette);
      await artworkChanged(db);
    } catch {
      toast("Couldn't use that image", 'alert-circle');
    } finally {
      setArtBusy(false);
    }
  };

  const revertToAlbumArtwork = async () => {
    const db = await openDb();
    await setTrackArtwork(db, ids, null, null);
    await artworkChanged(db);
  };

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
      message: 'Restores the tags read from the file. Genres and moods you picked go back to automatic.',
      confirm: 'Reset',
      destructive: true,
      onConfirm: async () => {
        const db = await openDb();
        await resetTracks(db, ids);
        void gcArtwork(db);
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
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="automatic"
      >
        {first && (
          <View style={styles.head}>
            <PressableScale
              onPress={() => void pickArtwork()}
              accessibilityLabel={bulk ? 'Change artwork for these songs' : 'Change song artwork'}
            >
              <Artwork
                uri={artwork}
                size={96}
                seed={first.album ?? first.title}
                rounded={radius.lg}
              />
              <View style={styles.badge}>
                <Txt variant="subhead" tone="white" style={{ fontWeight: '700', fontSize: 12 }}>
                  {artBusy ? 'Savingâ€¦' : 'Change'}
                </Txt>
              </View>
            </PressableScale>
            <View style={{ flex: 1, gap: space.xs }}>
              {bulk ? (
                <Txt variant="headline">{plural(ids.length, 'song')}</Txt>
              ) : (
                <>
                  <Txt variant="headline" numberOfLines={2}>
                    {first.title}
                  </Txt>
                  <Txt variant="subhead" tone="secondary">
                    {first.format.toUpperCase()}
                    {first.bitrate ? ` Â· ${first.bitrate} kbps` : ''}
                  </Txt>
                </>
              )}
              {ownArt && (
                <Button
                  title="Use album artwork"
                  kind="ghost"
                  icon="disc-outline"
                  onPress={() => void revertToAlbumArtwork()}
                  style={{ alignSelf: 'flex-start', paddingHorizontal: 0 }}
                />
              )}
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
            <View style={styles.lyricsHead}>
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
                    await removeAllLyrics(db, first.id);
                    bumpLibrary();
                  }}
                />
              )}
            </View>
            <View style={styles.lyricsActions}>
              <Button
                title={lyrics === 'none' ? 'Get lyrics' : 'Regenerate'}
                icon="sparkles-outline"
                kind={lyrics === 'none' ? 'primary' : 'secondary'}
                style={{ flex: 1 }}
                onPress={() => void generateLyricsFlow(first)}
              />
              <Button
                title={lyrics === 'none' ? 'Write' : 'Edit'}
                icon="create-outline"
                kind="secondary"
                style={{ flex: 1 }}
                onPress={() => router.push(`/lyrics/${first.id}`)}
              />
            </View>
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
      <ToastHost />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  body: { padding: layout.gutter, gap: space.lg, paddingBottom: 60 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.lg, marginBottom: space.xs },
  badge: {
    position: 'absolute',
    bottom: 6,
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radius.full,
  },
  lyrics: { gap: space.md, padding: space.lg },
  lyricsHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  lyricsActions: { flexDirection: 'row', gap: space.sm },
});
