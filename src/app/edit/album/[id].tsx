import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Switch, View } from 'react-native';

import { openDb } from '@/db/client';
import {
  albumTracks,
  getAlbum,
  reorderAlbumTracks,
  resetAlbum,
  setAlbumArtwork,
  type TrackRow,
  updateAlbum,
} from '@/db/repos/library';
import { gcArtwork } from '@/lib/maintenance';
import { openArtworkSearch } from '@/online/ArtworkSearch';
import { moveAlbumSong } from '@/lib/albumOrder';
import { refreshQueue } from '@/player/engine';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { pickArtworkImage } from '@/ui/artworkPicker';
import { Field } from '@/ui/Field';
import { Artwork, Button, IconButton, PressableScale, Txt } from '@/ui/primitives';
import { ReorderableList } from '@/ui/Reorderable';
import { confirm, SheetHost } from '@/ui/sheets';
import { ToastHost } from '@/ui/ToastHost';

const ROW = 56;

export default function EditAlbum() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const albumId = Number(id);
  const { colors } = useTheme();
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [year, setYear] = useState('');
  const [artwork, setArtwork] = useState<string | null>(null);
  const [single, setSingle] = useState(false);
  const [initial, setInitial] = useState({ title: '', artist: '', year: '', single: false });
  const [songs, setSongs] = useState<TrackRow[]>([]);
  const [initialOrder, setInitialOrder] = useState('');
  const [saving, setSaving] = useState(false);
  const [artBusy, setArtBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const db = await openDb();
      const [a, tracks] = await Promise.all([getAlbum(db, albumId), albumTracks(db, albumId)]);
      if (!a) return;
      const i = {
        title: a.title,
        artist: a.albumArtist ?? '',
        year: a.year ? String(a.year) : '',
        single: a.releaseType !== 'album',
      };
      setInitial(i);
      setTitle(i.title);
      setArtist(i.artist);
      setYear(i.year);
      setSingle(i.single);
      setArtwork(a.artwork);
      setSongs(tracks);
      setInitialOrder(tracks.map((t) => t.id).join(','));
    })();
  }, [albumId]);

  const pickArtwork = async () => {
    setArtBusy(true);
    try {
      const art = await pickArtworkImage();
      if (!art) return;
      const db = await openDb();
      await setAlbumArtwork(db, albumId, art.path, art.palette);
      setArtwork(art.path);
      bumpLibrary();
      void refreshQueue();
      void gcArtwork(db);
    } finally {
      setArtBusy(false);
    }
  };

  const orderChanged = songs.map((t) => t.id).join(',') !== initialOrder;

  const save = async () => {
    const patch: { title?: string; albumArtist?: string; year?: number | null; single?: boolean } =
      {};
    if (title !== initial.title && title.trim()) patch.title = title;
    if (artist !== initial.artist && artist.trim()) patch.albumArtist = artist;
    if (year !== initial.year) {
      const n = parseInt(year, 10);
      patch.year = Number.isFinite(n) ? n : null;
    }
    if (single !== initial.single) patch.single = single;
    if (!Object.keys(patch).length && !orderChanged) return router.back();
    setSaving(true);
    try {
      const db = await openDb();
      if (orderChanged)
        await reorderAlbumTracks(
          db,
          songs.map((t) => ({ id: t.id, discNo: t.discNo })),
        );
      const target = Object.keys(patch).length ? await updateAlbum(db, albumId, patch) : albumId;
      bumpLibrary();
      await refreshQueue();
      toast(target !== albumId ? 'Merged with existing album' : 'Saved', 'checkmark-circle');
      router.back();
      if (target !== albumId) router.replace(`/album/${target}`);
    } finally {
      setSaving(false);
    }
  };

  const reset = () =>
    confirm({
      title: 'Reset album?',
      message: 'Restores the original title, artist, year, artwork and song order.',
      confirm: 'Reset',
      destructive: true,
      onConfirm: async () => {
        const db = await openDb();
        const target = await resetAlbum(db, albumId);
        bumpLibrary();
        await refreshQueue();
        void gcArtwork(db);
        toast('Reset to original', 'refresh');
        router.back();
        if (target !== albumId) router.replace(`/album/${target}`);
      },
    });

  const header = (
    <View style={styles.body}>
      <PressableScale
        onPress={() => void pickArtwork()}
        style={styles.art}
        accessibilityLabel="Change artwork"
      >
        <Artwork uri={artwork} size={180} seed={title} rounded={radius.xl} icon="disc" />
        <View style={styles.badge}>
          <Txt variant="subhead" tone="white" style={{ fontWeight: '700' }}>
            {artBusy ? 'Saving…' : 'Change'}
          </Txt>
        </View>
      </PressableScale>
      <Field label="Title" value={title} onChangeText={setTitle} />
      <Field label="Album artist" value={artist} onChangeText={setArtist} />
      <Field label="Year" value={year} onChangeText={setYear} keyboardType="number-pad" />
      <View style={styles.switchRow}>
        <View style={{ flex: 1 }}>
          <Txt variant="callout" style={{ fontWeight: '600' }}>
            Single or EP
          </Txt>
          <Txt variant="subhead" tone="secondary">
            Released on its own, not on an album. Listed under Singles & EPs.
          </Txt>
        </View>
        <Switch
          value={single}
          onValueChange={setSingle}
          trackColor={{ true: colors.accent }}
          accessibilityLabel="Single or EP"
        />
      </View>
      <Button
        title="Find artwork online"
        kind="secondary"
        icon="cloud-download-outline"
        onPress={() =>
          void openArtworkSearch(
            { id: albumId, title: title || initial.title, albumArtist: artist || initial.artist || null },
            () => {
              void openDb()
                .then((db) => getAlbum(db, albumId))
                .then((a) => setArtwork(a?.artwork ?? null));
            },
          )
        }
      />      {songs.length > 1 && (
        <View style={styles.sectionHead}>
          <Txt variant="headline">Song order</Txt>
          <Txt variant="subhead" tone="secondary">
            Drag ≡ to reorder
          </Txt>
        </View>
      )}
    </View>
  );

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1 }}
    >
      <Stack.Screen
        options={{
          headerRight: () => (
            <Button title="Save" kind="ghost" loading={saving} onPress={() => void save()} />
          ),
          headerLeft: () => (
            <IconButton name="close" label="Cancel" onPress={() => router.back()} />
          ),
        }}
      />
      <ReorderableList
        items={songs.length > 1 ? songs : []}
        keyOf={(t) => String(t.id)}
        rowHeight={ROW}
        handleColor={colors.textTertiary}
        rowColor={colors.elevated}
        header={header}
        contentStyle={{ paddingBottom: 60 }}
        onReorder={(from, to) => setSongs(moveAlbumSong(songs, from, to))}
        renderItem={(t, i) => (
          <View style={styles.row}>
            <Txt variant="callout" tone="tertiary" style={styles.num}>
              {i + 1}
            </Txt>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
                {t.title}
              </Txt>
              {!!t.artist && t.artist !== artist && (
                <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                  {t.artist}
                </Txt>
              )}
            </View>
          </View>
        )}
        footer={
          <View style={{ paddingHorizontal: layout.gutter }}>
            <Button
              title="Reset to original"
              kind="ghost"
              icon="refresh"
              onPress={reset}
              style={{ marginTop: space.lg }}
            />
          </View>
        }
      />
      <SheetHost />
      <ToastHost />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  body: { padding: layout.gutter, gap: space.lg },
  art: { alignSelf: 'center', marginVertical: space.md },
  badge: {
    position: 'absolute',
    bottom: 10,
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: radius.full,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginTop: space.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingLeft: layout.gutter,
    height: ROW,
  },
  num: { width: 24, textAlign: 'right' },
});
