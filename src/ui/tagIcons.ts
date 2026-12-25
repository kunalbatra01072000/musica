import type { IconName } from './primitives';

/** Genre name fragments (lowercase) → icon, first match wins; other genres get the fallback. */
const GENRE_ICONS: [string[], IconName][] = [
  [['audiobook', 'podcast', 'spoken', 'speech', 'comedy'], 'chatbubbles'],
  [['christmas', 'holiday'], 'snow'],
  [['soundtrack', 'score', 'film', 'bollywood', 'filmi', 'musical', 'show tune'], 'film'],
  [['metal', 'punk', 'hardcore', 'grunge', 'emo'], 'skull'],
  [['hip hop', 'hip-hop', 'rap', 'trap', 'drill', 'grime'], 'mic'],
  [['lo-fi', 'lofi', 'ambient', 'chill', 'downtempo', 'new age', 'sleep'], 'moon'],
  [
    ['edm', 'house', 'techno', 'trance', 'dubstep', 'drum and bass', 'electro', 'synth', 'idm'],
    'pulse',
  ],
  [['disco', 'dance'], 'sparkles'],
  [['rock'], 'flame'],
  [['jazz', 'blues', 'swing', 'bossa', 'lounge'], 'wine'],
  [['classical', 'orchestra', 'opera', 'baroque', 'symphon', 'piano', 'instrumental'], 'library'],
  [['r&b', 'rnb', 'soul', 'funk', 'motown', 'ballad', 'romance', 'love'], 'heart'],
  [['country', 'folk', 'bluegrass', 'americana', 'acoustic', 'singer'], 'trail-sign'],
  [
    [
      'reggae',
      'ska',
      'dancehall',
      'latin',
      'reggaeton',
      'salsa',
      'afro',
      'world',
      'k-pop',
      'j-pop',
      'indian',
    ],
    'globe',
  ],
  [['gospel', 'christian', 'worship', 'devotional', 'religious'], 'ribbon'],
  [['children', 'kids'], 'balloon'],
  [['indie', 'alternative'], 'headset'],
  [['pop'], 'star'],
];

export const GENRE_FALLBACK_ICON: IconName = 'musical-notes';

/** An icon for a genre (e.g. "Hip Hop" → mic); unknown genres get musical notes. */
export function genreIcon(name: string): IconName {
  const n = name.toLowerCase();
  for (const [words, icon] of GENRE_ICONS) if (words.some((w) => n.includes(w))) return icon;
  return GENRE_FALLBACK_ICON;
}
