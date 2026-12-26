This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building (no EAS — $0)

This project deliberately avoids paid services. Native builds run on GitHub Actions (`.github/workflows/ios.yml` → unsigned IPA sideloaded with a free Apple ID via Sideloadly; `.github/workflows/android.yml` → APK). `APP_VARIANT=development` builds the dev client with a `.dev` bundle ID. See `docs/INSTALL.md`.

Native changes (new packages with native code, `app.config.ts` edits) require a new CI build + reinstall, so prefer JS-only solutions and Expo modules already installed.

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.config.ts` and config plugins.
- Expo Go only includes its bundled native modules. This app runs in its own dev client (see above).
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md
- Shared values: use Reanimated's `.get()` / `.set()` (React Compiler lint rules flag `.value` writes).
- Library data: the DB stores file paths relative to the documents directory (`music/…`, `artwork/…`); resolve with `absUri()`. Never edit audio files — metadata edits are DB-only and `original_tags` must be preserved for "Reset to original".
- After any library mutation call `bumpLibrary()` so `useQuery` consumers refresh; call `refreshQueue()` when edited/deleted tracks may be queued.
- Android Auto: `modules/musica-auto` (Kotlin, Android only) is a thin Media3 `MediaLibraryService`; all browse/play logic lives in JS (`src/auto/tree.ts`, `src/auto/bridge.ts`, loaded first from `index.ts`). `bumpLibrary()` also refreshes the car's lists.
- Native-backed v2/v3 features (`modules/musica-media`, `modules/musica-studio` via `src/native/studio.ts`, `react-native-fast-tflite`, `whisper.rn`, `expo-widgets`) are required lazily (`src/native/media.ts`, `src/ml/analyzer.ts`, `src/lyrics/generate.ts`, `src/widgets/sync.ts`) so a build without them degrades gracefully instead of crashing at import time.
- iOS must stay installable with a free Apple ID: no App Groups, extensions or extra entitlements by default. The iOS widget is gated by `MUSICA_IOS_WIDGET` (`plugins/withMusicaWidgets.js`), and the bundle ID comes from the `MUSICA_BUNDLE_ID` repo variable. Never change it, or the sideloaded app and its data are lost.
- Online lookups (`src/online/`) must check `ensureOnline()`/`loadOnline()` first. The only other network use is the Whisper (lyrics and the 57 MB voice model) and Studio (HT-Demucs) model downloads, which happen only when the user explicitly confirms them.
- Voice assistant (`src/voice/`): speech must stay on the device. `expo-speech-recognition` is required lazily (`src/native/speech.ts`) and only used with `requiresOnDeviceRecognition` on iOS and Android 13+ (`offlineRecognizer()`); otherwise Whisper (`transcribeCommand`). Commands call the same helpers as the UI; add utterances to `src/__tests__/fixtures/voice-corpus.json` when changing the grammar. After using the mic, call `restoreAudioMode()`.
- DB transactions: `db.tx` serializes on one promise chain, so nesting deadlocks every later transaction app-wide. Repo helpers that may run inside a transaction must not call `db.tx`.
- Songs without an album are their own single (album named after the song, `single_pref = 1`, a unique `album_key` via `upsertAlbum({ own: true })` so same-titled songs never share one); never file songs under "Unknown Album" (`isNoAlbum`, `splitUnknownAlbums`). A song's own single is edited in place and follows its title/artist/year in `updateTracks`. Album vs single/EP comes from `releaseTypeSql()` (pass the tracks alias in selects grouped by album).
- One-off library repairs run from `migrate()` once per library, gated by `REPAIRS_VERSION` (bump it when adding one).
- Edit metadata through `updateTracks` / `updateAlbum` / `moveTracksToAlbum` and lyrics through `setLyrics` / `removeLyrics`: they run the side effects (remix tracklists and eras, online re-lookups, remix lyrics via `onSongsEdited` / `onLyricsChanged` listeners registered in `src/app/_layout.tsx`).
- Remixes: one evolution per artist and one album remix per album (a new one replaces the old via `pruneReplacedRemixes`; an album merge in `updateAlbum` prunes too and hands the files to `onRemixesReplaced`, handled in `src/remix/prune.ts`); custom mixes are unlimited. Remixes never shift a song's key, with one explicit opt-in exception: the **Sound** choices Slowed + reverb and Sped up (`src/remix/sound.ts`, labelled "changes pitch" in the maker) set `semitones` on every clip. Every other remix kind, transition and default keeps keys (brakes and spin-backs are momentary tape effects, not key changes). There's one "Your week in a mix" (recipe `mode: 'weekly'`, replaced like evolutions). Remix flavours live in `plan.recipe` (no migration); renderer features are gated on `MusicaStudio.mixFeatures`.
- Every review round is logged in `docs/REVIEWS.md` (newest first).
- Audio session (iOS): the player runs `.playback` with the `.longFormAudio` route-sharing policy (`applyPlaybackSession()` in `src/player/session.ts`), which AirPlay needs. Players must have `allowsExternalPlayback` off (patched for the expo-audio playlist), or TVs get AirPlay Video and refuse local files. Anything that switches the session to record (Studio, voice input, a mic recorder) must call `restoreAudioMode()` when done.
