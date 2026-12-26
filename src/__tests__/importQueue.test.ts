import { enqueueImport, useImport, whenImported } from '../import/queue';
import { useToast } from '../store/toast';

jest.mock('../import/deviceEnv', () => ({ deviceEnv: async () => ({ db: {} }) }));
jest.mock('../import/destination', () => ({ placeImported: async () => false }));
jest.mock('../import/pipeline', () => ({
  importOne: async (_env: unknown, item: { name: string }) =>
    item.name.startsWith('broken')
      ? { status: 'invalid', reason: 'Not a WAVE file' }
      : { status: 'added', trackId: 1, albumId: 1 },
}));

const settled = async () => {
  for (let i = 0; i < 50 && useImport.getState().running; i++)
    await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
};

describe('import summary', () => {
  it('keeps the skipped Details when lyrics beside the songs are matched afterwards', async () => {
    enqueueImport([
      { uri: 'a', name: 'song.mp3' },
      { uri: 'b', name: 'broken.wav' },
    ]);
    // As a folder import does for the .lrc files next to the songs.
    whenImported(async () => 'Lyrics added to 1 song');
    await settled();
    const t = useToast.getState().toast!;
    expect(t.message).toBe('1 added · 1 skipped · Lyrics added to 1 song');
    expect(t.action?.label).toBe('Details');
  });

  it('shows the follow-up on its own when no import is running', async () => {
    whenImported(() => 'Lyrics added to 2 songs');
    await settled();
    expect(useToast.getState().toast!.message).toBe('Lyrics added to 2 songs');
  });
});
