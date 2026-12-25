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
  | { intent: 'nowPlaying' }
  | { intent: 'help' }
  | { intent: 'unknown'; text: string };

const DEVANAGARI = /[\u0900-\u097F]/;

const PREFIX =
  /^(hey musica|hi musica|ok musica|okay musica|musica|hey|ok|okay|please|kindly|can you|could you|would you|will you|i want to|i wanna|i d like to|id like to|i would like to|lets|let us  |just|go ahead and|zara|jara|ab|now|and then)\s+/;
  const SUFFIX = /\s+(please|plz|pls|for me|on musica|in musica|yaar|yar|na|zara|ji)$/;

/** Lowercase, accents and punctuation folded, Devanagari romanized, politeness trimmed. */
export function normalize(text: string): string {
  let s = DEVANAGARI.test(text) ? romanizeHindi(text, false) : text;
  // "what's" → "whats", "90's" → "90s", "Arijit's" → "arijits".
  s = fold(s.replace(/['’`]/g, ''));
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(PREFIX, '').replace(SUFFIX, '').trim();
  }
  return s;
}

// ---------- Numbers ("thirty seconds", "tees second") ----------

const UNITS: Record<string, number> = {
  a: 1, an: 1, one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, paanch: 5,
  panch: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, das: 10, eleven: 11, twelve: 12,
  fifteen: 15, pandrah: 15, pandra: 15, twenty: 20, bees: 20, thirty: 30, tees: 30, forty: 40,
  chalis: 40, chaalis: 40, fifty: 50, pachas: 50, pachaas: 50, sixty: 60, ninety: 90,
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
const HINGLISH_FILLER = /\b(wale|vale|wala|vala|wali|vali|gaane|gane|gaana|gana|kuch|koi|ke|ki|ka|sunao|chalao|bajao|lagao|aur|songs?|music|tracks?)\b/g;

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
  sixties: 1960, seventies: 1970, eighties: 1980, nineties: 1990,
};

function collectionOf(q: string): string | null {
  const s = q
    .replace(/\b(my|the|all|songs?|music|tracks?|gaane|gane|gaana|gana|wale|vale|ke|ki|ka|some|me|kuch|hits|from)\b/g, ' ')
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
  for (let prev = ''; prev !== q; ) {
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
  if ((m = q.match(/^(?:the\s+)?album\s+(?:called\s+|named\s+)?(.+)$/)) || (m = q.match(/^(?:the\s+)?(.+?)\s+(?:album|ka album|wala album|vala album)$/)))
    return strip({ intent: 'play', query: m[1]!, kinds: ['album'], ...base });
  if ((m = q.match(/^(?:the\s+)?(?:playlist|play list)\s+(?:called\s+|named\s+)?(.+)$/)) || (m = q.match(/^(?:the\s+)?(.+?)\s+(?:playlist|play list)$/)))
    return strip({ intent: 'play', query: m[1]!, kinds: ['playlist'], ...base });
  if ((m = q.match(/^(?:the\s+)?(?:remix|evolution|evolution remix|album remix|mix)\s+(?:of\s+|for\s+)?(.+)$/)) || (m = q.match(/^(?:the\s+)?(.+?)\s+(?:remix|evolution|evolution remix|album remix|mix|mashup)$/)))
    return strip({ intent: 'play', query: m[1]!, kinds: ['remix'], ...base });
  if (!opts.at || opts.at === 'now') {
    const key = collectionOf(q);
    if (key) return { intent: 'collection', key };
    const mood = moodOf(q);
    if (mood) return { intent: 'mood', mood };
  }
  if ((m = q.match(/^(?:the\s+)?(?:artist|singer|band)\s+(.+)$/)) || (m = q.match(/^(?:songs?|music|tracks?|gaane|gane|hits)\s+(?:by|of|from)\s+(.+)$/)))
    return strip({ intent: 'play', query: m[1]!, kinds: ['artist'], ...base });
  if ((m = q.match(/^(.+?)\s+(?:ke|ki|ka)\s+(?:gaane|gane|gaana|gana|songs?|hits|music)$/)) || (m = q.match(/^(.+?)\s+(?:songs|music|tracks|hits)$/)))
    return strip({ intent: 'play', query: m[1]!, kinds: ['artist', 'genre'], ...base });
  if ((m = q.match(/^(.+?)\s+(?:by|from)\s+(.+)$/)))
    return strip({ intent: 'play', query: m[1]!.replace(/^the\s+(?:song\s+)?/, ''), kinds: ['song', 'album'], by: m[2]!, ...base });
  if ((m = q.match(/^(?:the\s+)?(?:song|track|gaana|gana)\s+(.+)$/)) || (m = q.match(/^(.+?)\s+(?:song|track|wala gaana|vala gaana|gaana|gana)$/)))
    return strip({ intent: 'play', query: m[1]!, kinds: ['song'], ...base });
  return strip({ intent: 'play', query: q, kinds: 'any', ...base });
}

// ---------- Rules ----------

const HINDI_PLAY =
  '(?:chalao|chala do|chalado|chala de|chalaiye|bajao|baja do|bajado|baja de|bajaiye|lagao|laga do|lagado|laga de|lagaiye|sunao|suna do|sunado|sunaiye|play karo|play kar do|play kardo|play kariye|chalu karo|sunna hai|sunni hai|sunna chahta hu|sunna chahti hu)';
const PLAY_VERB =
  '(?:play|put on|listen to|i want to hear|i wanna hear|i want to listen to|start playing|play me|bajao|chalao|sunao|lagao)';

const re = (s: string) => new RegExp(`^(?:${s})$`);

const HELP = re('help|what can (?:i|you) (?:say|do|ask)|what can i ask|commands|voice commands|kya kya bol sakte hain|kya bol sakta hu|madad');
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
const REPEAT_ALL = re('(?:repeat|loop) (?:all|everything|the queue|queue|the playlist|this playlist|the album|this album|all songs)');
const REPEAT_OFF = re(
  'repeat off|turn off repeat|turn repeat off|stop repeating|no repeat|dont repeat|disable repeat|repeat band karo|loop off|stop looping|no more repeat',
);
const LOVE_ON = re(
  '(?:i )?(?:really )?(?:love|like|heart|favorite|favourite)(?: this| it| this song| this one| the song| this track| current song)?|add (?:this |it |this song )?to (?:my )?(?:loved|loved songs|favorites|favourites|liked songs)|(?:mujhe )?(?:ye|yeh) gaana pasand (?:hai|aaya)',
);
const LOVE_OFF = re(
  'unlove|unlike|unheart|unfavorite|unfavourite|(?:unlove|unlike) (?:this|it|this song)|remove (?:this |it |this song )?from (?:my )?(?:loved|loved songs|favorites|favourites|liked songs)|i dont (?:like|love) (?:this|it)(?: song)?',
);

const UNIT = '(seconds?|secs?|minutes?|mins?)';

function seek(s: string): VoiceCommand | null {
  const m =
    s.match(new RegExp(`^(?:skip|jump|go|fast forward|forward|move|rewind|go back|back|aage|peeche|piche|skip ahead|skip forward|skip back|jump ahead|jump back)(?: ahead| forward| back| backward| backwards)?(?: by)? (.+?) ${UNIT}(?: (ahead|forward|back|backward|backwards|aage|peeche|piche))?(?: (?:karo|kar do|jao))?$`)) ??
    s.match(new RegExp(`^(.+?) ${UNIT} (?:ahead|forward|back|backward|backwards|aage|peeche|piche)(?: (?:karo|kar do|jao|skip karo))?$`));
  if (!m) return null;
  const n = parseAmount(m[1]!);
  if (n === null) return null;
  const seconds = /^min/.test(m[2]!) ? n * 60 : n;
  const back = /\b(rewind|back|backward|backwards|peeche|piche)\b/.test(s);
  return { intent: 'seek', by: back ? -seconds : seconds };
}

function radio(s: string): VoiceCommand | null {
  const CURRENT = /^(?:this|this song|this one|that|it|the current song|current song|this track)$/;
  const withQuery = (q: string): VoiceCommand => (CURRENT.test(q) ? { intent: 'radio' } : { intent: 'radio', query: q });
  let m: RegExpMatchArray | null;
  if (/^(?:start |play )?(?:a |the )?(?:song )?radio$|^radio (?:chalao|start karo|shuru karo)$/.test(s)) return { intent: 'radio' };
  if ((m = s.match(/^(?:start |play )?(?:a |the )?radio (?:for|from|of|based on|like|with) (.+)$/))) return withQuery(m[1]!);
  if ((m = s.match(/^(?:play |start )?(?:more |some )?(?:songs|music|something|stuff|tracks) like (.+)$/))) return withQuery(m[1]!);
  if (/^(?:aise|aisa|aese|is jaise|isi tarah ke|iske jaise) (?:aur )?(?:gaane|gane|songs)(?: .*)?$/.test(s)) return { intent: 'radio' };
  if ((m = s.match(/^(.+?) (?:jaise|jaisa|jesa|jese) (?:aur )?(?:gaane|gane|songs)(?: .*)?$/))) return withQuery(m[1]!);
  if ((m = s.match(/^(?:start |play )?(.+?) radio(?: (?:chalao|start karo|lagao))?$/))) return withQuery(m[1]!);
  return null;
}

function queue(s: string): VoiceCommand | null {
  let m: RegExpMatchArray | null;
  if ((m = s.match(new RegExp(`^${PLAY_VERB} (.+?) (?:next|after this|after this song|baad mein|iske baad)$`)))) return play(m[1]!, { at: 'next' });
  if ((m = s.match(/^(?:add|put) (.+?) (?:to|in|on|into) (?:the |my )?queue$/))) return play(m[1]!, { at: 'end' });
  if ((m = s.match(/^queue (?:up )?(.+)$/))) return play(m[1]!, { at: 'end' });
  if ((m = s.match(/^(.+?) (?:queue|kyu) (?:me|mein|mai) (?:daalo|dalo|daal do|add karo|lagao)$/))) return play(m[1]!, { at: 'end' });
  if ((m = s.match(/^(.+?) (?:iske baad|baad mein) (?:chalao|bajao|lagao|sunao)$/))) return play(m[1]!, { at: 'next' });
  return null;
}

function playRule(s: string): VoiceCommand | null {
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^shuffle (.+)$/)) || (m = s.match(/^(.+?) shuffle (?:karo|kar do|me chalao|mein chalao|pe chalao|par chalao)$/)))
    return play(m[1]!, { shuffle: true });
  if ((m = s.match(new RegExp(`^${PLAY_VERB} (.+)$`)))) return play(m[1]!);
  if ((m = s.match(new RegExp(`^(.+?) ${HINDI_PLAY}$`)))) return play(m[1]!);
  return null;
}

/** Parses what was said. Unrecognized text comes back as `unknown`. */
export function parseCommand(text: string): VoiceCommand {
  const s = normalize(text);
  if (!s) return { intent: 'unknown', text: '' };
  if (HELP.test(s)) return { intent: 'help' };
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
  return radio(s) ?? queue(s) ?? playRule(s) ?? { intent: 'unknown', text: s };
}
