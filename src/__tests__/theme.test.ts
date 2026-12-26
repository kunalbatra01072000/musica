import { contrast } from '../lib/color';
import { buttonColors, dark, light } from '../theme/tokens';

describe('theme contrast', () => {
  it.each([
    ['light', light],
    ['dark', dark],
  ])('%s secondary text passes AA and tertiary stays readable on every surface', (_, c) => {
    for (const bg of [c.bg, c.surface, c.elevated]) {
      expect(contrast(c.textSecondary, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.textTertiary, bg)).toBeGreaterThanOrEqual(3.9);
    }
  });

  it('player buttons are white on the always-dark player, whatever the app theme', () => {
    const playerBg = '#1B1B24';
    for (const theme of [light, dark])
      for (const kind of ['secondary', 'ghost'] as const) {
        const { fg } = buttonColors(kind, theme, true);
        expect(contrast(fg, playerBg)).toBeGreaterThanOrEqual(7);
      }
    // The bug: light-theme secondary text on the dark player.
    expect(contrast(buttonColors('secondary', light).fg, playerBg)).toBeLessThan(2);
  });
});
