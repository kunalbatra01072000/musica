import type { Clip, Lane, RemixPlan } from './plan';

/**
 * Sounds for a finished plan, chosen by the user. Slowed + reverb and Sped up play everything
 * slower / faster with the pitch following, like a record at the wrong speed: the one explicit,
 * opt-in exception to remixes never shifting a song's key (the maker says "changes pitch"). Lo-fi
 * keeps the pitch: muffled highs, a little room and vinyl crackle.
 */
export type Sound = 'slowed' | 'spedup' | 'lofi';

export const SOUNDS: Record<
  Sound,
  { label: string; title: string; speed: number; hint: string; changesPitch: boolean }
> = {
  slowed: {
    label: 'Slowed + reverb',
    title: 'Slowed + Reverb',
    speed: 0.85,
    hint: 'changes pitch: about 3 semitones lower, with a big room',
    changesPitch: true,
  },
  spedup: {
    label: 'Sped up',
    title: 'Sped Up',
    speed: 1.2,
    hint: 'changes pitch: about 3 semitones higher',
    changesPitch: true,
  },
  lofi: {
    label: 'Lo-fi',
    title: 'Lo-fi',
    speed: 1,
    hint: 'same pitch: muffled, a little room, vinyl crackle',
    changesPitch: false,
  },
};

/** Semitones a speed moves the pitch (12·log2). */
export const semitonesFor = (speed: number) => Math.round(1200 * Math.log2(speed)) / 100;

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** `plan` with the sound applied (a new plan; the input is left as it is). */
export function applySound(
  plan: RemixPlan,
  sound: Sound,
  features: { reverb?: boolean; crackle?: boolean } = {},
): RemixPlan {
  const s = SOUNDS[sound];
  const f = s.speed;
  const time = (t: number) => r3(t / f);
  const lane = (l: Lane): Lane => l.map(([t, v]) => [time(t), v]);
  const semitones = f !== 1 ? semitonesFor(f) : 0;
  const wet = sound === 'slowed' ? 0.32 : sound === 'lofi' ? 0.1 : 0;
  const clips = plan.clips.map((c): Clip => {
    const out: Clip = {
      ...c,
      at: time(c.at),
      rate: c.rate.map(([x, v]) => [x, r4(v * f)]),
      vol: lane(c.vol),
      hp: lane(c.hp),
      lp: lane(c.lp),
      bass: lane(c.bass),
      echo: lane(c.echo),
      echoDelay: r3(c.echoDelay / f),
    };
    if (c.tape) {
      out.len = c.len !== undefined ? r3(c.len / f) : undefined;
      out.speed = c.speed?.map(([t, v]) => [time(t), r4(v * f)]);
    } else if (semitones) out.semitones = semitones;
    if (wet && features.reverb) out.reverb = [[out.at, wet]];
    if (sound === 'lofi') {
      // Muffled highs and thinner lows, whatever the transitions do.
      out.lp = out.lp.length ? out.lp.map(([t, v]) => [t, Math.min(v, 3400)]) : [[out.at, 3400]];
      out.hp = out.hp.length ? out.hp.map(([t, v]) => [t, Math.max(v, 100)]) : [[out.at, 100]];
    }
    return out;
  });
  const duration = r3(plan.duration / f + (wet && features.reverb ? 2 : 0));
  const fx = plan.fx.map((x) => ({ ...x, at: time(x.at), length: r3(x.length / f) }));
  if (sound === 'lofi' && features.crackle)
    fx.push({ type: 'crackle', at: 0, length: duration, gain: 1 });
  return {
    ...plan,
    recipe: { ...plan.recipe, sound },
    duration,
    clips,
    fx,
    chapters: plan.chapters.map((c) => ({ ...c, at: time(c.at) })),
  };
}
