import { remixable, whyNoneRemixable } from '../remix/eligible';

describe('remix eligibility', () => {
  const none = new Set<number>();

  it('keeps remixes, audiobooks and songs under 45 s out', () => {
    expect(remixable({ id: 1, duration: 200 }, none)).toBe(true);
    expect(remixable({ id: 1, duration: 40 }, none)).toBe(false);
    expect(remixable({ id: 1, duration: 3600, longForm: 1 }, none)).toBe(false);
    expect(remixable({ id: 1, duration: 200 }, new Set([1]))).toBe(false);
  });

  it('says why nothing can be remixed', () => {
    const all = [
      { id: 1, duration: 40 },
      { id: 2, duration: 30 },
      { id: 3, duration: 5000, longForm: true },
      { id: 4, duration: 300 },
    ];
    expect(whyNoneRemixable(all, new Set([4]))).toBe(
      'Remixes need songs of 45 seconds or more. Left out: 2 songs under 45 seconds, 1 audiobook, 1 remix.',
    );
    expect(whyNoneRemixable([], none)).toBe('Import some music first.');
  });
});
