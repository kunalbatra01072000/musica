import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { refreshQueue } from '../player/engine';
import { bumpLibrary } from '../store/library';
import { toast } from '../store/toast';
import { useTheme } from '../theme/ThemeProvider';
import { radius, space } from '../theme/tokens';
import { haptic, Txt } from '../ui/primitives';
import { showCustomSheet } from '../ui/sheets';
import { applyArtwork, ensureOnline } from './apply';
import { type ArtCandidate, findArtwork } from './artwork';

interface AlbumRef {
  id: number;
  title: string;
  albumArtist: string | null;
}

/** Opens a sheet with cover candidates from the internet; tapping one applies it. */
export async function openArtworkSearch(album: AlbumRef, onApplied?: (path?: string) => void) {
  if (!(await ensureOnline())) return;
  showCustomSheet((close) => <Results album={album} close={close} onApplied={onApplied} />);
}

function Results({ album, close, onApplied }: { album: AlbumRef; close: () => void; onApplied?: () => void }) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const [items, setItems] = useState<ArtCandidate[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const size = (width - space.lg * 2 - space.md * 2) / 3;

  useEffect(() => {
    let alive = true;
    findArtwork({ title: album.title, artist: album.albumArtist })
      .then((r) => {
        if (alive) setItems(r);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
        setItems([]);
      });
    return () => {
      alive = false;
    };
  }, [album.title, album.albumArtist]);

  const pick = async (c: ArtCandidate) => {
    haptic.tap();
    setBusy(c.url);
    try {
      await applyArtwork(album.id, c);
      bumpLibrary();
      void refreshQueue();
      toast('Artwork updated', 'image');
      onApplied?.();
      close();
    } catch {
      toast("Couldn't download that cover", 'alert-circle');
      setBusy(null);
    }
  };

  return (
    <View style={{ paddingHorizontal: space.lg, gap: space.md, paddingBottom: space.md }}>
      <View>
        <Txt variant="headline">Find artwork</Txt>
        <Txt variant="subhead" tone="secondary" numberOfLines={1}>
          {[album.title, album.albumArtist].filter(Boolean).join(' · ')}
        </Txt>
      </View>
      {!items && (
        <View style={styles.center}>
          <ActivityIndicator color={colors.accent} />
        </View>
      )}
      {items && !items.length && (
        <View style={styles.center}>
          <Txt variant="callout" tone="secondary">
            {failed ? 'No connection' : 'No covers found'}
          </Txt>
        </View>
      )}
      {!!items?.length && (
        <View style={styles.grid}>
          {items.map((c) => (
            <Pressable
              key={c.url}
              onPress={() => void pick(c)}
              disabled={!!busy}
              style={({ pressed }) => [{ width: size, gap: 4, opacity: pressed ? 0.7 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel={`${c.title} by ${c.artist}, from ${c.source}`}
            >
              <View style={{ width: size, height: size, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.fill }}>
                <Image source={{ uri: c.thumb }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} />
                {busy === c.url && (
                  <View style={[StyleSheet.absoluteFill, styles.busy]}>
                    <ActivityIndicator color="#fff" />
                  </View>
                )}
              </View>
              <Txt variant="caption" tone="secondary" numberOfLines={1} style={{ letterSpacing: 0 }}>
                {c.source}
              </Txt>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { height: 140, alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  busy: { backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
});
