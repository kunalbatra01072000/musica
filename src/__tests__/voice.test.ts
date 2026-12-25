import { insertTrack, setTrackGenres, upsertAlbum, upsertArtist } from '../db/repos/library';
import { createPlaylist } from '../db/repos/playlists';
import { parseCommand } from '../voice/grammar';
import { matchOption, matchScore, prepare, soundKey } from '../voice/phonetic';
import {
  decide,
  type EntityRow,
  hintNames,
  loadEntities,
  rank,
  VoiceIndex,
} from '../voice/resolve';
import corpus from './fixtures/voice-corpus.json';
import { testDb } from './fixtures/db';

describe('voice grammar', () => {
  it.each(corpus as [string, Record<string, unknown>][])('%s', (text, expected) => {
    expect(parseCommand(text)).toMatchObject(expected);
  });

  it('answers the card when it asked something', () => {
    expect(parseCommand('yes', 'confirm')).toEqual({ intent: 'yes' });
    expect(parseCommand('okay do it', 'confirm')).toEqual({ intent: 'yes' });
    expect(parseCommand('haan', 'confirm')).toEqual({ intent: 'yes' });
    expect(parseCommand('stop', 'confirm')).toEqual({ intent: 'no' });
    expect(parseCommand('no wait', 'confirm')).toEqual({ intent: 'no' });
    expect(parseCommand('stop')).toEqual({ intent: 'pause' });
    expect(parseCommand('the second one', 'choose')).toEqual({ intent: 'pick', index: 1 });
    expect(parseCommand('number three', 'choose')).toEqual({ intent: 'pick', index: 2 });
    expect(parseCommand('pehla wala', 'choose')).toEqual({ intent: 'pick', index: 0 });
    expect(parseCommand('the last one', 'choose')).toEqual({ intent: 'pick', index: -1 });
    expect(parseCommand('one', 'choose')).toEqual({ intent: 'pick', index: 0 });
    expect(parseCommand('cancel', 'choose')).toEqual({ intent: 'no' });
    // Not an answer: a new command still works while the card waits.
    expect(parseCommand('next song', 'choose')).toEqual({ intent: 'next' });
  });
});

describe('voice choices by name', () => {
  const options = [
    { title: 'Solo', subtitle: 'Clean Bandit · What Is Love? · 2018' },
    { title: 'Solo', subtitle: 'Frank Ocean · Blonde · 2016' },
  ];
  it('picks the option a reply names', () => {
    expect(matchOption(options, 'the 2018 one')).toBe(0);
    expect(matchOption(options, 'the frank ocean one')).toBe(1);
    expect(matchOption(options, 'blonde wala')).toBe(1);
    expect(matchOption(options, 'solo')).toBe(-1);
    expect(matchOption(options, 'zzz')).toBe(-1);
  });
});

describe('recognizer hints', () => {
  it('put the playing artist first, then playlists, recent and most played', () => {
    const index = new VoiceIndex([
      { kind: 'artist', id: 1, name: 'Arijit Singh', plays: 100, recent: 1 },
      { kind: 'artist', id: 2, name: 'Coldplay', plays: 5, recent: 50 },
      { kind: 'album', id: 1, name: 'Divide (Deluxe)', plays: 30 },
      { kind: 'playlist', id: 1, name: 'Gym' },
      { kind: 'song', id: 1, name: 'Yellow', plays: 1 },
    ]);
    expect(hintNames(index, ['Ed Sheeran', 'Arijit Singh'])).toEqual([
      'Ed Sheeran',
      'Arijit Singh',
      'Gym',
      'Coldplay',
      'Divide',
      'Yellow',
    ]);
    expect(hintNames(index, [], 2)).toEqual(['Gym', 'Coldplay']);
  });
});

describe('voice name matching', () => {
  it('hears names the way recognizers spell them', () => {
    expect(soundKey('Arijit Singh')).toBe(soundKey('are jeet sing'));
    expect(soundKey('Kesariya')).toBe(soundKey('kesaria'));
    expect(soundKey('Taylor Swift')).toBe(soundKey('tailor swift'));
    expect(soundKey('Coldplay')).toBe(soundKey('cold play'));
    expect(matchScore(prepare('are jeet sing'), prepare('Arijit Singh'))).toBeGreaterThan(0.9);
    expect(matchScore(prepare('beyonce'), prepare('Beyoncé'))).toBe(1);
    expect(matchScore(prepare('zzz'), prepare('Arijit Singh'))).toBeLessThan(0.6);
  });
});

const LIBRARY: EntityRow[] = [
  { kind: 'song', id: 1, name: 'Kesariya (From "Brahmastra")', artist: 'Arijit Singh', plays: 40 },
  { kind: 'song', id: 2, name: 'Tum Hi Ho', artist: 'Arijit Singh', plays: 12 },
  { kind: 'song', id: 3, name: 'Tu Hi Hai', artist: 'Arijit Singh', plays: 0 },
  { kind: 'song', id: 4, name: 'Perfect', artist: 'Ed Sheeran', plays: 5 },
  { kind: 'song', id: 5, name: 'Perfect', artist: 'One Direction', plays: 1 },
  { kind: 'song', id: 6, name: 'Shape of You', artist: 'Ed Sheeran', plays: 9 },
  { kind: 'song', id: 7, name: 'Stand By Me', artist: 'Ben E. King', plays: 2 },
  { kind: 'song', id: 8, name: 'Yellow', artist: 'Coldplay', plays: 3 },
  { kind: 'album', id: 1, name: 'Divide', artist: 'Ed Sheeran', plays: 20, count: 12 },
  { kind: 'album', id: 2, name: 'Kesariya', artist: 'Arijit Singh', plays: 40, count: 1 },
  { kind: 'artist', id: 1, name: 'Arijit Singh', plays: 60 },
  { kind: 'artist', id: 2, name: 'Ed Sheeran', plays: 30 },
  { kind: 'artist', id: 3, name: 'Coldplay', plays: 3 },
  { kind: 'playlist', id: 1, name: 'Gym', plays: 0 },
  {
    kind: 'remix',
    id: 20,
    name: 'Arijit Singh: Evolution',
    artist: 'musica',
    alts: ['Arijit Singh evolution', 'Arijit Singh remix'],
    scoped: ['Arijit Singh'],
  },
  { kind: 'genre', id: 1, name: 'Rock', plays: 4 },
];

describe('voice resolver', () => {
  const index = new VoiceIndex(LIBRARY);
  const pick = (q: string, kinds: Parameters<typeof rank>[2] = 'any', by?: string) =>
    decide(rank(index, q, kinds, by));
  const matched = (q: string, kinds: Parameters<typeof rank>[2] = 'any', by?: string) => {
    const d = pick(q, kinds, by);
    return d.kind === 'match' ? `${d.entity.kind}:${d.entity.id}` : d.kind;
  };

  it('plays exact and misheard names', () => {
    expect(matched('kesariya')).toBe('song:1');
    expect(matched('kesaria')).toBe('song:1');
    expect(matched('arijit singh')).toBe('artist:1');
    expect(matched('arijit', ['artist', 'genre'])).toBe('artist:1');
    expect(matched('are jeet sing')).toBe('artist:1');
    expect(matched('cold play')).toBe('artist:3');
    expect(matched('shape of you')).toBe('song:6');
    expect(matched('divide', ['album'])).toBe('album:1');
    expect(matched('gym', ['playlist'])).toBe('playlist:1');
    expect(matched('arijit', ['remix'])).toBe('remix:20');
    expect(matched('rock', ['artist', 'genre'])).toBe('genre:1');
  });

  it('uses "by" to pick between songs with the same title', () => {
    expect(pick('perfect').kind).toBe('choose');
    expect(matched('perfect', ['song', 'album'], 'ed sheeran')).toBe('song:4');
    expect(matched('perfect', ['song', 'album'], 'one direction')).toBe('song:5');
  });

  it('asks when names are about as close, and gives up on nonsense', () => {
    expect(matched('tu hi ho')).toBe('song:2');
    expect(pick('zzzz qqq').kind).toBe('none');
  });
});

describe('voice index from the library', () => {
  it('loads songs, albums, artists, playlists and genres', async () => {
    const db = await testDb();
    const artistId = await upsertArtist(db, 'Arijit Singh');
    const al = await upsertAlbum(db, {
      title: 'Aashiqui 2',
      albumArtist: 'Arijit Singh',
      year: 2013,
      addedAt: 1,
    });
    const id = await insertTrack(db, {
      filePath: 'music/a.mp3',
      fileHash: 'a',
      originalName: 'a.mp3',
      format: 'mp3',
      size: 1,
      duration: 200,
      title: 'Tum Hi Ho',
      artistId,
      albumId: al.id,
      addedAt: 1,
      originalTags: {
        title: 'Tum Hi Ho',
        artist: 'Arijit Singh',
        album: 'Aashiqui 2',
        albumArtist: 'Arijit Singh',
        genres: ['Bollywood'],
        trackNo: null,
        discNo: null,
        year: 2013,
        composer: null,
      },
    });
    await setTrackGenres(db, id, ['Bollywood']);
    await createPlaylist(db, 'Road Trip', 'manual');
    const rows = await loadEntities(db);
    expect(rows.map((r) => `${r.kind}:${r.name}`).sort()).toEqual([
      'album:Aashiqui 2',
      'artist:Arijit Singh',
      'genre:Bollywood',
      'playlist:Road Trip',
      'song:Tum Hi Ho',
    ]);
    const d = decide(rank(new VoiceIndex(rows), 'tum hi ho', 'any'));
    expect(d).toMatchObject({ kind: 'match', entity: { kind: 'song', id } });
  });
});
