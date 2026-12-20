import { openDb } from '../db/client';
import { collectionTracks, moodCollection } from '../playlists/collections';
import { playTracks } from '../player/engine';
import { toast } from '../store/toast';
import type { Mood } from './moods';

/** Shuffles the songs that fit a mood. */
export async function playMood(mood: Mood): Promise<void> {
  const tracks = await collectionTracks(await openDb(), moodCollection(mood));
  if (!tracks.length) {
    toast(`No songs fit “${mood.title}” yet`, mood.icon);
    return;
  }
  await playTracks(tracks, 0, { shuffle: true, context: mood.title });
}
