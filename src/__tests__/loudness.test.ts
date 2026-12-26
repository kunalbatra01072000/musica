import {
  blockEnergies,
  integratedLoudness,
  levelGain,
  loudnessFromReplayGain,
  parseGainDb,
  trackLevel,
} from '../player/loudness';

const SR = 16000;
const sine = (freq: number, amp: number, seconds: number, sr = SR) =>
  Float32Array.from(
    { length: Math.round(seconds * sr) },
    (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / sr),
  );

describe('loudness (BS.1770)', () => {
  it('reads a full-scale 1 kHz sine at about -3 LUFS, at 16 and 48 kHz', () => {
    // BS.1770's reference: a 0 dBFS 1 kHz sine in one channel reads -3.01 LKFS.
    for (const sr of [16000, 48000]) {
      const l = integratedLoudness(blockEnergies(sine(1000, 1, 3, sr), sr))!;
      expect(l).toBeGreaterThan(-3.4);
      expect(l).toBeLessThan(-2.4);
    }
  });

  it('drops 20 dB for a sine 20 dB quieter', () => {
    const loud = integratedLoudness(blockEnergies(sine(1000, 1, 3), SR))!;
    const quiet = integratedLoudness(blockEnergies(sine(1000, 0.1, 3), SR))!;
    expect(loud - quiet).toBeCloseTo(20, 0);
  });

  it('ignores silence (absolute gate) and quiet stretches (relative gate)', () => {
    const tone = blockEnergies(sine(1000, 0.5, 3), SR);
    const silence = blockEnergies(new Float32Array(SR * 3), SR);
    const hush = blockEnergies(sine(1000, 0.005, 3), SR);
    const alone = integratedLoudness(tone)!;
    expect(integratedLoudness([...tone, ...silence])).toBeCloseTo(alone, 1);
    expect(integratedLoudness([...tone, ...hush])).toBeCloseTo(alone, 1);
    expect(integratedLoudness(silence)).toBeNull();
  });
});

describe('levelling gain', () => {
  it('turns loud songs down to the target and leaves quiet ones alone', () => {
    expect(levelGain(-8)).toBeCloseTo(10 ** (-6 / 20));
    expect(levelGain(-14)).toBe(1);
    expect(levelGain(-20)).toBe(1);
    expect(levelGain(null)).toBe(1);
    // Never more than 12 dB down.
    expect(levelGain(5)).toBeCloseTo(10 ** (-12 / 20));
  });

  it('uses the album loudness in album mode', () => {
    const t = { loudness: -8, albumLoudness: -11 };
    expect(trackLevel(t, 'off')).toBe(1);
    expect(trackLevel(t, 'song')).toBeCloseTo(levelGain(-8));
    expect(trackLevel(t, 'album')).toBeCloseTo(levelGain(-11));
    expect(trackLevel({ loudness: -8 }, 'album')).toBeCloseTo(levelGain(-8));
  });

  it('reads ReplayGain values', () => {
    expect(parseGainDb('-6.48 dB')).toBe(-6.48);
    expect(parseGainDb('+2.1 dB')).toBe(2.1);
    expect(parseGainDb('-3.5')).toBe(-3.5);
    expect(parseGainDb('loud')).toBeNull();
    expect(loudnessFromReplayGain(-6)).toBe(-12);
  });
});
