# musica

An offline music player for iOS and Android. Import your own files, organize and edit your library, and play it through a polished, animated UI. Everything stays on the device: no accounts, no network.

<p align="center"><img src="assets/icon.png" width="96" alt="musica icon" /></p>

## Features

- **Import:** multi-file picker, folder scan (Android SAF, plus iOS where the system supports it), Android "Share to musica" and "Open with", iOS "Open in musica". Files are **copied** into app storage and de-duplicated by SHA-256.
- **Formats:** MP3, AAC/M4A (incl. ALAC), WAV, FLAC.
- **Tags:** a built-in parser reads ID3v1/v2.2–2.4, MP4 atoms, FLAC Vorbis comments, WAV INFO/id3. It covers artwork, embedded lyrics (USLT/©lyr), track/disc numbers, and genres.
- **Library:** Songs, Albums, Artists, and Genres, with sorting, a "loved only" filter, and full-text search (SQLite FTS5, prefix and diacritic-insensitive).
- **Playback:** gapless native queue with shuffle and repeat, background audio, lock-screen and notification controls (play/pause/next/previous/seek) with the song's artwork (or a musica cover when it has none), and a queue you can reorder with drag-and-drop. The queue is restored on launch.
- **CarPlay:** plays through CarPlay's **Now Playing** screen with title, artist, artwork, play/pause, next/previous and scrubbing. A dedicated musica app on the car screen needs a paid Apple account (see [docs/INSTALL.md](docs/INSTALL.md#carplay)).
- **Android Auto:** full media app on the car screen. Browse Home (special albums and mixes), Playlists, Albums and Artists; search; use voice ("play … on musica"); and see Now Playing with the queue. It works even when the phone app is closed ([setup](docs/INSTALL.md#android-auto)).
- **Editing:** edit one or many tracks and albums, replace album artwork or give a song its own, set artist images and playlist covers, reorder an album's songs, add genres in bulk, and **reset to original** tags at any time. Edits live in the app DB only; your files are never modified.
- **Drag to album:** long-press a song (or a selection) and drop it on an album in the tray that slides up — best matches first, a new album, or the full list — with Undo. Also in the ⋯ menu as **Move to album…**.
- **Playlists:** manual playlists (multi-select from the whole library, drag to reorder) and **smart playlists** (rules with all/any, sort, and limit, plus a live match count).
- **Special albums:** On Repeat, Fresh, Rewind, Loved, Unheard, daily genre mixes, and decades.
- **Lyrics:** embedded and imported `.lrc` (auto-matched by file name or "Artist - Title"), with synced highlighting and tap-to-seek.
- **Backup:** export a zip (library only, or library plus music) and restore it.
- **Design:** light, dark, or system theme; artwork-tinted player; spring animations; haptics; swipe actions (left: play next, right: love); respects Reduce Motion.

## Stack

Expo SDK 58 (React Native 0.88, New Architecture), TypeScript strict, expo-router, expo-audio (`AudioPlaylist`), expo-sqlite, expo-file-system, Reanimated 4, Gesture Handler 3, FlashList, zustand, and fflate.

```
src/
  app/          routes (tabs, detail screens, modal editors, +native-intent)
  db/           migrations (schema + FTS triggers), repositories, expo-sqlite adapter
  tags/         ID3 / MP4 / FLAC / WAV parsers (random-access, no full-file reads)
  import/       pipeline (pure, injectable), device env, background queue, sources
  player/       engine (windowed native playlist), store, queue ops, play counting, UI
  auto/         Android Auto browse tree, play resolution, and the bridge to modules/musica-auto
  playlists/    smart-rule → SQL compiler, special albums
  lyrics/       LRC parser
  backup/       streaming zip export / restore
  lib/          bytes/text/png/color helpers, paths, maintenance
  ui/           design primitives, sheets, toasts, list items, reorderable list
  theme/        tokens + provider
modules/
  musica-auto/  Android-only native module: Media3 MediaLibraryService for Android Auto,
                a player facade that forwards commands to JS, and an artwork ContentProvider
```

## Develop

```powershell
npm install
npm start            # Metro for the dev client (see docs/INSTALL.md)
npm test             # Jest unit tests (tags, DB/FTS, rules, import, queue, lyrics, color)
npm run typecheck
npm run lint
npm run android:local  # build + install on an Android emulator/phone from Windows (see docs/INSTALL.md)
```

Tests use Node's built-in `node:sqlite`, so the real migrations, FTS5 triggers, and SQL run in CI too.

## Build & install (free)

Builds run on GitHub Actions. You sideload the iPhone build with a free Apple ID through Sideloadly, and install the Android APK directly. See **[docs/INSTALL.md](docs/INSTALL.md)**.

## Roadmap

- **Phase 2:** on-device ML genre suggestions (mel-spectrogram features + TFLite/Core ML native module).
