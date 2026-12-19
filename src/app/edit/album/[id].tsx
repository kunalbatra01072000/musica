import * as ImagePicker from 'expo-image-picker';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';

import { openDb } from '@/db/client';
import { getAlbum, resetAlbum, setAlbumArtwork, updateAlbum } from '@/db/repos/library';
import { storeArtwork } from '@/lib/device';
import { gcArtwork } from '@/lib/maintenance';
import { openArtworkSearch } from '@/online/ArtworkSearch';
import { refreshQueue } from '@/player/engine';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { layout, radius, space } from '@/theme/tokens';
import { Field } from '@/ui/Field';
import { Artwork, Button, IconButton, PressableScale, Txt } from '@/ui/primitives';
import { confirm, SheetHost } from '@/ui/sheets';

export default function EditAlbum() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const albumId = Number(id);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [year, setYear] = useState('');
  const [artwork, setArtwork] = useState<string | null>(null);
  const [initial, setInitial] = useState({ title: '', artist: '', year: '' });
  const [saving, setSaving] = useState(false);
  const [artBusy, setArtBusy] = useState(false);

  useEffect(() => {
    void openDb()
      .then((db) => getAlbum(db, albumId))
      .then((a) => {
        if (!a) return;
        const i = {
          title: a.title,
          artist: a.albumArtist ?? '',
          year: a.year ? String(a.year) : '',
        };
        setInitial(i);
        setTitle(i.title);
        setArtist(i.artist);
        setYear(i.year);
        setArtwork(a.artwork);
      });
  }, [albumId]);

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
      await setAlbumArtwork(db, albumId, art.path, art.palette);
      setArtwork(art.path);
      bumpLibrary();
      void refreshQueue();
      void gcArtwork(db);
    } catch {
      toast("Couldn't use that image", 'alert-circle');
    } finally {
      setArtBusy(false);
    }
  };

  const save = async () => {
    const patch: { title?: string; albumArtist?: string; year?: number | null } = {};
    if (title !== initial.title && title.trim()) patch.title = title;
    if (artist !== initial.artist && artist.trim()) patch.albumArtist = artist;
    if (year !== initial.year) {
      const n = parseInt(year, 10);
      patch.year = Number.isFinite(n) ? n : null;
    }
    if (!Object.keys(patch).length) return router.back();
    setSaving(true);
    try {
      const target = await updateAlbum(await openDb(), albumId, patch);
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
      message: 'Restores the original title, artist, year and artwork.',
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
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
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
        />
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
});
