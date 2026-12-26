import { dismissTip, loadTips, resetTips, tipVisible, useTips } from '../ui/tips';

const mockStore = new Map<string, string>();
jest.mock('../db/client', () => ({
  openDb: async () => ({
    get: async (_sql: string, [key]: [string]) =>
      mockStore.has(key) ? { value: mockStore.get(key) } : null,
    run: async (_sql: string, [key, value]: [string, string]) => {
      mockStore.set(key, value);
      return { changes: 1 };
    },
  }),
}));

const flush = () => new Promise((r) => setImmediate(r));

describe('one-time tips', () => {
  it('shows a tip until it is dismissed, remembers that, and can show them all again', async () => {
    expect(tipVisible(useTips.getState(), 'songSwipe')).toBe(false); // not loaded yet
    await loadTips();
    expect(tipVisible(useTips.getState(), 'songSwipe')).toBe(true);
    dismissTip('songSwipe');
    await flush();
    expect(tipVisible(useTips.getState(), 'songSwipe')).toBe(false);
    expect(tipVisible(useTips.getState(), 'mic')).toBe(true);
    expect(JSON.parse(mockStore.get('tips.seen')!)).toEqual(['songSwipe']);
    resetTips();
    await flush();
    expect(tipVisible(useTips.getState(), 'songSwipe')).toBe(true);
    expect(JSON.parse(mockStore.get('tips.seen')!)).toEqual([]);
  });
});
