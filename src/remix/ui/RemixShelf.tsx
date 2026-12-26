import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { evolutionArtists, listRemixTracks } from '../../db/repos/remix';
import { useQuery } from '../../hooks/useQuery';
import { layout, radius, space } from '../../theme/tokens';
import { Artwork, PressableScale, SectionHeader, Txt } from '../../ui/primitives';
import { remixAvailable } from '../job';
import { parseRecipe, remixLabel } from '../labels';
import { startRemix } from '../start';
import { weekLabel, weeklyStatus } from '../week';

/** Home: make a remix, your remixes, and artists whose evolution could be a remix. */
export function RemixShelf({ tile }: { tile: number }) {
  const { data } = useQuery(async (db) => {
    const [mine, artists, week] = await Promise.all([
      listRemixTracks(db, 12),
      evolutionArtists(db, 10),
      weeklyStatus(db),
    ]);
    return { mine, artists, week, weekOf: weekLabel(Date.now()) };
  });
  if (!remixAvailable() || !data) return null;
  return (
    <>
      <SectionHeader title="Remixes" />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
      >
        <PressableScale style={{ width: tile, gap: 6 }} onPress={() => router.push('/remix/new')}>
          <LinearGradient
            colors={['#7F5AF0', '#2CB67D']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={[styles.newCard, { width: tile, height: tile }]}
          >
            <Ionicons name="color-wand" size={36} color="#fff" />
            <Txt variant="callout" tone="white" style={{ fontWeight: '700', textAlign: 'center' }}>
              New remix
            </Txt>
          </LinearGradient>
          <Txt variant="subhead" tone="secondary" numberOfLines={2}>
            Pick songs, musica mixes them
          </Txt>
        </PressableScale>
        {data.week.due && (
          <PressableScale
            style={{ width: tile, gap: 6 }}
            onPress={() => void startRemix({ kind: 'mix', recipe: { mode: 'weekly' } })}
            accessibilityLabel="Make your week in a mix"
          >
            <LinearGradient
              colors={['#2CB67D', '#1F6FEB']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={[styles.newCard, { width: tile, height: tile }]}
            >
              <Ionicons name="calendar" size={34} color="#fff" />
              <Txt
                variant="callout"
                tone="white"
                style={{ fontWeight: '700', textAlign: 'center' }}
              >
                Your week{'\n'}in a mix
              </Txt>
            </LinearGradient>
            <Txt variant="subhead" tone="secondary" numberOfLines={2}>
              {data.week.songs} songs you played most · {data.weekOf}
            </Txt>
          </PressableScale>
        )}
        {data.mine.map((t) => (
          <PressableScale
            key={t.id}
            style={{ width: tile, gap: 6 }}
            onPress={() => router.push(`/remix/${t.id}`)}
          >
            <Artwork uri={t.artwork} size={tile} seed={t.title} rounded={radius.lg} />
            <View>
              <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
                {t.title}
              </Txt>
              <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                {remixLabel(t.kind, parseRecipe(t.recipe))}
              </Txt>
            </View>
          </PressableScale>
        ))}
      </ScrollView>

      {data.artists.length > 0 && (
        <>
          <SectionHeader title="Evolution remixes" />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.lg }}
          >
            {data.artists.map((a) => (
              <PressableScale
                key={a.id}
                style={{ width: tile * 0.8, alignItems: 'center', gap: 6 }}
                onPress={() =>
                  a.remixTrackId
                    ? router.push(`/remix/${a.remixTrackId}`)
                    : router.push({ pathname: '/remix/new', params: { artist: String(a.id) } })
                }
              >
                <View>
                  <Artwork
                    uri={a.artwork}
                    size={tile * 0.8}
                    seed={a.name}
                    rounded={tile * 0.4}
                    icon="person"
                  />
                  <View style={styles.badge}>
                    <Ionicons
                      name={a.remixTrackId ? 'play' : 'color-wand'}
                      size={14}
                      color="#fff"
                    />
                  </View>
                </View>
                <Txt
                  variant="callout"
                  numberOfLines={1}
                  style={{ fontWeight: '600', textAlign: 'center' }}
                >
                  {a.name}
                </Txt>
                <Txt variant="caption" tone="secondary" numberOfLines={1}>
                  {a.first}–{a.last}
                </Txt>
              </PressableScale>
            ))}
          </ScrollView>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  newCard: {
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  badge: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#7F5AF0',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.9)',
  },
});
