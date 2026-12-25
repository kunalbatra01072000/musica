import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { openDb } from '../db/client';
import {
  type AlbumRow,
  getAlbum,
  getTracksByIds,
  listAlbums,
  moveTracksToAlbum,
  releaseAsSingles,
  undoAlbumMove,
} from '../db/repos/library';
import { coverFromFile } from '../import/singlesArtwork';
import { rankAlbums } from '../lib/albumTargets';
import { refreshQueue } from '../player/engine';
import { bumpLibrary } from '../store/library';
import { toast } from '../store/toast';
import { useTheme } from '../theme/ThemeProvider';
import { layout, radius, space } from '../theme/tokens';
import { Artwork, haptic, plural, Txt } from './primitives';
import { showCustomSheet, showPrompt } from './sheets';

/** Moves songs into an album, with Undo in the confirmation toast. */
export async function moveSongsToAlbum(
  ids: number[],
  target: { albumId: number } | { newTitle: string },
): Promise<void> {
  if (!ids.length) return;
  const db = await openDb();
  const { albumId, previous } = await moveTracksToAlbum(db, ids, target);
  bumpLibrary();
  haptic.success();
  void refreshQueue();
  const album = await getAlbum(db, albumId);
  const name = album?.title ?? 'album';
  toast(
    ids.length > 1 ? `${plural(ids.length, 'song')} moved to ${name}` : `Moved to ${name}`,
    'disc',
    {
      label: 'Undo',
      onPress: () =>
        void (async () => {
          await undoAlbumMove(await openDb(), previous);
          bumpLibrary();
          void refreshQueue();
        })(),
    },
  );
}

/** Takes songs off their albums: each becomes its own single, with Undo in the toast. */
export async function releaseSongsAsSingles(ids: number[]): Promise<void> {
  if (!ids.length) return;
  const db = await openDb();
  const { singles, previous } = await releaseAsSingles(db, ids);
  if (!singles.length) {
    toast(ids.length > 1 ? 'Already singles' : 'Already a single', 'disc');
    return;
  }
  bumpLibrary();
  haptic.success();
  void refreshQueue();
  toast(
    singles.length > 1
      ? `${plural(singles.length, 'song')} released as singles`
      : 'Released as a single',
    'disc',
    {
      label: 'Undo',
      onPress: () =>
        void (async () => {
          await undoAlbumMove(await openDb(), previous);
          bumpLibrary();
          void refreshQueue();
        })(),
    },
  );
  // Singles whose album had no cover take the one in their file.
  let found = 0;
  for (const s of singles)
    if (!s.hasArtwork && (await coverFromFile(s.albumId, s.filePath))) found++;
  if (found) bumpLibrary();
}

export function promptNewAlbum(ids: number[]) {
  showPrompt({
    title: 'New album',
    placeholder: 'Album name',
    confirm: 'Move',
    onSubmit: (name) => void moveSongsToAlbum(ids, { newTitle: name }),
  });
}

/** Searchable album list for moving songs without dragging. */
export async function openMoveToAlbum(ids: number[]) {
  const db = await openDb();
  const [tracks, albums] = await Promise.all([getTracksByIds(db, ids), listAlbums(db, 'title')]);
  const ranked = rankAlbums(albums, tracks);
  // Offered unless every song already is its own single.
  const own = new Set(
    albums.filter((a) => a.releaseType === 'single' && a.trackCount === 1).map((a) => a.id),
  );
  const canRelease = tracks.some((t) => t.albumId === null || !own.has(t.albumId));
  showCustomSheet((close) => (
    <AlbumPicker
      albums={ranked}
      count={ids.length}
      canRelease={canRelease}
      onPick={(target) => {
        close();
        if (target === 'single') void releaseSongsAsSingles(ids);
        else void moveSongsToAlbum(ids, target);
      }}
    />
  ));
}

function AlbumPicker({
  albums,
  count,
  canRelease,
  onPick,
}: {
  albums: AlbumRow[];
  count: number;
  canRelease: boolean;
  onPick: (target: { albumId: number } | { newTitle: string } | 'single') => void;
}) {
  const { colors } = useTheme();
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(60);
  const search = (text: string) => {
    setQuery(text);
    setShown(60);
  };
  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () =>
      q
        ? albums.filter(
            (a) => a.title.toLowerCase().includes(q) || a.albumArtist?.toLowerCase().includes(q),
          )
        : albums,
    [albums, q],
  );
  const exact = matches.some((a) => a.title.toLowerCase() === q);
  return (
    <View style={styles.wrap}>
      <Txt variant="headline" style={styles.title}>
        Move {count > 1 ? plural(count, 'song') : 'song'} to album
      </Txt>
      <View style={[styles.search, { backgroundColor: colors.fill }]}>
        <Ionicons name="search" size={16} color={colors.textTertiary} />
        <TextInput
          value={query}
          onChangeText={search}
          placeholder="Search or name a new album"
          placeholderTextColor={colors.textTertiary}
          style={[styles.input, { color: colors.text }]}
          autoCorrect={false}
          returnKeyType="done"
        />
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }}>
        {!q && canRelease && (
          <Row
            icon="musical-note"
            title={count > 1 ? 'Release as singles' : 'Release as a single'}
            subtitle={
              count > 1 ? 'Each song on its own, not on an album' : 'On its own, not on an album'
            }
            onPress={() => onPick('single')}
          />
        )}
        {!!q && !exact && (
          <Row
            icon="add"
            title={`New album “${query.trim()}”`}
            onPress={() => onPick({ newTitle: query.trim() })}
          />
        )}
        {matches.slice(0, shown).map((a) => (
          <Row
            key={a.id}
            album={a}
            title={a.title}
            subtitle={a.albumArtist}
            onPress={() => onPick({ albumId: a.id })}
          />
        ))}
        {matches.length > shown && (
          <Pressable onPress={() => setShown((n) => n + 100)} style={styles.more}>
            <Txt variant="callout" tone="accent">
              Show more
            </Txt>
          </Pressable>
        )}
        {!matches.length && !q && (
          <Txt variant="callout" tone="secondary" style={styles.more}>
            No other albums yet — type a name to create one.
          </Txt>
        )}
      </ScrollView>
    </View>
  );
}

function Row({
  album,
  icon,
  title,
  subtitle,
  onPress,
}: {
  album?: AlbumRow;
  icon?: 'add' | 'musical-note';
  title: string;
  subtitle?: string | null;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
      accessibilityRole="button"
      accessibilityLabel={title}
    >
      {album ? (
        <Artwork uri={album.artwork} size={44} seed={album.title} icon="disc" />
      ) : (
        <View style={[styles.addIcon, { backgroundColor: colors.accentSoft }]}>
          <Ionicons name={icon ?? 'add'} size={22} color={colors.accent} />
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
          {title}
        </Txt>
        {!!subtitle && (
          <Txt variant="subhead" tone="secondary" numberOfLines={1}>
            {subtitle}
          </Txt>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingBottom: space.sm, maxHeight: 560 },
  title: { paddingHorizontal: layout.gutter, paddingBottom: space.md },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: layout.gutter,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    height: 40,
  },
  input: { flex: 1, fontSize: 16, paddingVertical: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    paddingVertical: space.sm,
  },
  addIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  more: { padding: layout.gutter, textAlign: 'center', alignItems: 'center' },
});
