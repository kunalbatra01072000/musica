# musica

An offline music player for iOS and Android. Import your own files, organize and edit your library, and play it through a polished, animated UI. Everything stays on the device: no accounts and no network, unless you turn on the optional internet lookups (lyrics, artwork, genres, moods, years).

<p align="center"><img src="assets/icon.png" width="96" alt="musica icon" /></p>

## Features

- **Import:** multi-file picker, folder scan (Android SAF, plus iOS where the system supports it), Android "Share to musica" and "Open with", iOS "Open in musica". Files are **copied** into app storage and de-duplicated by SHA-256. Songs without an artist tag take the album artist (unless it's "Various Artists").
- **Formats:** MP3, AAC/M4A (incl. ALAC), WAV, FLAC.
- **Tags:** a built-in parser reads ID3v1/v2.2–2.4, MP4 atoms, FLAC Vorbis comments, WAV INFO/id3. It covers artwork, embedded lyrics (USLT/©lyr), track/disc numbers, and genres.
- **Library:** Songs, Albums, Artists, and Genres, with sorting, songs credited to several artists ("A, B", "A feat. B") listed under each, a "loved only" filter, and full-text search (SQLite FTS5, prefix and diacritic-insensitive).
- **Playback:** gapless native queue with shuffle and repeat, background audio, lock-screen and notification controls (play/pause/next/previous/seek) with the song's artwork (or a musica cover when it has none), and a queue you can reorder with drag-and-drop. The queue is restored on launch.
- **CarPlay:** plays through CarPlay's **Now Playing** screen with title, artist, artwork, play/pause, next/previous and scrubbing. A dedicated musica app on the car screen needs a paid Apple account (see [docs/INSTALL.md](docs/INSTALL.md#carplay)).
- **Android Auto:** full media app on the car screen. Browse Home (moods, special albums and mixes), Playlists, Albums and Artists; search; use voice ("play … on musica", "play sad songs on musica"); and see Now Playing with the queue. It works even when the phone app is closed ([setup](docs/INSTALL.md#android-auto)).
- **Voice assistant:** tap the mic above the tab bar and say what to play, in English or Hinglish: "play Kesariya", "Arijit ke gaane chalao", "play the album Divide", "play my gym playlist", "something chill", "play my Arijit evolution", "next", "pause", "skip 30 seconds", "start radio", "add this album to the queue", "love this song". Speech is turned into text on the phone (its own offline recognizer, or a one-time 57 MB Whisper model on phones without one, downloaded only when you agree), and names are matched by how they sound, so "are jeet sing" still finds Arijit Singh. The music gets quieter while you speak; a card shows what musica did, with Undo. Long-press the mic to type a command instead. It also makes playlists ("add this to my gym playlist"), remixes ("make an evolution of Arijit", after you confirm), shows or gets lyrics, starts karaoke ("sing this"), opens screens ("open stats") and changes settings ("crossfade 6 seconds"; internet lookups and Studio ask first). Spoken replies (Settings → Voice assistant) are off by default. It understands follow-ups ("play more by him", "add it to Road Trip"), answers on the card by voice ("yes", "the second one"), remembers which one you meant, and deletes songs or playlists only after you confirm.
- **Editing:** edit one or many tracks and albums, replace album artwork or give a song its own, set artist images and playlist covers, reorder an album's songs, add genres in bulk, and **reset to original** tags at any time. Edits live in the app DB only; your files are never modified.
- **Drag and drop:** long-press a song (or a selection) and drop it on an album or a playlist in the tray that slides up — best-matching albums first, a new album or playlist, or the full lists — with Undo for album moves (also in the ⋯ menu as **Move to album…**). Long-press an album or a playlist and drop it on the player to **Play next** or **Add to queue** (or play it, when nothing is playing).
- **Playlists:** manual playlists (multi-select from the whole library, drag to reorder) and **smart playlists** (rules with all/any, sort, and limit, plus a live match count).
- **Special albums:** On Repeat, Fresh, Rewind, Loved, Unheard, daily genre mixes, and decades.
- **Moods (v2):** "How are you feeling?" on Home plays **Feeling low** (slow and sad), **Chill**, **Happy**, **Dance** or **Energy** from your own library. The on-device analysis scores every song for happy, sad, relaxed, aggressive, party, danceable and acoustic (Essentia's mood models), and each mix keeps the best fits. Songs not analysed yet are matched by genre. Typing a feeling in Search ("sad", "workout", "chill") offers that mix, and smart playlists have a **Mood** rule.
- **Lyrics:** embedded and imported `.lrc` (auto-matched by file name or "Artist - Title", including `.lrc` files beside songs in an imported folder), with synced highlighting and tap-to-seek. A **sync editor** stamps plain lyrics line by line while the song plays. **Get lyrics** looks the song up on LRCLIB (free, mostly synced, a fraction of a second) when internet lookups are on; otherwise, or when it isn't found, it transcribes the song on the device with Whisper (one-time model download of 142 or 466 MB). **Lyrics for every song** (Settings) does the same in the background for songs without lyrics: online first, then the speech model if it's downloaded. Hindi and Hinglish lyrics are written in Roman script ("Tum hi ho"). The language is detected from the middle of the song, because intros are often instrumental.
- **Genre detection (v2):** an on-device model (Discogs-EffNet, TFLite) listens to a few seconds of each track. Songs without a genre get the detected main genre automatically (switchable), judged together with the rest of their album for consistency. Finer styles, and genres for songs you've already tagged, are offered as suggestions to accept or dismiss.
- **Radio & smart shuffle (v2):** "Start radio" from any song or album plays similar-sounding tracks from your library (using the same on-device audio embeddings); an artist's radio plays only that artist. Smart shuffle avoids back-to-back repeats of an artist and keeps the mood flowing.
- **Studio: karaoke (v3, opt-in):** turn on **Settings → Studio mode** and tap **Sing** on a song. musica removes the singer on the device (HT-Demucs, one-time 166 MB download), then plays the backing track with the lyrics wiping word by word, a notes lane that scores your pitch, key change, a guide-vocal level, and echo/reverb when monitoring through wired headphones. Songs get ready in the background (tap the mic and keep listening; a notification says when it's done), and the **Karaoke** screen lists songs ready to sing and the ones on the way. Takes are saved to **My recordings**, where you can rename them, give them a cover, re-mix the voice and music levels, play them (with the song's lyrics) in the player, or share them. **Record** covers the song without long instrumental intros and endings by default; the chip above it picks the whole song or any range of lines (**Lines**, or long-press a lyric), **Skip intro** jumps to the singing, and tapping a lyric line jumps there. Sung over the phone speaker, the guide vocal is muted while recording so the mic doesn't catch the singer (the mix still adds it at your level), and the take is lined up using the song the mic picked up; headphones give the cleanest take. **Sing over this** (on a recording) layers another voice on top (a harmony, a double, ad-libs): musica mixes the recording over the whole song into a backing, you sing over it in karaoke (in the first take's key, within the stretch of the song the first take covers, and without scoring), and the new voice is saved as a new recording, with its own levels and timing. Layers can be stacked. **Practice:** long-press a line → **Loop this line** (or a run of lines) to hear it over and over after a 3-2-1 count-in; **Learn it** fades the singer out over three passes. After a take, the summary shows each line in green, amber or red, your best line and the ones that need work, how much you sang on pitch, your range and timing, and your personal best for the song; **Save & practice these** loops the weak lines. **Voice effect** presets (Natural, Studio, Stage, Echo, Big hall, Dry) sit in Mix. On a saved take, **Re-sing a line** records just that line (with a few seconds of backing first) and splices it in with short crossfades (with Undo). **Duets:** mark lines as part A, B or both (or alternate verses), sing one part with the other part's lines on the right and the singer up, then **Sing the other part** on your recording. **Settings → Studio → Timing** measures each output's delay (speaker, headphones, each Bluetooth device) with a click test, so takes line up. **Share → Lyric video** makes a 9:16 MP4 with the artwork and the lyrics wiping over your recording. Albums and playlists have **Prepare all for karaoke**.
- **Remixes (v3):** pick songs (or a selection, an album or a playlist's songs) and musica mixes them into one continuous track, like a DJ would: it finds each song's tempo, beats, key and hook on the device, orders the songs so tempo, key and energy flow, plays the best part of each (how much depends on the song), and blends them on the beat with tempo rides, bass swaps, filter sweeps, echo-outs and risers, never moving a song's key. Songs prepared for karaoke can also join **mashups** (one song's vocals over another's beat). **Medley** (the Style option) plays just the hooks of up to 40 songs, cut hook to hook, and a **Decade megamix** ("The 2010s: Megamix") does that with a decade's most played songs, oldest first, showing each year. **Remix this song** (in a song's ⋯ menu) makes an **Extended mix**, a **Radio edit** or a 10–30 minute **Loop** of one song, cut on its own downbeats (nothing sped up or shifted). A **Journey** shapes a mix over time: **Workout** orders songs to a tempo ramp at your running cadence (warm-up, run, cool-down; half and double time count) and rides each toward the pace, **Party** peaks early and long, **Wind-down** gets calmer, slower, quieter and darker, ending in a slow fade. **DJ tricks** (Some by default, or Lots) add drop swaps (a song's build-up rolls into the next song's drop), stutter rolls before hard cuts and loop-outs (and, from build 16, vinyl brakes and spin-backs). **Your week in a mix** (a Home tile, or automatically every week while musica is open with **Settings → Remixes**) mixes the songs you played most in the last seven days; one is kept. **Mash up with…** (a song's ⋯ menu, with Studio on) sings one prepared song's vocals over another's music the whole way through, choruses lined up; partners are ranked by how well their keys and tempos fit, and keys are never shifted. **Sound** (New remix, Smart remix, Remix this song; from build 16 with reverb and crackle) makes a **Slowed + reverb** or **Sped up** version, the one opt-in exception that changes pitch (like a record at the wrong speed, and labelled so), or a **Lo-fi** one at the same pitch (muffled, a little room, vinyl crackle). **Album remix** turns a whole album into one mix (in its running order, or reordered to flow), and **Evolution remix** tells an artist's story with a song from each era, oldest first (tap a song to swap it for another from the same album or year, or remove it; **Change songs** on an evolution does the same later). In the player, a remix's cover follows the mix: it cross-fades to the song playing now, and an evolution shows each era's year, album and artist over it. You choose how long a remix is with a slider as you make it ("Under 1 min", "About 3 min"…, worked out for the songs you picked); album and evolution remixes are Short, Medium or Long (**Settings → Remixes**). Remixes are songs in the **musica Remixes** album, with a tracklist and **Remix again** for a new take; the player shows which song is playing in the mix, with the songs' synced lyrics moved to where they play. They're made in the background (a "Remixing" pill shows progress; musica says when one is ready). **Find release years** (online, opt-in) dates an artist's songs from MusicBrainz so evolution remixes can order them.
- **Wi‑Fi transfer (v2):** open the page shown on your phone in a PC browser on the same network, then drag in songs and `.lrc` files.
- **Home-screen widget (v2):** Now Playing with artwork and play/pause/skip (Android; iOS is experimental, see [docs/INSTALL.md](docs/INSTALL.md#home-screen-widget)).
- **Audiobooks & long tracks (v2):** chapters (ID3 CHAP, MP4 and Nero chapter lists), resume where you left off, ±15/30 s skips, and playback speed. Long files are detected automatically, or you can mark them yourself.
- **Crossfade (v2):** optional, 2–12 s.
- **Stats & Wrapped (v2):** listening time, top songs, artists and genres per week, month and year, plus an animated Wrapped story.
- **Library health (v2):** missing artwork, lyrics and genres; untitled or unknown-artist tracks; and duplicates (merge keeps plays and loves).
- **Online lookups (v2, opt-in):** off by default. When on, the app requests album artwork (iTunes, then Cover Art Archive), release years (MusicBrainz) and, with **Fill in missing info** (on by default with lookups), what songs are missing in the background: **lyrics** from LRCLIB (with **Lyrics for every song**), **mood** from ReccoBeats audio features (energy, danceability, valence, acousticness…), **genre** from MusicBrainz's curated album or artist genres (else iTunes) and the **album year**. **Redo genres & moods** (Settings ? Genres & moods) starts this over for every song. Only empty fields are filled; tags and your edits are never changed, and online moods take the place of the on-device mood model's. Songs no service knows are left to the on-device analysis, which still powers "sounds like" (radio, smart shuffle, remix order). Only song, album and artist names are sent. Apart from that, the only downloads are a Whisper model and the Studio singing model, and only when you ask for them.
- **Backup:** export a zip (library only, or library plus music) and restore it.
- **Design:** follows the phone's light or dark appearance; artwork-tinted player; spring animations; haptics; swipe actions (left: play next, right: love); respects Reduce Motion.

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
  lyrics/       LRC parser, sync editor helpers, Whisper transcription, background lyrics queue
  ml/           mel spectrogram, Discogs-EffNet inference, embeddings, genre suggestions, mood heads, analysis queue
  mood/         mood definitions (scores, search words, genre fallback) and playing a mood
  radio/        similarity radio and smart shuffle
  stats/        listening stats and Wrapped
  remix/        remixes: song analysis (tempo, beats, key, sections), the mix planner, the job and its screens
  voice/        voice assistant: English/Hinglish command grammar, sound-alike library matching, listening (on-device recognizer or Whisper), actions, mic and card
  health/       library health checks and duplicate merge
  online/       opt-in lookups: artwork (iTunes / Cover Art Archive), release years and genres (MusicBrainz), moods (ReccoBeats); background "fill in missing info"
  transfer/     Wi‑Fi upload page
  widgets/      home-screen widget layouts (expo-widgets) and the player → widget sync
  backup/       streaming zip export / restore
  lib/          bytes/text/png/color helpers, paths, maintenance
  ui/           design primitives, sheets, toasts, list items, reorderable list
  theme/        tokens + provider
modules/
  musica-auto/  Android-only native module: Media3 MediaLibraryService for Android Auto,
                a player facade that forwards commands to JS, and an artwork ContentProvider
  musica-media/ Android + iOS native module: decode audio to 16 kHz mono PCM, the Wi‑Fi
                upload server, and keep-awake
plugins/        local config plugins (Android-only widget config unless MUSICA_IOS_WIDGET=1)
assets/models/  Discogs-EffNet TFLite model (see its README for license and how it was converted)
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

Test feedback and what was done about each item is tracked in **[docs/REVIEWS.md](docs/REVIEWS.md)**.

## Credits

The genre and mood models are [Discogs-EffNet](https://essentia.upf.edu/models.html) and its mood classification heads by the Music Technology Group (Universitat Pompeu Fabra), licensed CC BY-NC-SA 4.0. That's fine for personal use, but not for a commercial release. Transcription uses [whisper.cpp](https://github.com/ggerganov/whisper.cpp) through whisper.rn. Studio's vocal separation is [HT-Demucs](https://github.com/facebookresearch/demucs) (MIT), run with ONNX Runtime.
