import { foldText } from '../db/repos/library';

/**
 * Fuzzy name matching for voice commands. Speech recognizers spell names the way they sound
 * ("Are jeet sing" for "Arijit Singh", "Kesaria" for "Kesariya"), so names are compared by a
 * Hinglish-tolerant sound key as well as by spelling.
 */

export const fold = foldText;

/**
 * A rough sound key of a word or phrase (spaces ignored): consonants only after the first letter,
 * with the usual English/Hinglish spelling variants made equal (ph/f, w/v, z/j, kh/k, sh/s, ee/i…).
 */
export function soundKey(text: string): string {
  let w = fold(text).replace(/ /g, '');
  if (!w) return '';
  if (/^\d+$/.test(w)) return w;
  w = w
    .replace(/chh|ch/g, 'C')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/sh/g, 's')
    .replace(/([kgbdtjp])h/g, '$1')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/C/g, 'c')
    .replace(/z/g, 'j')
    .replace(/w/g, 'v');
  const first = w[0]!;
  // After the first letter, vowels (and y/h, mostly vowel sounds in transliterated names) drop.
  const rest = w.slice(1).replace(/[aeiouyh]/g, '');
  const head = 'aeiouy'.includes(first) ? 'a' : first;
  return (head + rest).replace(/(.)\1+/g, '$1');
}

/** Jaro-Winkler similarity (0–1). */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (!la || !lb) return 0;
  const range = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  const ma = new Array<boolean>(la).fill(false);
  const mb = new Array<boolean>(lb).fill(false);
  let matches = 0;
  for (let i = 0; i < la; i++) {
    const lo = Math.max(0, i - range);
    const hi = Math.min(lb - 1, i + range);
    for (let j = lo; j <= hi; j++) {
      if (mb[j] || a[i] !== b[j]) continue;
      ma[i] = mb[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let k = 0;
  let trans = 0;
  for (let i = 0; i < la; i++) {
    if (!ma[i]) continue;
    while (!mb[k]) k++;
    if (a[i] !== b[k]) trans++;
    k++;
  }
  const m = matches;
  const jaro = (m / la + m / lb + (m - trans / 2) / m) / 3;
  let prefix = 0;
  while (prefix < 4 && prefix < la && prefix < lb && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** A name prepared for matching. */
export interface Prepared {
  folded: string;
  compact: string;
  key: string;
  tokens: string[];
  tokenKeys: string[];
}

/** Drops "(From …)", "[Remastered]", "- Live" and "feat. …" so the core title matches. */
export function coreTitle(name: string): string {
  return name
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/i, ' ')
    .replace(/\s+-\s+.*$/, ' ')
    .trim();
}

export function prepare(name: string): Prepared {
  const folded = fold(name);
  const tokens = folded ? folded.split(' ') : [];
  return {
    folded,
    compact: folded.replace(/ /g, ''),
    key: soundKey(folded),
    tokens,
    tokenKeys: tokens.map(soundKey),
  };
}

function tokenScore(q: Prepared, n: Prepared): number {
  if (!q.tokens.length || !n.tokens.length) return 0;
  let sum = 0;
  let covered = 0;
  const used = new Set<number>();
  for (let i = 0; i < q.tokens.length; i++) {
    const qt = q.tokens[i]!;
    const qk = q.tokenKeys[i]!;
    let best = 0;
    let bestJ = -1;
    for (let j = 0; j < n.tokens.length; j++) {
      const nt = n.tokens[j]!;
      let s = jaroWinkler(qt, nt);
      if (qk.length >= 2 && qk === n.tokenKeys[j]) s = Math.max(s, 0.92);
      // Short words must match exactly: "hi" is not "ho".
      if (Math.min(qt.length, nt.length) <= 2 && qt !== nt) s = Math.min(s, 0.5);
      if (s > best) {
        best = s;
        bestJ = j;
      }
    }
    sum += best;
    if (best >= 0.85 && !used.has(bestJ)) {
      used.add(bestJ);
      covered++;
    }
  }
  const avg = sum / q.tokens.length;
  const coverage = covered / n.tokens.length;
  return 0.75 * avg + 0.25 * coverage;
}

/** How well a spoken query matches a name (0–1). */
export function matchScore(q: Prepared, n: Prepared): number {
  if (!q.folded || !n.folded) return 0;
  if (q.folded === n.folded) return 1;
  if (q.compact === n.compact) return 0.98;
  let s = jaroWinkler(q.compact, n.compact);
  // Long names heard only in part score low with plain Jaro-Winkler.
  s = Math.max(s, tokenScore(q, n) * 0.97);
  if (q.key.length >= 3 && q.key === n.key) s = Math.max(s, 0.93);
  else if (q.key.length >= 4 && n.key.length >= 4) s = Math.max(s, jaroWinkler(q.key, n.key) * 0.9);
  return Math.min(s, 0.97);
}

/**
 * A choice named rather than counted ("the Ed Sheeran one", "the 2018 one"): the index of the
 * option it clearly matches by title or by a part of its subtitle, or -1.
 */
export function matchOption(
  options: { title: string; subtitle?: string | null }[],
  text: string,
): number {
  const said = prepare(
    text
      .toLowerCase()
      .replace(
        /\b(?:the|that|this|one|wala|vala|wali|by|from|version|song|i meant|i mean|play)\b/g,
        ' ',
      )
      .replace(/\s+/g, ' ')
      .trim(),
  );
  if (!said.folded) return -1;
  const scores = options.map((o) => {
    const parts = [o.title, ...(o.subtitle ?? '').split(' · '), `${o.title} ${o.subtitle ?? ''}`];
    return Math.max(...parts.filter(Boolean).map((p) => matchScore(said, prepare(p))));
  });
  const best = Math.max(...scores);
  const i = scores.indexOf(best);
  if (best < 0.8 || scores.some((s, j) => j !== i && s > best - 0.05)) return -1;
  return i;
}
