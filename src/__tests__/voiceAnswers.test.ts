import type { Outcome } from '../voice/find';
import type { VoiceCommand } from '../voice/grammar';

/** What the stubbed command runner returns next, and what it was asked. */
const mockNext: { outcome: Outcome | null; seen: VoiceCommand[] } = { outcome: null, seen: [] };

jest.mock('../voice/listen', () => ({
  fallBackToUsEnglish: () => false,
  listenSystem: jest.fn(),
  listenWhisper: jest.fn(),
  offlineLanguage: async () => null,
}));
jest.mock('expo-audio', () => ({
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
}));
jest.mock('../lyrics/generate', () => ({
  downloadVoiceModel: jest.fn(),
  generatorAvailable: () => false,
  VOICE_MODEL: { mb: 57 },
  voiceModelReady: () => false,
}));
jest.mock('../native/speech', () => ({ offlineRecognizer: () => false, Speech: null }));
jest.mock('../player/engine', () => ({
  duckPlayback: jest.fn(),
  restoreAudioMode: async () => undefined,
}));
jest.mock('../ui/primitives', () => ({
  haptic: { tap: jest.fn(), success: jest.fn(), warning: jest.fn() },
}));
jest.mock('../voice/speak', () => ({ say: jest.fn(), stopSpeaking: jest.fn() }));
jest.mock('../voice/prefs', () => ({
  loadVoicePrefs: async () => undefined,
  useVoicePrefs: { getState: () => ({ spoken: false }) },
}));
jest.mock('../db/client', () => ({ openDb: async () => ({}) }));
jest.mock('../voice/actions', () => ({
  runCommand: async (cmd: VoiceCommand) => {
    mockNext.seen.push(cmd);
    const o = mockNext.outcome;
    mockNext.outcome = null;
    return o ?? { kind: 'done', result: { title: 'ran', icon: 'play' } };
  },
}));

/* eslint-disable import/first */
import { closeVoice, runText } from '../voice/controller';
import { useVoice } from '../voice/store';
/* eslint-enable import/first */

const done = (title: string): Outcome => ({ kind: 'done', result: { title, icon: 'play' } });

function chooseOf(names: string[], picked: string[]): Outcome {
  return {
    kind: 'choose',
    prompt: 'Which “solo”?',
    options: names.map((title, i) => ({
      title: 'Solo',
      subtitle: title,
      icon: 'musical-note',
      run: async () => {
        picked.push(`${i}:${title}`);
      },
    })),
  };
}

describe('voice card answers (typed like spoken)', () => {
  beforeEach(() => {
    closeVoice();
    mockNext.seen = [];
  });

  it('"the second one", "number one", "the last one" and a name pick exactly that choice', async () => {
    const picked: string[] = [];
    const names = [
      'Clean Bandit · What Is Love? · 2018',
      'Frank Ocean · Blonde · 2016',
      'Iyaz · 2010',
    ];
    for (const [reply, want] of [
      ['the second one', '1:Frank Ocean · Blonde · 2016'],
      ['number one', '0:Clean Bandit · What Is Love? · 2018'],
      ['the last one', '2:Iyaz · 2010'],
      ['teesra wala', '2:Iyaz · 2010'],
      ['the frank ocean one', '1:Frank Ocean · Blonde · 2016'],
    ] as const) {
      mockNext.outcome = chooseOf(names, picked);
      await runText('play solo');
      expect(useVoice.getState().phase).toBe('choose');
      await runText(reply);
      expect(picked.at(-1)).toBe(want);
    }
    // Answers never reached the command runner as new commands.
    expect(mockNext.seen.map((c) => c.intent)).toEqual(['play', 'play', 'play', 'play', 'play']);
  });

  it('"yes" runs the confirmed command once; "no" runs nothing', async () => {
    const ran: string[] = [];
    const confirm = (label: string): Outcome => ({
      kind: 'confirm',
      title: `Delete “${label}”?`,
      confirm: 'Delete',
      icon: 'trash',
      destructive: true,
      run: async () => {
        ran.push(label);
        return done(`Deleted ${label}`);
      },
    });

    mockNext.outcome = confirm('Solo');
    await runText('delete this song');
    expect(useVoice.getState().phase).toBe('confirm');
    await runText('yes');
    expect(ran).toEqual(['Solo']);
    expect(useVoice.getState().result?.title).toBe('Deleted Solo');
    // Nothing is waiting any more: a second "yes" doesn't delete again.
    await runText('yes');
    expect(ran).toEqual(['Solo']);

    mockNext.outcome = confirm('Perfect');
    await runText('delete perfect');
    await runText('no');
    expect(ran).toEqual(['Solo']);
    expect(useVoice.getState().result?.title).toBe('Cancelled');

    mockNext.outcome = confirm('Yellow');
    await runText('delete yellow');
    await runText('haan kar do');
    expect(ran).toEqual(['Solo', 'Yellow']);
  });

  it('an out-of-range number keeps the choices and says so', async () => {
    const picked: string[] = [];
    mockNext.outcome = chooseOf(['A', 'B'], picked);
    await runText('play solo');
    await runText('the third one');
    expect(picked).toEqual([]);
    expect(useVoice.getState().error).toBe('There are only 2 to choose from');
  });
});
