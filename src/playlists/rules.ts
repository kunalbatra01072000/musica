import type { Param } from '../db/types';
import { moodById, moodCondition, type MoodId } from '../mood/moods';

export type TextField =
  'title' | 'artist' | 'album' | 'albumArtist' | 'genre' | 'format' | 'composer';
export type NumberField = 'year' | 'duration' | 'playCount' | 'rating' | 'trackNo';
export type DateField = 'addedAt' | 'lastPlayedAt';
export type BoolField = 'favorite';
/** Value is a MoodId (src/mood/moods.ts). */
export type MoodField = 'mood';
export type RuleField = TextField | NumberField | DateField | BoolField | MoodField;

export type TextOp =
  'contains' | 'notContains' | 'is' | 'isNot' | 'startsWith' | 'isAnyOf' | 'isNoneOf';
export type NumberOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'between';
export type DateOp = 'inLast' | 'notInLast' | 'never';
export type BoolOp = 'isTrue' | 'isFalse';
export type RuleOp = TextOp | NumberOp | DateOp | BoolOp;

export interface Rule {
  field: RuleField;
  op: RuleOp;
  value?: string | number;
  /** Upper bound for `between`. */
  value2?: number;
  /** The values for `isAnyOf` / `isNoneOf` (each matched like `is`). */
  values?: string[];
}

export interface RuleGroup {
  match: 'all' | 'any';
  rules: (Rule | RuleGroup)[];
}

export type SortField =
  | 'title'
  | 'artist'
  | 'album'
  | 'year'
  | 'addedAt'
  | 'lastPlayedAt'
  | 'playCount'
  | 'duration'
  | 'random'
  /** Best fit for `sort.mood` first (mood mixes). */
  | 'mood';

export interface SmartRules {
  root: RuleGroup;
  sort?: { field: SortField; dir: 'asc' | 'desc'; mood?: MoodId };
  limit?: number;
}

export type FieldKind = 'text' | 'number' | 'date' | 'bool' | 'mood';

export const FIELD_KIND: Record<RuleField, FieldKind> = {
  title: 'text',
  artist: 'text',
  album: 'text',
  albumArtist: 'text',
  genre: 'text',
  format: 'text',
  composer: 'text',
  year: 'number',
  duration: 'number',
  playCount: 'number',
  rating: 'number',
  trackNo: 'number',
  addedAt: 'date',
  lastPlayedAt: 'date',
  favorite: 'bool',
  mood: 'mood',
};

export const OPS_BY_KIND: Record<FieldKind, RuleOp[]> = {
  text: ['contains', 'notContains', 'is', 'isNot', 'startsWith', 'isAnyOf', 'isNoneOf'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between'],
  date: ['inLast', 'notInLast', 'never'],
  bool: ['isTrue', 'isFalse'],
  mood: ['is', 'isNot', 'isAnyOf', 'isNoneOf'],
};

const COLUMN: Record<Exclude<RuleField, 'genre' | 'mood'>, string> = {
  title: 't.title',
  artist: 'ar.name',
  album: 'al.title',
  albumArtist: 'aa.name',
  format: 't.format',
  composer: 't.composer',
  year: 't.year',
  duration: 't.duration',
  playCount: 't.play_count',
  rating: 't.rating',
  trackNo: 't.track_no',
  addedAt: 't.added_at',
  lastPlayedAt: 't.last_played_at',
  favorite: 't.favorite',
};

const SORT_SQL: Record<Exclude<SortField, 'random' | 'mood'>, string> = {
  title: 't.title COLLATE NOCASE',
  artist: 'ar.name COLLATE NOCASE',
  album: 'al.title COLLATE NOCASE',
  year: 't.year',
  addedAt: 't.added_at',
  lastPlayedAt: 't.last_played_at',
  playCount: 't.play_count',
  duration: 't.duration',
};

const DAY_MS = 86_400_000;
export const isGroup = (r: Rule | RuleGroup): r is RuleGroup => 'rules' in r;

/** Ops that take several values (`Rule.values`). */
export const isMultiOp = (op: RuleOp) => op === 'isAnyOf' || op === 'isNoneOf';
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export interface Compiled {
  where: string;
  params: Param[];
  orderBy: string;
  limit?: number;
}

function compileRule(rule: Rule, params: Param[], now: number): string {
  const kind = FIELD_KIND[rule.field];
  if (!kind) throw new Error(`Unknown field ${rule.field}`);
  const v = rule.value;

  if (isMultiOp(rule.op)) {
    if (kind !== 'text' && kind !== 'mood')
      throw new Error(`Invalid op ${rule.op} for ${rule.field}`);
    const values = (rule.values ?? []).map((x) => String(x)).filter((x) => x.trim());
    if (!values.length) throw new Error(`Pick at least one ${rule.field}`);
    // Each value matches exactly as an "is" rule would (case, artist credits, picked moods).
    const any = values.map((value) =>
      compileRule({ field: rule.field, op: 'is', value }, params, now),
    );
    const or = any.length === 1 ? any[0]! : `(${any.join(' OR ')})`;
    return rule.op === 'isAnyOf' ? or : `NOT ${or}`;
  }

  if (rule.field === 'genre' || rule.field === 'artist') {
    // Matches when any of the track's genres / credited artists does.
    const sub = (cond: string) =>
      rule.field === 'genre'
        ? `EXISTS (SELECT 1 FROM track_genres tg JOIN genres g ON g.id = tg.genre_id WHERE tg.track_id = t.id AND ${cond})`
        : `EXISTS (SELECT 1 FROM track_artists ta JOIN artists g ON g.id = ta.artist_id WHERE ta.track_id = t.id AND ${cond})`;
    const s = String(v ?? '');
    switch (rule.op) {
      case 'is':
        params.push(s);
        return sub('g.name = ? COLLATE NOCASE');
      case 'isNot':
        params.push(s);
        return `NOT ${sub('g.name = ? COLLATE NOCASE')}`;
      case 'contains':
        params.push(`%${escapeLike(s)}%`);
        return sub("g.name LIKE ? ESCAPE '\\'");
      case 'notContains':
        params.push(`%${escapeLike(s)}%`);
        return `NOT ${sub("g.name LIKE ? ESCAPE '\\'")}`;
      case 'startsWith':
        params.push(`${escapeLike(s)}%`);
        return sub("g.name LIKE ? ESCAPE '\\'");
    }
    throw new Error(`Invalid op ${rule.op} for ${rule.field}`);
  }

  if (rule.field === 'mood') {
    const mood = moodById(String(v ?? ''));
    if (!mood) throw new Error('Pick a mood');
    if (rule.op === 'is') return moodCondition(mood);
    if (rule.op === 'isNot') return `NOT ${moodCondition(mood)}`;
    throw new Error(`Invalid op ${rule.op} for mood`);
  }

  const col = COLUMN[rule.field];
  switch (kind) {
    case 'text': {
      const s = String(v ?? '');
      const c = `COALESCE(${col}, '')`;
      switch (rule.op) {
        case 'contains':
          params.push(`%${escapeLike(s)}%`);
          return `${c} LIKE ? ESCAPE '\\'`;
        case 'notContains':
          params.push(`%${escapeLike(s)}%`);
          return `${c} NOT LIKE ? ESCAPE '\\'`;
        case 'startsWith':
          params.push(`${escapeLike(s)}%`);
          return `${c} LIKE ? ESCAPE '\\'`;
        case 'is':
          params.push(s);
          return `${c} = ? COLLATE NOCASE`;
        case 'isNot':
          params.push(s);
          return `${c} <> ? COLLATE NOCASE`;
      }
      break;
    }
    case 'number': {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new Error(`Invalid number for ${rule.field}`);
      const ops: Partial<Record<RuleOp, string>> = {
        eq: '=',
        neq: '<>',
        gt: '>',
        gte: '>=',
        lt: '<',
        lte: '<=',
      };
      if (rule.op === 'between') {
        const n2 = Number(rule.value2);
        if (!Number.isFinite(n2)) throw new Error('between needs two values');
        params.push(Math.min(n, n2), Math.max(n, n2));
        return `${col} BETWEEN ? AND ?`;
      }
      const sqlOp = ops[rule.op];
      if (sqlOp) {
        params.push(n);
        return `${col} ${sqlOp} ?`;
      }
      break;
    }
    case 'date': {
      if (rule.op === 'never') return `${col} IS NULL`;
      const days = Number(v);
      if (!Number.isFinite(days)) throw new Error(`Invalid days for ${rule.field}`);
      params.push(now - days * DAY_MS);
      if (rule.op === 'inLast') return `${col} >= ?`;
      if (rule.op === 'notInLast') return `(${col} IS NULL OR ${col} < ?)`;
      break;
    }
    case 'bool':
      if (rule.op === 'isTrue') return `${col} = 1`;
      if (rule.op === 'isFalse') return `${col} = 0`;
      break;
  }
  throw new Error(`Invalid op ${rule.op} for ${rule.field}`);
}

function compileGroup(group: RuleGroup, params: Param[], now: number): string {
  const parts = group.rules.map((r) =>
    isGroup(r) ? compileGroup(r, params, now) : compileRule(r, params, now),
  );
  if (!parts.length) return '1';
  return `(${parts.join(group.match === 'all' ? ' AND ' : ' OR ')})`;
}

/** Deterministic shuffle key: stable for a given seed, changes when the seed changes. */
export const randomOrder = (seed: number) =>
  `((t.id * 2654435761 + ${Math.floor(Math.abs(seed)) % 1000003}) % 1000003)`;

export function compileRules(rules: SmartRules, now = Date.now(), seed = 0): Compiled {
  const params: Param[] = [];
  const where = compileGroup(rules.root, params, now);
  const sort = rules.sort ?? { field: 'title', dir: 'asc' };
  const dir = sort.dir === 'desc' ? 'DESC' : 'ASC';
  const mood = sort.field === 'mood' ? moodById(sort.mood ?? '') : undefined;
  if (sort.field === 'mood' && !mood) throw new Error('Pick a mood to sort by');
  const orderBy =
    sort.field === 'random'
      ? randomOrder(seed)
      : sort.field === 'mood'
        ? // A mood you picked for the song comes first; songs matched by genre (no mood scores
          // yet) sit in the middle.
          `CASE WHEN t.mood_user = '${mood!.id}' THEN 2 ELSE COALESCE((SELECT ${mood!.score} FROM track_mood m WHERE m.track_id = t.id AND m.happy IS NOT NULL), 0.5) END DESC, ${randomOrder(seed)}`
        : `${SORT_SQL[sort.field]} ${dir}${sort.field === 'lastPlayedAt' ? ' NULLS LAST' : ''}, t.id ${dir}`;
  const limit = rules.limit && rules.limit > 0 ? Math.floor(rules.limit) : undefined;
  return { where, params, orderBy, limit };
}

export function validateRules(rules: SmartRules): string | null {
  try {
    compileRules(rules);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** Human readable one-line summary, e.g. "Genre is Rock · Year 1990–1999". */
export const OP_LABEL: Record<RuleOp, string> = {
  contains: 'contains',
  notContains: "doesn't contain",
  is: 'is',
  isNot: 'is not',
  startsWith: 'starts with',
  isAnyOf: 'is any of',
  isNoneOf: 'is none of',
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  between: 'between',
  inLast: 'in last',
  notInLast: 'not in last',
  never: 'never',
  isTrue: 'yes',
  isFalse: 'no',
};

export const FIELD_LABEL: Record<RuleField, string> = {
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  albumArtist: 'Album artist',
  genre: 'Genre',
  format: 'Format',
  composer: 'Composer',
  year: 'Year',
  duration: 'Length (s)',
  playCount: 'Plays',
  rating: 'Rating',
  trackNo: 'Track #',
  addedAt: 'Added',
  lastPlayedAt: 'Last played',
  favorite: 'Favorite',
  mood: 'Mood',
};

/** A rule in words ("Artist is any of Demi Lovato, Katy Perry"), for summaries. */
export function describeRule(r: Rule): string {
  const label = FIELD_LABEL[r.field];
  const show = (v: string | number | undefined) =>
    r.field === 'mood' ? (moodById(String(v ?? ''))?.title ?? String(v ?? '')) : String(v ?? '');
  if (isMultiOp(r.op)) return `${label} ${OP_LABEL[r.op]} ${(r.values ?? []).map(show).join(', ')}`;
  switch (r.op) {
    case 'isTrue':
    case 'isFalse':
      return `${label}: ${OP_LABEL[r.op]}`;
    case 'between':
      return `${label} ${r.value}–${r.value2}`;
    case 'inLast':
    case 'notInLast':
      return `${label} ${OP_LABEL[r.op]} ${r.value} days`;
    case 'never':
      return `${label}: never`;
    default:
      return `${label} ${OP_LABEL[r.op]} ${show(r.value)}`;
  }
}

/** Rules in words: all of them joined with " · ", any of them with " or " (groups in brackets). */
export function describeRules(g: RuleGroup, nested = false): string {
  const parts = g.rules.map((r) => (isGroup(r) ? describeRules(r, true) : describeRule(r)));
  const text = parts.join(g.match === 'all' ? ' · ' : ' or ');
  return nested && parts.length > 1 ? `(${text})` : text;
}
