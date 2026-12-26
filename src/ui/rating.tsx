import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, View } from 'react-native';

import { openDb } from '../db/client';
import { setRating } from '../db/repos/library';
import { refreshQueue } from '../player/engine';
import { bumpLibrary } from '../store/library';
import { toast } from '../store/toast';
import { useTheme } from '../theme/ThemeProvider';
import { space } from '../theme/tokens';
import { haptic, PressableScale, Txt } from './primitives';
import { showCustomSheet } from './sheets';

/** "★★★☆☆", or "Not rated". */
export const ratingLabel = (rating: number) =>
  rating > 0 ? '★'.repeat(rating) + '☆'.repeat(5 - rating) : 'Not rated';

/** Tapping the star that's already set clears the rating. */
export const nextRating = (current: number, tapped: number) => (tapped === current ? 0 : tapped);

export async function rateTracks(ids: number[], rating: number) {
  await setRating(await openDb(), ids, rating);
  bumpLibrary();
  void refreshQueue();
  toast(
    rating
      ? `Rated ${rating} star${rating === 1 ? '' : 's'}${ids.length > 1 ? ` · ${ids.length} songs` : ''}`
      : 'Rating cleared',
    rating ? 'star' : 'star-outline',
  );
}

/** A sheet with five stars to rate one or more songs. */
export function openRatingSheet(ids: number[], current: number, title: string) {
  haptic.impact();
  showCustomSheet((close) => (
    <RatingSheet
      title={title}
      current={current}
      onRate={(n) => {
        close();
        void rateTracks(ids, nextRating(current, n));
      }}
    />
  ));
}

function RatingSheet({
  title,
  current,
  onRate,
}: {
  title: string;
  current: number;
  onRate: (n: number) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.sheet}>
      <Txt variant="headline" numberOfLines={1}>
        Rate {title}
      </Txt>
      <View style={styles.stars} accessibilityRole="adjustable">
        {[1, 2, 3, 4, 5].map((n) => (
          <PressableScale
            key={n}
            onPress={() => onRate(n)}
            hapticOnPress
            scaleTo={0.85}
            accessibilityRole="button"
            accessibilityLabel={`${n} star${n === 1 ? '' : 's'}`}
            accessibilityState={{ selected: n === current }}
            style={styles.star}
          >
            <Ionicons
              name={n <= current ? 'star' : 'star-outline'}
              size={38}
              color={n <= current ? '#F5B000' : colors.textTertiary}
            />
          </PressableScale>
        ))}
      </View>
      <Txt variant="caption" tone="secondary" style={{ textAlign: 'center' }}>
        {current
          ? 'Tap the same star again to clear it. Smart playlists can use ratings.'
          : 'Smart playlists can use ratings (e.g. Rating is at least 4).'}
      </Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: space.lg, paddingHorizontal: space.xl, paddingBottom: space.md },
  stars: { flexDirection: 'row', justifyContent: 'center', gap: space.sm },
  star: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
});
