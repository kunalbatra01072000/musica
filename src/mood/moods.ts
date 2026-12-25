import type { IconName } from '../ui/primitives';

/**
 * Moods you can play: each combines the per-song mood probabilities from the on-device analysis
 * (track_mood, see src/ml/mood.ts) into one 0–1 score. A song fits a mood when it's in the top 40%
 * of your library for that score and clears a minimum, so every library gets a sensible mix.
 * Songs that haven't been analysed yet are matched by genre instead.
 */
export type MoodId = 'low' | 'chill' | 'happy' | 'dance' | 'energy';

export interface Mood {
  id: MoodId;
  title: string;
  subtitle: string;
  icon: IconName;
  colors: [string, string];
  /** Score over track_mood columns (alias m). */
  score: string;
  floor: number;
  /** Words that ask for this mood in search. */
  words: string[];
  /** Genre name fragments used for songs without a mood analysis. */
  genres: string[];
}

export const MOODS: Mood[] = [
  {
    id: 'low',
    title: 'Feeling low',
    subtitle: 'Slow and sad',
    icon: 'rainy',
    colors: ['#3A6073', '#16222A'],
    score: '0.4 * m.sad + 0.2 * (1 - m.happy) + 0.2 * (1 - m.party) + 0.2 * (1 - m.dance)',
    floor: 0.55,
    words: [
      'sad',
      'low',
      'down',
      'blue',
      'slow',
      'heartbreak',
      'heartbroken',
      'cry',
      'crying',
      'melancholy',
      'lonely',
      'emotional',
      'depressed',
      'gloomy',
    ],
    genres: [
      'ballad',
      'blues',
      'soul',
      'acoustic',
      'singer',
      'folk',
      'emo',
      'sad',
      'slowcore',
      'piano',
    ],
  },
  {
    id: 'chill',
    title: 'Chill',
    subtitle: 'Calm and easy',
    icon: 'leaf',
    colors: ['#56AB2F', '#1D976C'],
    score: '0.45 * m.relaxed + 0.2 * (1 - m.aggressive) + 0.15 * (1 - m.party) + 0.2 * (1 - m.sad)',
    floor: 0.6,
    words: [
      'chill',
      'calm',
      'relax',
      'relaxing',
      'relaxed',
      'easy',
      'mellow',
      'peaceful',
      'soft',
      'study',
      'focus',
      'sleep',
      'lofi',
      'lo-fi',
    ],
    genres: [
      'ambient',
      'chill',
      'lo-fi',
      'lofi',
      'downtempo',
      'jazz',
      'bossa',
      'lounge',
      'new age',
      'trip hop',
      'classical',
      'acoustic',
    ],
  },
  {
    id: 'happy',
    title: 'Happy',
    subtitle: 'Feel-good songs',
    icon: 'sunny',
    colors: ['#F7971E', '#FFD200'],
    score: '0.5 * m.happy + 0.25 * (1 - m.sad) + 0.25 * m.dance',
    floor: 0.5,
    words: [
      'happy',
      'good mood',
      'cheerful',
      'feel good',
      'feelgood',
      'joy',
      'joyful',
      'sunny',
      'upbeat',
      'positive',
      'fun',
      'bright',
    ],
    genres: [
      'pop',
      'funk',
      'disco',
      'reggae',
      'ska',
      'motown',
      'k-pop',
      'latin',
      'country',
      'dance',
    ],
  },
  {
    id: 'dance',
    title: 'Dance',
    subtitle: 'Party starters',
    icon: 'musical-notes',
    colors: ['#DA22FF', '#9733EE'],
    score: '0.5 * m.dance + 0.5 * m.party',
    floor: 0.6,
    words: ['dance', 'dancing', 'party', 'club', 'groove', 'groovy'],
    genres: [
      'dance',
      'edm',
      'house',
      'techno',
      'disco',
      'electro',
      'hip hop',
      'hip-hop',
      'rap',
      'reggaeton',
      'dancehall',
      'trance',
      'afrobeat',
      'funk',
    ],
  },
  {
    id: 'energy',
    title: 'Energy',
    subtitle: 'Workout and pump up',
    icon: 'flash',
    colors: ['#FF416C', '#FF4B2B'],
    score: '0.4 * m.aggressive + 0.4 * m.party + 0.2 * (1 - m.relaxed)',
    floor: 0.5,
    words: [
      'energy',
      'energetic',
      'workout',
      'gym',
      'running',
      'pump',
      'pump up',
      'hype',
      'power',
      'intense',
      'angry',
      'loud',
      'hard',
    ],
    genres: [
      'rock',
      'metal',
      'punk',
      'hardcore',
      'grunge',
      'drum and bass',
      'dubstep',
      'trap',
      'industrial',
      'edm',
      'rap',
    ],
  },
];

export const moodById = (id: string): Mood | undefined => MOODS.find((m) => m.id === id);

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/'/g, "''");

/** Share of the analysed library (by score) a mood can take, at most. */
const TOP = 0.4;

/**
 * SQL condition (over tracks alias `t`) for songs that fit the mood. Constants only, no params.
 * A mood you picked for a song (tracks.mood_user) wins: the song fits that mood and no other
 * (`ignorePick` leaves picks out: the mood the song would have on its own).
 */
export function moodCondition(mood: Mood, ignorePick = false): string {
  const genres = mood.genres
    .map((g) => `LOWER(g.name) LIKE '%${escapeLike(g)}%' ESCAPE '\\'`)
    .join(' OR ');
  const auto = `(t.id IN (SELECT track_id FROM (
      SELECT m.track_id, ${mood.score} AS s, PERCENT_RANK() OVER (ORDER BY ${mood.score}) AS pr
      FROM track_mood m WHERE m.happy IS NOT NULL
    ) WHERE s >= ${mood.floor} AND pr >= ${1 - TOP})
    OR (t.id NOT IN (SELECT track_id FROM track_mood WHERE happy IS NOT NULL)
      AND EXISTS (SELECT 1 FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
        WHERE tg.track_id = t.id AND (${genres}))))`;
  if (ignorePick) return auto;
  return `(COALESCE(t.mood_user, '') = '${mood.id}' OR (t.mood_user IS NULL AND ${auto}))`;
}

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9 -]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** Words that can surround a mood in a request ("play me some sad songs", "I'm feeling happy"). */
const FILLER = new Set(
  'play me some something a an the my i im am feeling feel songs song music tracks track tunes mix playlist mood vibe vibes for to in on musica that are is lets get want need kind of really so very bit little pretty kinda with and please put start shuffle'.split(
    ' ',
  ),
);

/**
 * The mood a request asks for, or null. `strict` (voice commands) needs every other word to be
 * filler, so "play Blue Monday" still plays that song; otherwise any mood word counts (search).
 */
export function moodFromText(text: string, strict = false): Mood | null {
  const w = words(text);
  if (!w.length) return null;
  const joined = ` ${w.join(' ')} `;
  let best: { mood: Mood; phrase: string } | null = null;
  for (const mood of MOODS)
    for (const phrase of [...mood.words, mood.title.toLowerCase()])
      if (joined.includes(` ${phrase} `) && (!best || phrase.length > best.phrase.length))
        best = { mood, phrase };
  if (!best) return null;
  if (strict) {
    const rest = joined.replace(` ${best.phrase} `, ' ').split(' ').filter(Boolean);
    if (rest.some((x) => !FILLER.has(x))) return null;
  }
  return best.mood;
}
