/**
 * Devanagari → Roman ("Hinglish") the way Hindi lyrics are usually written online:
 * "बेख़याली में भी तेरा ही ख़याल आए" → "Bekhyali mein bhi tera hi khayal aaye".
 *
 * Rule-based: consonants carry an inherent "a" that Hindi drops at the end of words and, by
 * Ohala's rule, between a vowel-consonant and a consonant-vowel (समझना → samajhna).
 */

const CONSONANTS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', ळ: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h',
  // Precomposed nukta letters (Urdu sounds).
  क़: 'q', ख़: 'kh', ग़: 'gh', ज़: 'z', ड़: 'd', ढ़: 'dh', फ़: 'f', य़: 'y',
};

/** Consonant + nukta (़) written as two code points. */
const NUKTA: Record<string, string> = { क: 'q', ख: 'kh', ग: 'gh', ज: 'z', ड: 'd', ढ: 'dh', फ: 'f' };

const VOWELS: Record<string, string> = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ऋ: 'ri',
  ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o', ऍ: 'e',
};

// Long ā is "aa" as a letter (आज → aaj) but "a" as a vowel sign (तेरा → tera), as usually written.
const MATRAS: Record<string, string> = {
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
};

const VIRAMA = '्';
const NUKTA_SIGN = '़';
const ANUSVARA = 'ं';
const CHANDRABINDU = 'ँ';
const VISARGA = 'ः';
const LABIALS = new Set(['p', 'ph', 'b', 'bh', 'm', 'f']);

const DEVANAGARI = /[\u0900-\u097F]/;

/** True if the text has any Devanagari. */
export const hasDevanagari = (s: string) => DEVANAGARI.test(s);

/** One written syllable: a consonant (or none) and its vowel. */
interface Unit {
  /** Roman consonant, '' for a bare vowel. */
  c: string;
  /** null = inherent "a"; '' = no vowel (virama); otherwise the vowel. */
  v: string | null;
  /** Joined to the next consonant with a virama (first half of a conjunct). */
  joined: boolean;
  nasal: boolean;
  /** Anusvara (ं) closes the syllable with a nasal consonant; chandrabindu (ँ) only nasalises. */
  anusvara: boolean;
  visarga: boolean;
  /** Inherent "a" dropped by schwa deletion. */
  dropped: boolean;
}

function units(word: string): Unit[] {
  const out: Unit[] = [];
  const chars = Array.from(word);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const last = out[out.length - 1];
    if (ch === '\u091E' && last?.c === 'j' && last.joined) {
      // ज्ञ is said "gy": ज्ञान → gyan.
      last.c = 'g';
      out.push({ c: 'y', v: null, joined: false, nasal: false, anusvara: false, visarga: false, dropped: false });
    } else if (CONSONANTS[ch] !== undefined) {
      let c = CONSONANTS[ch]!;
      if (chars[i + 1] === NUKTA_SIGN && NUKTA[ch]) {
        c = NUKTA[ch]!;
        i++;
      }
      out.push({ c, v: null, joined: false, nasal: false, anusvara: false, visarga: false, dropped: false });
    } else if (ch === NUKTA_SIGN) {
      // Nukta on a letter without an Urdu sound: ignore.
    } else if (MATRAS[ch] !== undefined && last && last.c && last.v === null) {
      last.v = MATRAS[ch]!;
    } else if (ch === VIRAMA && last && last.c) {
      last.v = '';
      last.joined = true;
    } else if ((ch === ANUSVARA || ch === CHANDRABINDU) && last) {
      last.nasal = true;
      last.anusvara = ch === ANUSVARA;
    } else if (ch === VISARGA && last) {
      last.visarga = true;
    } else if (VOWELS[ch] !== undefined) {
      out.push({ c: '', v: VOWELS[ch]!, joined: false, nasal: false, anusvara: false, visarga: false, dropped: false });
    }
  }
  // A virama at the very end (rare) isn't a conjunct.
  const end = out[out.length - 1];
  if (end?.joined) end.joined = false;
  return out;
}

/** Where the inherent "a" is silent. */
function deleteSchwas(u: Unit[]): void {
  const n = u.length;
  if (n < 2) return;
  const voiced = (x: Unit | undefined) => !!x && (x.v === null ? !x.dropped : x.v !== '');
  // End of word: तेरा keeps its ā, but तुम, दिल, दर्द lose the final a (not in मित्र, वाक्य).
  const last = u[n - 1]!;
  const beforeLast = u[n - 2]!;
  const keepsA = beforeLast.joined && (last.c === 'r' || last.c === 'y' || last.c === 'v');
  if (last.c && last.v === null && !last.nasal && !keepsA) last.dropped = true;
  // Inside the word, right to left: V C [a] C V → V C C V, unless that makes a cluster of three.
  for (let i = n - 2; i >= 1; i--) {
    const x = u[i]!;
    const prev = u[i - 1]!;
    const next = u[i + 1]!;
    if (!x.c || x.v !== null || x.nasal || x.visarga) continue;
    if (prev.joined || !voiced(prev) || prev.anusvara || prev.visarga) continue;
    if (!next.c || !voiced(next) || next.joined) continue;
    x.dropped = true;
  }
}

function romanWord(word: string): string {
  const u = units(word);
  if (!u.length) return word;
  deleteSchwas(u);
  let out = '';
  for (let i = 0; i < u.length; i++) {
    const x = u[i]!;
    const next = u[i + 1];
    let v = x.v === null ? (x.dropped ? '' : 'a') : x.v;
    // A bare vowel straight after another vowel glides: आए → aaye, गई → gayi.
    if (!x.c && i > 0 && out && /[aeiou]$/.test(out) && (v === 'e' || v === 'i' || v === 'ai')) v = `y${v}`;
    out += x.c + v;
    if (x.nasal) {
      if (!v) out += 'n';
      else if (v === 'e' && !next) out = `${out.slice(0, -1)}ein`; // में → mein
      else out += next && LABIALS.has(next.c) ? 'm' : 'n';
    }
    if (x.visarga) out += 'h';
  }
  // Long ā is "aa" at the start of a word (आज → aaj) and "a" elsewhere (तेरा → tera).
  return u[0]!.c === '' && u[0]!.v === 'aa' ? out : out;
}

/** Transliterates every Devanagari word in `text`; anything else is kept as it is. */
export function romanizeHindi(text: string, capitalize = true): string {
  if (!hasDevanagari(text)) return text;
  const out = text
    .replace(/[\u0900-\u097F]+/g, (w) => {
      const digits = w.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
      return digits.replace(/[^\u0964\u0965०-९\d]+/g, romanWord);
    })
    .replace(/[।॥]/g, '.');
  return capitalize ? out.charAt(0).toUpperCase() + out.slice(1) : out;
}
