import { micHiddenAfterScroll, useChrome } from '../ui/chrome';

describe('voice mic steps aside while scrolling', () => {
  const content = 3000;
  const view = 800;

  it('hides when scrolling down and comes back when scrolling up', () => {
    expect(micHiddenAfterScroll(200, 260, content, view)).toBe(true);
    expect(micHiddenAfterScroll(900, 860, content, view)).toBe(false);
  });

  it('ignores small jitters', () => {
    expect(micHiddenAfterScroll(500, 508, content, view)).toBeNull();
    expect(micHiddenAfterScroll(500, 492, content, view)).toBeNull();
  });

  it('shows near the top and at the end, where the padding leaves room for it', () => {
    expect(micHiddenAfterScroll(0, 30, content, view)).toBe(false);
    expect(micHiddenAfterScroll(2100, 2200, content, view)).toBe(false);
  });

  it('starts visible', () => {
    expect(useChrome.getState().micHidden).toBe(false);
  });
});
