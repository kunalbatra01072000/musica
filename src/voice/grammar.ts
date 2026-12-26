import { romanizeHindi } from '../lyrics/hindi';
import { type MoodId, moodFromText } from '../mood/moods';
import type { RepeatMode } from '../player/store';
import { fold } from './phonetic';

/**
 * The voice command grammar: what someone said (English or Hinglish) → an intent with slots.
 * Rule-based and deterministic; names are matched against the library later (resolve.ts).
 */

/** What a "play …" asks for (`any`: whatever matches best). */
export type PlayKind = 'song' | 'album' | 'artist' | 'playlist' | 'remix' | 'genre';

/** Where played music goes: now (replacing the queue), next, or the end of the queue. */
export type QueueAt = 'now' | 'next' | 'end';

export type VoiceCommand =
  | {
      intent: 'play';
      query: string;
      kinds: PlayKind[] | 'any';
      by?: string;
      /** Everything after the verb, when the query is only part of it (tried if the part fails). */
      whole?: string;
      shuffle?: boolean;
      at?: QueueAt;
    }
  | { intent: 'mood'; mood: MoodId }
  | { intent: 'collection'; key: string }
  | { intent: 'shuffleAll' }
  | { intent: 'radio'; query?: string }
  | { intent: 'pause' }
  | { intent: 'resume' }
  | { intent: 'next' }
  | { intent: 'previous' }
  | { intent: 'restart' }
  | { intent: 'seek'; by: number }
  | { intent: 'shuffle'; on: boolean }
  | { intent: 'repeat'; mode: RepeatMode }
  | { intent: 'love'; on: boolean }
  | { intent: 'rate'; stars: number }
  | { intent: 'sleep'; minutes?: number; songs?: number; off?: boolean }
  | { intent: 'nowPlaying' }
  | { intent: 'help' }
  | { intent: 'createPlaylist'; name: string; add?: Subject }
  | { intent: 'addToPlaylist'; what: Subject; playlist: string }
  | { intent: 'makeRemix'; kind: 'mix' | 'album' | 'evolution'; what: Subject }
  | { intent: 'lyrics'; get: boolean }
  | { intent: 'karaoke'; what: Subject }
  | { intent: 'open'; screen: Screen }
  | { intent: 'openItem'; what: Subject }
  | { intent: 'setting'; setting: SettingChange }
  | { intent: 'yes' }
  | { intent: 'no' }
  | { intent: 'pick'; index: number }
  | { intent: 'playThis'; what: 'album' | 'artist'; shuffle?: boolean }
  | { intent: 'delete'; what: Subject }
  | { intent: 'removeFrom'; what: Subject; playlist: string }
  | { intent: 'dequeue' }
  | { intent: 'clearQueue' }
  | { intent: 'unknown'; text: string };

/** What the card is waiting for: an answer to "Are you sure?" or "Which one?". */
export type Awaiting = 'confirm' | 'choose' | null;

/**
 * What a command acts on: the playing song (or its album, its artist, the whole queue), a
 * special mix or mood, or a name to find in the library.
 */
export type Subject =
  | { this: 'song' | 'album' | 'artist' | 'queue' }
  | { collection: string }
  | { mood: MoodId }
  | { query: string; kinds: PlayKind[] | 'any'; by?: string; whole?: string };

export type Screen =
  | 'home'
  | 'library'
  | 'songs'
  | 'albums'
  | 'artists'
  | 'genres'
  | 'search'
  | 'playlists'
  | 'settings'
  | 'stats'
  | 'wrapped'
  | 'karaoke'
  | 'recordings'
  | 'studio'
  | 'health'
  | 'suggestions'
  | 'transfer'
  | 'newRemix';

export type SettingChange =
  | { key: 'crossfade'; seconds: number }
  | { key: 'speed'; rate: number }
  | { key: 'remixLength'; kind: 'album' | 'evolution'; length: 'short' | 'medium' | 'long' }
  | { key: 'smartShuffle' | 'online' | 'studio' | 'spoken'; on: boolean };

const DEVANAGARI = /[\u0900-\u097F]/;

const PREFIX =
  /^(hey musica|hi musica|ok musica|okay musica|musica|hey|ok|okay|please|kindly|can you|could you|would you|will you|i want to|i wanna|i d like to|id like to  |i would like to|lets|let us|just|go ahead and|zara|jara|ab|now|and then)\s+/;
const SUFFIX = /\s+(please|plz|pls|for me|on musica|in musica|yaar|yar|na|zara|ji)$/;

/** Lowercase, accents and punctuation folded, Devanagari romanized, politeness trimmed. */
export function normalize(text: string): string {
  let s = DEVANAGARI.test(text) ? romanizeHindi(text, false) : text;
  // "what's" → "whats", "90's" → "90s", "Arijit's" → "arijits".
  s = fold(s.replace(/['’`]/g, ''));
  for (let prev = ''; prev !== s;) {
    prev = s;
    s = s.replace(PREFIX, '').replace(SUFFIX, '').trim();
  }
  return s;
}

// ---------- Numbers ("thirty seconds", "tees second") ----------

const UNITS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  ek: 1,
  two: 2,
  do: 2,
  three: 3,
  teen: 3,
  four: 4,
  char: 4,
  five: 5,
  paanch: 5,
  panch: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  das: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  pandrah: 15,
  pandra: 15,
  twenty: 20,
  bees: 20,
  thirty: 30,
  tees: 30,
  forty: 40,
  chalis: 40,
  chaalis: 40,
  fifty: 50,
  pachas: 50,
  pachaas: 50,
  sixty: 60,
  ninety: 90,
};

export function parseAmount(words: string): number | null {
  const w = words.trim();
  if (/^\d+$/.test(w)) return parseInt(w, 10);
  if (w === 'half a' || w === 'half') return 0.5;
  let total = 0;
  let any = false;
  for (const t of w.split(' ')) {
    if (t === 'and') continue;
    const n = UNITS[t];
    if (n === undefined) return null;
    total += n;
    any = true;
  }
  return any ? total : null;
}

// ---------- Moods and special collections ----------

/** Hinglish mood words → the English ones the moods know. */
const HINGLISH_MOODS: [RegExp, string][] = [
  [/\b(dukhi|udaas|udas|dard bhare|dard bhari|dard|gham|bewafa|sad wale)\b/g, 'sad'],
  [/\b(khush|khushi|mazedaar|mazedar)\b/g, 'happy'],
  [/\b(sukoon|sukun|shaant|shant|aaram|aram|soothing)\b/g, 'calm'],
  [/\b(masti|nachne|naach|nach|thumka)\b/g, 'dance'],
  [/\b(josh|joshila|jhakaas)\b/g, 'energy'],
];

/** Words around a mood or collection in Hinglish ("kuch sad wale gaane"). */
const HINGLISH_FILLER =
  /\b(wale|vale|wala|vala|wali|vali|gaane|gane|gaana|gana|kuch|koi|ke|ki|ka|sunao|chalao|bajao|lagao|aur|songs?|music|tracks?)\b/g;

function moodOf(q: string): MoodId | null {
  let s = ` ${q} `;
  for (const [re, w] of HINGLISH_MOODS) s = s.replace(re, w);
  const plain = s.replace(HINGLISH_FILLER, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return null;
  return (moodFromText(plain, true) ?? moodFromText(s.trim(), true))?.id ?? null;
}

const COLLECTION_WORDS: [RegExp, string][] = [
  [/^(loved|liked|favorites?|favourites?|hearted|pasandida|faves?)$/, 'favorites'],
  [/^(on repeat|most played|top|top played|most listened|most listened to)$/, 'most-played'],
  [/^(fresh|recently added|new|newest|latest|naye|new additions)$/, 'recently-added'],
  [/^(rewind|recently played|recent|last played)$/, 'recently-played'],
  [/^(unheard|never played|unplayed|not played)$/, 'never-played'],
];

const DECADE_WORDS: Record<string, number> = {
  sixties: 1960,
  seventies: 1970,
  eighties: 1980,
  nineties: 1990,
};

function collectionOf(q: string): string | null {
  const s = q
    .replace(
      /\b(my|the|all|songs?|music|tracks?|gaane|gane|gaana|gana|wale|vale|ke|ki|ka|some|me|kuch|hits|from)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;
  for (const [re, key] of COLLECTION_WORDS) if (re.test(s)) return key;
  const d = s.match(/^(19|20)?(\d)0s$/);
  if (d) {
    const tens = parseInt(d[2]!, 10) * 10;
    const century = d[1] ? parseInt(d[1], 10) * 100 : tens >= 30 ? 1900 : 2000;
    return `decade-${century + tens}`;
  }
  if (DECADE_WORDS[s]) return `decade-${DECADE_WORDS[s]}`;
  return null;
}

// ---------- Play ----------

const LEAD = /^(me|some|a|an|my|kuch|koi|of)\s+/;

function play(raw: string, opts: { shuffle?: boolean; at?: QueueAt } = {}): VoiceCommand | null {
  let q = raw.trim();
  for (let prev = ''; prev !== q;) {
    prev = q;
    q = q.replace(LEAD, '').trim();
  }
  if (!q) return null;
  const base = { shuffle: opts.shuffle, at: opts.at };
  const strip = (o: VoiceCommand & { intent: 'play' }) => {
    if (o.shuffle === undefined) delete o.shuffle;
    if (o.at === undefined) delete o.at;
    if (o.query !== q) o.whole = q;
    return o;
  };

  let m: RegExpMatchArray | null;
  if (
    (m = q.match(/^(?:the\s+)?album\s+(?:called\s+|named\s+)?(.+)$/)) ||
    (m = q.match(/^(?:the\s+)?(.+?)\s+(?:album|ka album|wala album|vala album)$/))
  )
    return strip({ intent: 'play', query: m[1]!, kinds: ['album'], ...base });
  if (
    (m = q.match(/^(?:the\s+)?(?:playlist|play list)\s+(?:called\s+|named\s+)?(.+)$/)) ||
    (m = q.match(/^(?:the\s+)?(.+?)\s+(?:playlist|play list)$/))
  )
    return strip({ intent: 'play', query: m[1]!, kinds: ['playlist'], ...base });
  if (
    (m = q.match(
      /^(?:the\s+)?(?:remix|evolution|evolution remix|album remix|mix)\s+(?:of\s+|for\s+)?(.+)$/,
    )) ||
    (m = q.match(/^(?:the\s+)?(.+?)\s+(?:remix|evolution|evolution remix|album remix|mix|mashup)$/))
  )
    return strip({ intent: 'play', query: m[1]!, kinds: ['remix'], ...base });
  if (!opts.at || opts.at === 'now') {
    const key = collectionOf(q);
    if (key) return { intent: 'collection', key };
    const mood = moodOf(q);
    if (mood) return { intent: 'mood', mood };
  }
  if (
    (m = q.match(/^(?:the\s+)?(?:artist|singer|band)\s+(.+)$/)) ||
    (m = q.match(/^(?:songs?|music|tracks?|gaane|gane|hits)\s+(?:by|of|from)\s+(.+)$/))
  )
    return strip({ intent: 'play', query: m[1]!, kinds: ['artist'], ...base });
  if (
    (m = q.match(/^(.+?)\s+(?:ke|ki|ka)\s+(?:gaane|gane|gaana|gana|songs?|hits|music)$/)) ||
    (m = q.match(/^(.+?)\s+(?:songs|music|tracks|hits)$/))
  )
    return strip({ intent: 'play', query: m[1]!, kinds: ['artist', 'genre'], ...base });
  if ((m = q.match(/^(.+?)\s+(?:by|from)\s+(.+)$/)))
    return strip({
      intent: 'play',
      query: m[1]!.replace(/^the\s+(?:song\s+)?/, ''),
      kinds: ['song', 'album'],
      by: m[2]!,
      ...base,
    });
  if (
    (m = q.match(/^(?:the\s+)?(?:song|track|gaana|gana)\s+(.+)$/)) ||
    (m = q.match(/^(.+?)\s+(?:song|track|wala gaana|vala gaana|gaana|gana)$/))
  )
    return strip({ intent: 'play', query: m[1]!, kinds: ['song'], ...base });
  return strip({ intent: 'play', query: q, kinds: 'any', ...base });
}

// ---------- Rules ----------

const HINDI_PLAY =
  '(?:chalao|chala do|chalado|chala de|chalaiye|bajao|baja do|bajado|baja de|bajaiye|lagao|laga do|lagado|laga de|lagaiye|sunao|suna do|sunado|sunaiye|play karo|play kar do|play kardo|play kariye|chalu karo|sunna hai|sunni hai|sunna chahta hu|sunna chahti hu)';
const PLAY_VERB =
  '(?:play|put on|listen to|i want to hear|i wanna hear|i want to listen to|start playing|play me|bajao|chalao|sunao|lagao)';

const re = (s: string) => new RegExp(`^(?:${s})$`);

const HELP = re(
  'help|what can (?:i|you) (?:say|do|ask)|what can i ask|commands|voice commands|kya kya bol sakte hain|kya bol sakta hu|madad',
);
const NOW_PLAYING = re(
  [
    '(?:whats|what is) (?:this|playing|this song|the song|this track|that song|that|the name of this song)(?: called)?',
    'what (?:song|track) (?:is )?(?:this|playing|that)',
    '(?:which|what) song is (?:this|playing|that)',
    'who (?:sings|sang|is singing|is this|singing) ?(?:this|it|this song)?',
    '(?:name of )?(?:this|the) song',
    'what am i listening to',
    '(?:ye|yeh|ye wala) (?:kaun sa|kaunsa|konsa|kon sa) (?:gaana|gana|song)(?: hai)?',
    '(?:kaun sa|kaunsa|konsa|kon sa) (?:gaana|gana|song) (?:chal raha|baj raha) hai',
  ].join('|'),
);
const PAUSE = re(
  [
    '(?:pause|stop|hold on|hold|wait|silence|quiet|be quiet|mute)(?: (?:it|this|the music|music|the song|playback|playing|karo|kar do|kardo))?',
    'ruko|ruk jao|rukjao|ruk|roko|rok do|band karo|band kar do|bandh karo',
    '(?:gaana|gana|music|song|gaane) (?:band|bandh|rok|ruk|roko)(?: karo| kar do| do| jao)?',
  ].join('|'),
);
const RESTART = re(
  'restart|start over|start again|replay|play (?:it |this |this song )?again|from the (?:start|beginning)|(?:phir se|fir se|shuru se|dobara)(?: chalao| bajao| sunao)?|restart (?:it|this|the song|this song|the track)',
);
const NEXT = re(
  [
    'next|play next|skip|skip it|skip this|skip song|skip this song|skip track|skip this one|next one|next song|next track',
    'play (?:the )?next song|go to (?:the )?next(?: song)?',
    'agla|agla gaana|agla gana|agle gaane|next gaana|next gana|next karo|skip karo|aage badho|dusra gaana|doosra gaana|dusra gana',
    'change (?:the )?song|another song|gaana badlo|gana badlo',
  ].join('|'),
);
const PREVIOUS = re(
  'previous|prev|back|go back|last song|last track|previous song|previous track|previous one|play (?:the )?previous(?: song)?|go to (?:the )?previous(?: song)?|pichla|pichla gaana|pichla gana|pichhla gaana|pichle gaane|peeche|piche|wapas',
);
const RESUME = re(
  '(?:resume|continue|unpause|play|start|keep playing|carry on|chalao|chalu karo|chalu|chala do|bajao|baja do|resume karo|play karo|wapas chalao|vapas chalao|continue karo)(?: (?:it|playing|the music|music))?',
);
const SHUFFLE_ON = re(
  'shuffle|shuffle on|turn on shuffle|turn shuffle on|enable shuffle|shuffle it|shuffle karo|shuffle kar do|shuffle the queue|shuffle these|shuffle this|shuffle mode on',
);
const SHUFFLE_OFF = re(
  'shuffle off|turn off shuffle|turn shuffle off|disable shuffle|stop shuffling|no shuffle|no more shuffle|unshuffle|dont shuffle|shuffle band karo|shuffle hatao|shuffle mode off',
);
const SHUFFLE_ALL = re(
  [
    '(?:shuffle|play) (?:all|everything|my library|my music|all my songs|all my music|all songs|all music|my songs|my whole library|my entire library|anything|any song|some music|music|songs|something)',
    '(?:shuffle|play) all (?:my )?(?:songs|music)',
    `(?:kuch bhi|koi bhi gaana|koi gaana|kuch|gaane|gane|gaana|gana|music|sab gaane|saare gaane|sare gane|sab) ${HINDI_PLAY}`,
  ].join('|'),
);
const REPEAT_ONE = re(
  '(?:repeat|loop)(?: this| it| this song| one| the song| current song| this one| this track)?(?: on)?|(?:ye gaana |is gaane ko )?repeat (?:karo|kar do|pe daalo|pe lagao)',
);
const REPEAT_ALL = re(
  '(?:repeat|loop) (?:all|everything|the queue|queue|the playlist|this playlist|the album|this album|all songs)',
);
const REPEAT_OFF = re(
  'repeat off|turn off repeat|turn repeat off|stop repeating|no repeat|dont repeat|disable repeat|repeat band karo|loop off|stop looping|no more repeat',
);
const LOVE_ON = re(
  '(?:i )?(?:really )?(?:love|like|heart|favorite|favourite)(?: this| it| this song| this one| the song| this track| current song)?|add (?:this |it |this song )?to (?:my )?(?:loved|loved songs|favorites|favourites|liked songs)|(?:mujhe )?(?:ye|yeh) gaana pasand (?:hai|aaya)',
);
const LOVE_OFF = re(
  'unlove|unlike|unheart|unfavorite|unfavourite|(?:unlove|unlike) (?:this|it|this song)|remove (?:this |it |this song )?from (?:my )?(?:loved|loved songs|favorites|favourites|liked songs)|i dont (?:like|love) (?:this|it)(?: song)?',
);

const STARS: Record<string, number> = {
  one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, chaar: 4, five: 5, paanch: 5, panch: 5,
};
const STAR_N = '([1-5]|one|two|three|four|five|ek|do|teen|chaar|char|paanch|panch)';
const THIS = '(?: this| it| this song| this one| the song| this track)?';
const RATE_CLEAR = re(
  `(?:clear|remove|reset|delete) (?:the |its |this |my )?(?:rating|stars)|unrate${THIS}|(?:iski|is gaane ki) rating hatao`,
);
const RATE = [
  re(`(?:rate|give|mark)${THIS}(?: as| a)? ${STAR_N} stars?(?: rating)?(?: please)?`),
  re(`${STAR_N} stars?(?: rating)?(?: for)?${THIS}`),
  re(`(?:isko|ise|isse|ye gaana|is gaane ko) ${STAR_N} stars?(?: rating)? (?:do|de do|dena|dedo)`),
];

/** "Rate this 4 stars", "give it five stars", "isko 5 star do", "clear the rating". */
function rateRule(s: string): VoiceCommand | null {
  if (RATE_CLEAR.test(s)) return { intent: 'rate', stars: 0 };
  for (const r of RATE) {
    const m = r.exec(s);
    if (m?.[1]) return { intent: 'rate', stars: Number(m[1]) || STARS[m[1]]! };
  }
  return null;
}

const SLEEP_OFF = re(
  '(?:cancel|stop|turn off|switch off|remove|clear) (?:the )?sleep(?: timer)?|sleep timer (?:off|band karo|hatao)|no sleep timer',
);
const SLEEP_AFTER_THIS = re(
  '(?:stop|pause|sleep|turn off)(?: the music| music| playing)? (?:after|at the end of) (?:this|the current) (?:song|one|track)|(?:is|iss) gaane ke baad (?:band|ruk) (?:karo|kar do|jao|jaana)',
);
const AMOUNT = '((?:\\d+|[a-z]+)(?: [a-z]+)?)';
const SLEEP_MIN = [
  re(
    `(?:set (?:a |the )?)?sleep timer(?: for)? ${AMOUNT} (?:minutes?|mins?)|sleep in ${AMOUNT} (?:minutes?|mins?)|(?:stop|pause|turn off)(?: the music| music| playing)? in ${AMOUNT} (?:minutes?|mins?)`,
  ),
  re(`${AMOUNT} (?:minute|min) (?:ka|ke) sleep timer(?: lagao| laga do| set karo)?`),
];
const SLEEP_HOUR = re(
  '(?:set (?:a |the )?)?sleep timer(?: for)? (?:an|one|1|ek) (?:hour|ghante)|(?:stop|pause) (?:the music |music )?in an hour|sleep in an hour',
);
const SLEEP_SONGS = re(
  `(?:stop|pause|sleep)(?: the music| music| playing)? after ${AMOUNT} (?:more )?(?:songs|tracks)|${AMOUNT} (?:gaano|gaane) ke baad band karo`,
);

/** Sleep timer: "sleep in 20 minutes", "stop after this song", "cancel the sleep timer". */
function sleepRule(s: string): VoiceCommand | null {
  if (SLEEP_OFF.test(s)) return { intent: 'sleep', off: true };
  if (SLEEP_AFTER_THIS.test(s)) return { intent: 'sleep', songs: 1 };
  if (SLEEP_HOUR.test(s)) return { intent: 'sleep', minutes: 60 };
  for (const r of SLEEP_MIN) {
    const m = r.exec(s);
    const words = m?.slice(1).find(Boolean);
    const n = words ? parseAmount(words) : null;
    if (n && n >= 1 && n <= 600) return { intent: 'sleep', minutes: Math.round(n) };
  }
  const m = SLEEP_SONGS.exec(s);
  const words = m?.slice(1).find(Boolean);
  const n = words ? parseAmount(words) : null;
  if (n && n >= 1 && n <= 50) return { intent: 'sleep', songs: Math.round(n) };
  return null;
}

const UNIT = '(seconds?|secs?|minutes?|mins?)';

function seek(s: string): VoiceCommand | null {
  const m =
    s.match(
      new RegExp(
        `^(?:skip|jump|go|fast forward|forward|move|rewind|go back|back|aage|peeche|piche|skip ahead|skip forward|skip back|jump ahead|jump back)(?: ahead| forward| back| backward| backwards)?(?: by)? (.+?) ${UNIT}(?: (ahead|forward|back|backward|backwards|aage|peeche|piche))?(?: (?:karo|kar do|jao))?$`,
      ),
    ) ??
    s.match(
      new RegExp(
        `^(.+?) ${UNIT} (?:ahead|forward|back|backward|backwards|aage|peeche|piche)(?: (?:karo|kar do|jao|skip karo))?$`,
      ),
    );
  if (!m) return null;
  const n = parseAmount(m[1]!);
  if (n === null) return null;
  const seconds = /^min/.test(m[2]!) ? n * 60 : n;
  const back = /\b(rewind|back|backward|backwards|peeche|piche)\b/.test(s);
  return { intent: 'seek', by: back ? -seconds : seconds };
}

function radio(s: string): VoiceCommand | null {
  const CURRENT = /^(?:this|this song|this one|that|it|the current song|current song|this track)$/;
  const withQuery = (q: string): VoiceCommand =>
    CURRENT.test(q) ? { intent: 'radio' } : { intent: 'radio', query: q };
  let m: RegExpMatchArray | null;
  if (
    /^(?:start |play )?(?:a |the )?(?:song )?radio$|^radio (?:chalao|start karo|shuru karo)$/.test(
      s,
    )
  )
    return { intent: 'radio' };
  // "play more like this", "more like that", "some more": songs like the playing one.
  if (
    /^(?:play |give me |start |put on )?(?:some |a few )?more(?: songs| music| tracks| stuff)?(?: (?:like|of) (?:this|that|it|these|this one|that one|this song|that song|the current song))?$/.test(
      s,
    )
  )
    return { intent: 'radio' };
  if (
    /^(?:aisa|aise|aese|aesa|isi tarah ka|isi tarah ke|iske jaisa|iske jaise|is jaisa|is jaise)(?: kuch)?(?: aur)?(?: (?:gaane|gane|gaana|gana|songs|music))?(?: aur)?(?: (?:chalao|bajao|sunao|lagao|play karo))?$/.test(
      s,
    )
  )
    return { intent: 'radio' };
  if ((m = s.match(/^(?:start |play )?(?:a |the )?radio (?:for|from|of|based on|like|with) (.+)$/)))
    return withQuery(m[1]!);
  if (
    (m = s.match(
      /^(?:play |start )?(?:more |some )?(?:songs|music|something|stuff|tracks) like (.+)$/,
    ))
  )
    return withQuery(m[1]!);
  if (
    /^(?:aise|aisa|aese|is jaise|isi tarah ke|iske jaise) (?:aur )?(?:gaane|gane|songs)(?: .*)?$/.test(
      s,
    )
  )
    return { intent: 'radio' };
  if ((m = s.match(/^(.+?) (?:jaise|jaisa|jesa|jese) (?:aur )?(?:gaane|gane|songs)(?: .*)?$/)))
    return withQuery(m[1]!);
  if ((m = s.match(/^(?:start |play )?(.+?) radio(?: (?:chalao|start karo|lagao))?$/)))
    return withQuery(m[1]!);
  return null;
}

function queue(s: string): VoiceCommand | null {
  let m: RegExpMatchArray | null;
  if (
    (m = s.match(
      new RegExp(`^${PLAY_VERB} (.+?) (?:next|after this|after this song|baad mein|iske baad)$`),
    ))
  )
    return play(m[1]!, { at: 'next' });
  if ((m = s.match(/^(?:add|put) (.+?) (?:to|in|on|into) (?:the |my )?queue$/)))
    return play(m[1]!, { at: 'end' });
  if ((m = s.match(/^queue (?:up )?(.+)$/))) return play(m[1]!, { at: 'end' });
  if ((m = s.match(/^(.+?) (?:queue|kyu) (?:me|mein|mai) (?:daalo|dalo|daal do|add karo|lagao)$/)))
    return play(m[1]!, { at: 'end' });
  if ((m = s.match(/^(.+?) (?:iske baad|baad mein) (?:chalao|bajao|lagao|sunao)$/)))
    return play(m[1]!, { at: 'next' });
  return null;
}

function playRule(s: string): VoiceCommand | null {
  let m: RegExpMatchArray | null;
  if (
    (m = s.match(/^shuffle (.+)$/)) ||
    (m = s.match(/^(.+?) shuffle (?:karo|kar do|me chalao|mein chalao|pe chalao|par chalao)$/))
  )
    return play(m[1]!, { shuffle: true });
  if ((m = s.match(new RegExp(`^${PLAY_VERB} (.+)$`)))) return play(m[1]!);
  if ((m = s.match(new RegExp(`^(.+?) ${HINDI_PLAY}$`)))) return play(m[1]!);
  return null;
}

// ---------- Phase 2: playlists, remixes, lyrics, karaoke, screens, settings ----------

const THIS_SONG =
  /^(?:this|it|that|this song|that song|this one|that one|this track|the song|the current song|current song|whats playing|ye|yeh|ye gaana|yeh gaana|ye gana|is gaane ko|isko|ise|ye song)$/;
const THIS_ALBUM =
  /^(?:this album|the album|that album|the whole album|this whole album|ye album|is album ko|this record)$/;
const THIS_ARTIST =
  /^(?:this artist|this singer|this band|the artist|the singer|that artist|him|her|them|is singer|is artist|inke|unke)$/;
const THIS_QUEUE =
  /^(?:these|these songs|the queue|my queue|this queue|the songs in the queue|everything in the queue|the current queue|the queue songs)$/;

/** What a command acts on ("this", "this album", "my loved songs", "Divide"…). */
export function subject(raw: string): Subject | null {
  const s = raw.trim();
  if (!s) return null;
  if (THIS_SONG.test(s)) return { this: 'song' };
  if (THIS_ALBUM.test(s)) return { this: 'album' };
  if (THIS_ARTIST.test(s)) return { this: 'artist' };
  if (THIS_QUEUE.test(s)) return { this: 'queue' };
  const c = play(s);
  if (!c) return null;
  if (c.intent === 'collection') return { collection: c.key };
  if (c.intent === 'mood') return { mood: c.mood };
  if (c.intent !== 'play') return null;
  const out: Subject = { query: c.query, kinds: c.kinds };
  if (c.by) out.by = c.by;
  if (c.whole) out.whole = c.whole;
  return out;
}

/** A subject that must be a certain kind (an evolution is of an artist). */
function subjectOf(raw: string, kinds: PlayKind[]): Subject | null {
  const s = subject(raw);
  if (!s || !('query' in s)) return s;
  return { ...s, kinds };
}

function createPlaylistRule(s: string): VoiceCommand | null {
  let m: RegExpMatchArray | null;
  if (/^(?:create|make|start|new|add)(?: me)?(?: a| an)?(?: new)? (?:playlist|play list)$/.test(s))
    return { intent: 'createPlaylist', name: '' };
  if (
    (m = s.match(
      /^(?:create|make|start|new|add)(?: me)?(?: a| an)?(?: new)? (?:playlist|play list)(?: (?:called|named|with the name|titled|name))? (.+?)(?: (?:with|and add|and put) (.+))?$/,
    ))
  ) {
    const add = m[2] ? subject(m[2]) : null;
    return add
      ? { intent: 'createPlaylist', name: m[1]!, add }
      : { intent: 'createPlaylist', name: m[1]! };
  }
  if (
    (m = s.match(
      /^(.+?) (?:naam ki|naam se|nam ki|naam ka) (?:nayi |nai |ek )?(?:playlist|play list) (?:banao|bana do|banado)$/,
    ))
  )
    return { intent: 'createPlaylist', name: m[1]! };
  if (
    (m = s.match(/^(?:ek )?(?:nayi|nai|new) (?:playlist|play list) (?:banao|bana do|banado) (.+)$/))
  )
    return { intent: 'createPlaylist', name: m[1]! };
  return null;
}

function addToPlaylistRule(s: string): VoiceCommand | null {
  let m: RegExpMatchArray | null;
  // "put on something?" is playing, not adding.
  if (s.startsWith('put on ')) return null;
  if (
    (m = s.match(
      /^(?:add|put|save) (.+?) (?:to|in|into|on) (?:my |the )?(.+?)(?: playlist| play list)?$/,
    )) ||
    (m = s.match(
      /^(.+?) (?:ko )?(?:my |meri |mere )?(.+?) (?:playlist|play list) (?:me|mein|mai) (?:daalo|dalo|daal do|add karo|jodo|save karo)$/,
    ))
  ) {
    const what = subject(m[1]!);
    if (what && m[2] && !/^(?:the )?queue$/.test(m[2]))
      return { intent: 'addToPlaylist', what, playlist: m[2] };
  }
  return null;
}

const MAKE = '(?:make|create|do|build|start|generate)(?: me)?(?: an?| the| new| a new)?';

function remixRule(s: string): VoiceCommand | null {
  let m: RegExpMatchArray | null;
  const evolution = (raw?: string): VoiceCommand => ({
    intent: 'makeRemix',
    kind: 'evolution',
    what: (raw && subjectOf(raw, ['artist'])) || { this: 'artist' },
  });
  const album = (raw?: string): VoiceCommand => ({
    intent: 'makeRemix',
    kind: 'album',
    what: (raw && subjectOf(raw, ['album'])) || { this: 'album' },
  });
  if (new RegExp(`^${MAKE} evolution(?: remix| mix)?$`).test(s)) return evolution();
  if (
    (m = s.match(new RegExp(`^${MAKE} evolution(?: remix| mix)? (?:of|for|from|about|with) (.+)$`)))
  )
    return evolution(m[1]);
  if ((m = s.match(new RegExp(`^${MAKE} (.+?) evolution(?: remix| mix)?$`))))
    return evolution(m[1]);
  if ((m = s.match(/^(.+?) (?:ka|ki|ke) evolution(?: remix)? (?:banao|bana do|banado)$/)))
    return evolution(m[1]);
  if (new RegExp(`^${MAKE} album remix$`).test(s)) return album();
  if ((m = s.match(new RegExp(`^${MAKE} album remix (?:of|for|from) (.+)$`)))) return album(m[1]);
  if ((m = s.match(/^remix (?:the |this )?album(?: (.+))?$/))) return album(m[1]);
  if ((m = s.match(/^(.+?) album (?:ka|ki|ke) remix (?:banao|bana do|banado)$/)))
    return album(m[1]);
  const mix = (raw?: string): VoiceCommand | null => {
    const what = raw ? subject(raw) : { this: 'queue' as const };
    return what ? { intent: 'makeRemix', kind: 'mix', what } : null;
  };
  if (new RegExp(`^${MAKE} (?:remix|mix|mashup|dj mix)$`).test(s)) return mix();
  if (
    (m = s.match(
      new RegExp(`^${MAKE} (?:remix|mix|mashup|dj mix) (?:of|from|with|for|using|out of) (.+)$`),
    ))
  )
    return mix(m[1]);
  if ((m = s.match(/^remix (.+)$/))) return mix(m[1]);
  if ((m = s.match(/^(.+?) (?:ka|ki|ke) (?:remix|mix|mashup) (?:banao|bana do|banado)$/)))
    return mix(m[1]);
  return null;
}

const SHOW_LYRICS =
  /^(?:(?:show|open|display|see)(?: me)?(?: the)? lyrics(?: (?:of|for|to) (?:this|this song|it))?|lyrics|(?:ye |is gaane ke )?lyrics (?:dikhao|dikha do|kholo)|whats? the lyrics|what are the lyrics)$/;
const GET_LYRICS =
  /^(?:(?:get|find|fetch|download|look up|search for|search|generate|write|make)(?: me)?(?: the)? lyrics(?: (?:for|of|to) (?:this|this song|it))?|(?:is gaane ke )?lyrics (?:dhundo|dhoondo|nikalo|lao|banao|dhund do))$/;

function karaokeRule(s: string): VoiceCommand | null {
  let m: RegExpMatchArray | null;
  if (
    /^(?:sing|karaoke|sing along|start karaoke|karaoke mode|lets sing|sing it|sing this|sing this song|sing along to this|karaoke karo|karaoke chalao)$/.test(
      s,
    )
  )
    return { intent: 'karaoke', what: { this: 'song' } };
  if (
    (m = s.match(
      /^(?:sing|sing along to|karaoke(?: of| for| with)?|start karaoke(?: of| for| with)?|let me sing|i want to sing|i wanna sing) (.+)$/,
    ))
  ) {
    const what = subjectOf(m[1]!, ['song']);
    if (what) return { intent: 'karaoke', what };
  }
  if ((m = s.match(/^(.+?)(?: ka)? karaoke(?: karo| chalao| shuru karo| lagao)?$/))) {
    const what = subjectOf(m[1]!, ['song']);
    if (what) return { intent: 'karaoke', what };
  }
  return null;
}

const SCREENS: [RegExp, Screen][] = [
  [/^(?:home|home screen|start|main screen)$/, 'home'],
  [/^(?:library|my library|music library)$/, 'library'],
  [/^(?:songs|all songs|my songs|all my songs)$/, 'songs'],
  [/^(?:albums|all albums|my albums)$/, 'albums'],
  [/^(?:artists|all artists|my artists|singers)$/, 'artists'],
  [/^(?:genres|all genres)$/, 'genres'],
  [/^(?:search|search screen)$/, 'search'],
  [/^(?:playlists|my playlists|all playlists|all my playlists)$/, 'playlists'],
  [/^(?:settings|setting|preferences)$/, 'settings'],
  [/^(?:stats|statistics|my stats|listening stats|my listening stats)$/, 'stats'],
  [/^(?:wrapped|my wrapped|year in music|my year in music)$/, 'wrapped'],
  [/^(?:karaoke|karaoke songs|songs to sing)$/, 'karaoke'],
  [/^(?:recordings|my recordings|my takes|takes)$/, 'recordings'],
  [/^(?:studio)$/, 'studio'],
  [/^(?:library health|health)$/, 'health'],
  [/^(?:suggestions|genre suggestions)$/, 'suggestions'],
  [/^(?:wifi transfer|wi fi transfer|transfer|wifi upload)$/, 'transfer'],
  [/^(?:remix maker|new remix|the remix maker)$/, 'newRemix'],
];

function screenOf(raw: string): Screen | null {
  const s = raw.replace(/^(?:the|my) /, '').replace(/ (?:page|screen|tab|section)$/, '');
  for (const [re, screen] of SCREENS) if (re.test(s) || re.test(raw)) return screen;
  return null;
}

function navigateRule(s: string): VoiceCommand | null {
  if (/^(?:take me|go|go back) home$|^home (?:pe|par) (?:jao|le chalo)$/.test(s))
    return { intent: 'open', screen: 'home' };
  const m =
    s.match(
      /^(?:open|go to|go back to|show|show me|take me to|navigate to|switch to|bring up)(?: up)? (.+)$/,
    ) ??
    s.match(
      /^(.+?) (?:kholo|khol do|kholiye|dikhao|dikha do|pe jao|par jao|pe le chalo|par le chalo)$/,
    );
  if (!m) return null;
  const screen = screenOf(m[1]!);
  if (screen) return { intent: 'open', screen };
  const what = subject(m[1]!.replace(/ (?:page|screen)$/, ''));
  return what && !('this' in what && what.this === 'queue') ? { intent: 'openItem', what } : null;
}

/** "turn on X", "X off", "enable X", "X chalu karo" → true/false; null when it isn't about X. */
function onOff(s: string, noun: string): boolean | null {
  const n = `(?:the )?(?:${noun})`;
  let m = s.match(new RegExp(`^(?:turn|switch|put|set)(?: the)? (on|off) ${n}$`));
  if (m) return m[1] === 'on';
  m = s.match(new RegExp(`^(?:turn|switch|put|set) ${n} (on|off)$`));
  if (m) return m[1] === 'on';
  m = s.match(
    new RegExp(
      `^${n} (on|off|chalu karo|chalu kar do|band karo|band kar do|bandh karo|on karo|off karo)$`,
    ),
  );
  if (m) return /^(?:on|chalu)/.test(m[1]!);
  m = s.match(new RegExp(`^(enable|disable|start|stop|activate|deactivate) ${n}$`));
  if (m) return /^(?:enable|start|activate)$/.test(m[1]!);
  return null;
}

/** "1 5" (folded "1.5"), "one and a half", "double". */
function parseRate(raw: string): number | null {
  const s = raw.replace(/ ?(?:x|times|speed)$/, '').trim();
  let m = s.match(/^(\d)(?: (\d{1,2}))?$/);
  if (m) return parseFloat(`${m[1]}.${m[2] ?? 0}`);
  m = s.match(/^(?:0 )?(\d{2})$/);
  if (m) return parseFloat(`0.${m[1]}`);
  const words: Record<string, number> = {
    normal: 1,
    regular: 1,
    'one and a half': 1.5,
    'one point five': 1.5,
    'one point two five': 1.25,
    'one and a quarter': 1.25,
    'one point seven five': 1.75,
    double: 2,
    two: 2,
    'two and a half': 2.5,
    three: 3,
    'three quarters': 0.75,
    'point seven five': 0.75,
    slower: 0.75,
  };
  return words[s] ?? null;
}

function settingRule(s: string): VoiceCommand | null {
  const set = (setting: SettingChange): VoiceCommand => ({ intent: 'setting', setting });
  let m: RegExpMatchArray | null;
  const cross = onOff(s, 'crossfade|cross fade');
  if (cross !== null) return set({ key: 'crossfade', seconds: cross ? 6 : 0 });
  if (
    (m = s.match(
      /^(?:set |change |make )?(?:the )?(?:crossfade|cross fade)(?: to| at)? (.+?)(?: seconds?| secs?| s)?$/,
    ))
  ) {
    const n = m[1] === 'off' || m[1] === 'zero' ? 0 : parseAmount(m[1]!);
    if (n !== null) return set({ key: 'crossfade', seconds: n });
  }
  const smart = onOff(s, 'smart shuffle');
  if (smart !== null) return set({ key: 'smartShuffle', on: smart });
  if (
    (m = s.match(
      /^(?:set |change |make )?(?:the )?(?:playback |audiobook |play )?speed(?: to| at)? (.+)$/,
    )) ??
    (m = s.match(/^play (?:at|in) (.+?)(?: speed)?$/)) ??
    (m = s.match(/^(normal|double) speed$/))
  ) {
    const rate = parseRate(m[1]!);
    if (rate !== null) return set({ key: 'speed', rate });
  }
  if (
    (m = s.match(
      /^(?:make |set )?(album|evolution) remix(?:es)?(?: length)?(?: to| should be| are| be)? (short|medium|long)(?:er)?$/,
    )) ??
    (m = s.match(/^(short|medium|long)(?:er)? (album|evolution) remix(?:es)?$/))
  ) {
    const kind = (m[1] === 'album' || m[1] === 'evolution' ? m[1] : m[2]) as 'album' | 'evolution';
    const length = (m[1] === kind ? m[2] : m[1]) as 'short' | 'medium' | 'long';
    return set({ key: 'remixLength', kind, length });
  }
  const online = onOff(s, '(?:internet|online)(?: lookups?| access| mode)?|lookups');
  if (online !== null) return set({ key: 'online', on: online });
  const studio = onOff(s, 'studio(?: mode)?|karaoke mode');
  if (studio !== null) return set({ key: 'studio', on: studio });
  const spoken = onOff(
    s,
    '(?:spoken|voice|audio) (?:replies|reply|responses|response|feedback|answers)|talking back|talk back|speaking|speech replies',
  );
  if (spoken !== null) return set({ key: 'spoken', on: spoken });
  if (
    /^(?:talk back|talk to me|speak to me|reply out loud|answer out loud|bol ke batao|bolke batao)$/.test(
      s,
    )
  )
    return set({ key: 'spoken', on: true });
  if (/^(?:stop talking|dont talk|be silent|no talking|quiet mode|chup raho|mat bolo)$/.test(s))
    return set({ key: 'spoken', on: false });
  return null;
}

// ---------- Phase 3: answers, follow-ups, removing things ----------

const YES =
  /^(?:yes|yeah|yea|yep|yup|sure|ok|okay|confirm|do it|go ahead|go for it|make it|please do|of course|absolutely|haan|han|haa|ha|ji|ji haan|haan ji|theek hai|thik hai|kar do|kardo|chalega|bilkul|haan kar do|yes do it|yes delete it|delete it|turn it on|turn it off)$/;
const NO =
  /^(?:no|nope|nah|cancel|cancel it|never mind|nevermind|dont|do not|not now|no thanks|nahi|nahin|nai|mat karo|rehne do|chhodo|chodo|leave it|forget it)$/;

const ORDINALS: [RegExp, number][] = [
  [/^(?:first|1st|one|1|pehla|pehli|pahla|pahli|top)$/, 0],
  [/^(?:second|2nd|two|2|dusra|doosra|dusri|doosri)$/, 1],
  [/^(?:third|3rd|three|3|teesra|tisra|teesri|tisri)$/, 2],
  [/^(?:last|bottom|akhri|aakhri|last wala)$/, -1],
];

/** "the second one", "number 2", "option three", "dusra wala" → 1. */
export function ordinal(s: string): number | null {
  const core = s
    .replace(
      /^(?:play |pick |choose |select |i want |i meant |i mean )?(?:the )?(?:number |option |no )?/,
      '',
    )
    .replace(/ (?:one|wala|vala|wali|vali|option|song|please)$/, '')
    .trim();
  for (const [re, i] of ORDINALS) if (re.test(core)) return i;
  return null;
}

function followUpRule(s: string): VoiceCommand | null {
  if (
    /^(?:play |shuffle )?(?:more |some more |other |all )?(?:songs |music |stuff |tracks )?(?:by|from) (?:him|her|them|this artist|this singer|this band|the same artist|the same singer)$/.test(
      s,
    ) ||
    /^(?:play |shuffle )?(?:this|the) (?:artist|singer|band)$/.test(s) ||
    /^(?:is|iss|isi) (?:singer|artist|band) (?:ke|ka|ki) (?:aur |or |sab |saare )?(?:gaane|gane|songs)(?: chalao| sunao| bajao| lagao)?$/.test(
      s,
    )
  )
    return { intent: 'playThis', what: 'artist', shuffle: true };
  if (
    /^(?:play |put on )?(?:this|the|the whole|this whole|this entire|the entire|the full) album$/.test(
      s,
    ) ||
    /^play (?:the )?(?:album|record) (?:this|it) (?:is )?(?:from|on)$/.test(s) ||
    /^(?:ye|yeh|is gaane ka) (?:pura |poora )?album (?:chalao|bajao|sunao|lagao)$/.test(s)
  )
    return { intent: 'playThis', what: 'album' };
  return null;
}

function removeRule(s: string): VoiceCommand | null {
  let m: RegExpMatchArray | null;
  if (/^(?:clear|empty|reset|wipe)(?: the| my)? queue$|^queue (?:clear|khali) karo$/.test(s))
    return { intent: 'clearQueue' };
  if (
    /^(?:remove|take|drop) (?:this|it|this song|that)(?: out)? (?:from|of) (?:the |my )?queue$|^(?:ise|isko|ye gaana) queue se hatao$/.test(
      s,
    )
  )
    return { intent: 'dequeue' };
  if (
    (m = s.match(
      /^(?:remove|take|delete|drop) (.+?) (?:from|out of|off) (?:my |the )?(.+?) (?:playlist|play list)$/,
    )) ||
    (m = s.match(
      /^(.+?) (?:ko )?(.+?) (?:playlist|play list) (?:se) (?:hatao|nikalo|hata do|nikal do)$/,
    ))
  ) {
    const what = subject(m[1]!);
    if (what) return { intent: 'removeFrom', what, playlist: m[2]! };
  }
  if (
    (m = s.match(
      /^(?:delete|erase|trash) (.+?)(?: (?:from|off) (?:my |the )?(?:library|phone|musica|device))?$/,
    )) ||
    (m = s.match(/^remove (.+?) (?:from|off) (?:my |the )?(?:library|phone|musica|device)$/)) ||
    (m = s.match(/^(.+?) (?:delete|hatao|mita do|delete kar do|delete karo)$/))
  ) {
    const what = subject(m[1]!);
    if (what) return { intent: 'delete', what };
  }
  return null;
}

/** Parses what was said. Unrecognized text comes back as `unknown`. */
export function parseCommand(text: string, awaiting: Awaiting = null): VoiceCommand {
  const s = normalize(text);
  if (!s) return { intent: 'unknown', text: '' };
  // Answers to the card come first ("stop" then means "no", "one" the first choice).
  if (awaiting === 'confirm' && (YES.test(s) || /^(?:yes|haan|ok|okay) /.test(s)))
    return { intent: 'yes' };
  if (awaiting && (NO.test(s) || /^(?:stop|no) /.test(s) || s === 'stop')) return { intent: 'no' };
  if (awaiting === 'choose') {
    const i = ordinal(s);
    if (i !== null) return { intent: 'pick', index: i };
  }
  if (HELP.test(s)) return { intent: 'help' };
  // Before transport: "stop after this song" isn't "stop".
  const sleep = sleepRule(s);
  if (sleep) return sleep;
  const rate = rateRule(s);
  if (rate) return rate;
  if (NOW_PLAYING.test(s)) return { intent: 'nowPlaying' };
  if (PAUSE.test(s)) return { intent: 'pause' };
  if (RESTART.test(s)) return { intent: 'restart' };
  const sk = seek(s);
  if (sk) return sk;
  if (NEXT.test(s)) return { intent: 'next' };
  if (PREVIOUS.test(s)) return { intent: 'previous' };
  if (SHUFFLE_ON.test(s)) return { intent: 'shuffle', on: true };
  if (SHUFFLE_OFF.test(s)) return { intent: 'shuffle', on: false };
  if (SHUFFLE_ALL.test(s)) return { intent: 'shuffleAll' };
  if (RESUME.test(s)) return { intent: 'resume' };
  if (REPEAT_OFF.test(s)) return { intent: 'repeat', mode: 'off' };
  if (REPEAT_ALL.test(s)) return { intent: 'repeat', mode: 'all' };
  if (REPEAT_ONE.test(s)) return { intent: 'repeat', mode: 'one' };
  if (LOVE_OFF.test(s)) return { intent: 'love', on: false };
  if (LOVE_ON.test(s)) return { intent: 'love', on: true };
  if (SHOW_LYRICS.test(s)) return { intent: 'lyrics', get: false };
  if (GET_LYRICS.test(s)) return { intent: 'lyrics', get: true };
  if (YES.test(s)) return { intent: 'yes' };
  if (NO.test(s)) return { intent: 'no' };
  return (
    followUpRule(s) ??
    removeRule(s) ??
    settingRule(s) ??
    createPlaylistRule(s) ??
    remixRule(s) ??
    radio(s) ??
    queue(s) ??
    addToPlaylistRule(s) ??
    navigateRule(s) ??
    karaokeRule(s) ??
    playRule(s) ?? { intent: 'unknown', text: s }
  );
}
