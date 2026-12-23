# Installing musica on your phones ($0)

No Apple Developer account, no EAS, no paid services. Builds run on **GitHub Actions** (free), and the iPhone app is signed with your **free Apple ID** using **Sideloadly** on Windows.

There are two app variants. They can be installed side by side.

| Variant       | Bundle ID  | What it is                                                                    |
| ------------- | ---------- | ----------------------------------------------------------------------------- |
| `development` | `<id>.dev` | Dev client. It loads JS from Metro on your PC, so UI changes need no rebuild. |
| `release`     | `<id>`     | Standalone app with the JS bundled in. Use it day to day.                     |

---

## 1. One-time setup

1. **Create a GitHub repo** and push this folder:
   ```powershell
   cd C:\musica
   gh repo create musica --public --source . --push
   ```
   > Public repos get unlimited Actions minutes, so iOS builds never run out. Private repos get 2,000 min/month, and macOS minutes count ×10 (about 8–10 iOS builds a month). Both are free. Before making a repo public, check the commit history doesn't carry an email you'd rather keep private (`git log --format='%ae' | sort -u`).
2. **Pick a unique bundle ID.** Free Apple IDs can't reuse IDs owned by others. In the repo, go to **Settings → Secrets and variables → Actions → Variables** and add:
   `MUSICA_BUNDLE_ID = com.<yourname>.musica`
3. **Windows tools (iPhone only):**
   - [Sideloadly](https://sideloadly.io)
   - iTunes and iCloud for Windows, the **non-Microsoft-Store** versions from apple.com (Sideloadly needs their drivers)
4. **iPhone:** musica needs **iOS 16.4 or later**. Go to **Settings → Privacy & Security → Developer Mode → On**, then restart. (The Developer Mode option appears after the first sideload attempt.)
5. **Android:** allow **Install unknown apps** for your browser or file manager.

## 2. Build

Go to **GitHub → Actions**, pick a workflow, then click **Run workflow** and choose the variant:

- **iOS (unsigned IPA)** produces the artifact `musica-ios-<variant>` (`.ipa`). Pick **release** to test the app on its own; pick **development** only if you'll run `npm start` on your PC. It takes about 20–30 minutes.
- **Android (APK)** produces the artifact `musica-android-<variant>` (`.apk`). It also runs automatically on every push to `main`.

Download the artifact zip from the run page and unzip it.

## 3. Install

### iPhone (Sideloadly)

1. Plug in the iPhone, unlock it, and tap **Trust This Computer**.
2. Open Sideloadly, drag in the `.ipa`, enter your Apple ID, and click **Start**. Enter the 2FA code if asked.
3. On the iPhone, go to **Settings → General → VPN & Device Management**, tap your Apple ID, then tap **Trust**.

**Free Apple ID limits**

- Apps stop launching after **7 days**. Re-run Sideloadly with the same `.ipa` to refresh. Your library and data stay intact because the bundle ID is the same.
- Max **3** sideloaded apps at once (musica dev + musica use 2) and 10 new app IDs per week.
- A share-sheet extension isn't possible (it needs paid App Groups). Instead, use **Files → Share → Open in musica**, or import from inside the app.

### Android

Open the `.apk` on the phone and tap **Install**. Updates install over the top. CI signs every build with the same template key.

## 4. Daily development loop

1. Install the **development** build on each phone once (steps 2–3).
2. On your PC:
   ```powershell
   cd C:\musica
   npm start          # expo start --dev-client
   ```
3. Put the phones on the same Wi-Fi as the PC, open **musica dev**, and pick the server (or scan the QR code). On iOS, allow **Local Network** access when asked.
4. Edit code. Changes hot-reload on both phones.

You only need a new native build when you add or upgrade a package with native code or change `app.config.ts`.

## Android Auto

musica is a full Android Auto media app. On the car screen you get:

- **Home:** Shuffle all, your moods (Feeling low, Chill, Happy, Dance, Energy), your special albums (On Repeat, Fresh, daily mixes, decades…), and recently added albums.
- **Playlists, Albums, Artists:** tap to browse, or play the whole list.
- **Search and voice:** "Hey Google, play _Blue_ on musica", or a mood: "Hey Google, play sad songs on musica".
- **Now Playing:** artwork, seek bar, next/previous, shuffle, repeat, and the queue.

**One-time setup.** Android Auto hides apps that weren't installed from the Play Store until you allow them:

1. On the phone, open **Settings → Connected devices → Connection preferences → Android Auto** (or the Android Auto app).
2. Scroll down and tap **Version** 10 times, then confirm to enable developer mode.
3. Tap **⋮ → Developer settings** and turn on **Unknown sources**.
4. Reconnect to the car. musica appears in the app launcher. You may need to add it under **Customize launcher**.

This works even when musica isn't open: Android Auto starts it in the background.

> **No car handy?** Install **Android Auto Desktop Head Unit** (Android SDK → SDK Tools → _Android Auto Desktop Head Unit Emulator_) to test on your PC over USB.

## 5. Test on your PC (Android emulator, optional)

You can build and run musica on a free Android emulator on Windows without GitHub. Everything installs at user level, with no admin rights:

1. **Tools:** JDK 17, Android SDK command-line tools, then:
   ```powershell
   sdkmanager "platform-tools" "emulator" "platforms;android-37.0" "build-tools;37.0.0" "ndk;27.1.12297006" "cmake;4.4.5" "system-images;android-36;google_apis_playstore;x86_64"
   avdmanager create avd -n musica_test -k "system-images;android-36;google_apis_playstore;x86_64" -d pixel_7
   emulator -avd musica_test
   ```
   The emulator needs Windows Hypervisor Platform. Check it with `emulator -accel-check`.
2. **Build and install:**
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\android-local.ps1
   ```
   This regenerates `android/`, builds a release APK for the emulator (x86_64), installs it and launches it. Use `-Abi arm64-v8a` for a USB-connected phone. The first build takes 15–30 minutes; later builds take about 5.
3. **Music:** drag audio files onto the emulator window (they land in _Downloads_), or run `adb push <files> /sdcard/Music/`. Then use **Import → Folder** in musica.

> Windows limits file paths to 260 characters unless "long paths" is enabled, which needs admin rights, and React Native's C++ build exceeds that. `scripts/android-local.ps1` works around this with CMake 4 and short object file names (`scripts/shorten-objects.cmake`). CI builds on Linux/macOS don't need it.

## CarPlay

**What works for free:** CarPlay's built-in **Now Playing** screen shows musica's current song (title, artist, artwork, progress) with play/pause, next/previous and scrubbing. Steering-wheel buttons and Siri's "pause", "next" and "previous" work too.

1. Start playing from musica on your iPhone, or open musica once so it restores your last queue.
2. In the car, tap **Now Playing** on the CarPlay screen.

Leave musica running in the background. A force-quit app can't be resumed from the car.

**Picking music in the car:** use Siri (see [Siri](#siri)). For example, "Hey Siri, play _Road Trip_ in musica", "Hey Siri, play something chill in musica" or "Hey Siri, shuffle musica".

**What needs a paid account:** a musica icon on the CarPlay home screen with library browsing (playlists, albums, search on the car display). For that, Apple requires:

- the paid Apple Developer Program ($99/yr)
- a CarPlay **audio** entitlement request, which Apple reviews
- a CarPlay scene in the app

Free-Apple-ID sideloading can't carry that entitlement, so musica doesn't appear on the CarPlay home screen. iOS ignores a CarPlay app that isn't signed with it, however it's coded.

To get the CarPlay app:

1. Join the Apple Developer Program.
2. Request the **CarPlay audio** entitlement at [CarPlay Contact Us](https://developer.apple.com/contact/carplay/).
3. Once Apple adds it to the account, the CarPlay screens get built and the iOS build is switched to sign with the paid account's provisioning profile.

The CarPlay screens are planned as Home (Recently played, Most played, Favorites, Recently added, mixes), Playlists, Library (Albums, Artists, Songs, Genres) and Search, reusing Android Auto's browse tree (`src/auto/tree.ts`). Studio, karaoke and smart features stay on the phone.

## Siri

musica adds Siri phrases through **App Shortcuts** (App Intents), which need no entitlement, so they work with a free Apple ID:

- "Hey Siri, **play** _Coldplay_ **in musica**" (or "**start** _Road Trip_ **in musica**"): your playlists and most played artists and albums, by name.
- "Hey Siri, **shuffle musica**" (or "**mix up musica**"): shuffles everything.
- "Hey Siri, **search musica**": Siri asks "What should I play?" and plays the best match, any song included.
- "Hey Siri, **play something happy in musica**" (also _sad_, _chill_, _dance_/_party_, _energetic_/_workout_), or "**musica I'm feeling** _chill_": shuffles that mood's mix.

**First time:** iOS asks once whether musica may be used with Siri. Until you agree, every request gets "musica hasn't added support for that with Siri". Open musica, keep it on screen, say "Hey Siri, shuffle musica" and tap **Turn On**. If that doesn't happen, turn on **Settings → Apps → musica → Siri → Use with Siri**. **Settings → Siri** in musica walks through this.

Notes:

- Open musica once after installing so Siri learns your library's names. They refresh each time musica goes to the background.
- iOS reads the phrases when an app is installed or updated with a new build number. Each CI build has its own build number, so install the newest IPA after a Siri change.
- Siri knows only about 100 names (iOS limits an app to 1,000 phrases). For other songs, say "search musica" and then the name.
- musica comes to the foreground to start playing, so the phone has to be unlocked.
- Siri's "pause", "next" and "previous" work any time, through Now Playing.
- The same commands appear in the **Shortcuts** app (search "musica") for automations and the Action button. Running one there is a quick way to check the commands work.
- If Siri still answers "hasn't added support" after turning it on, it may be treating the "play" phrase as an Apple Music-style request (that path needs a paid developer account). Try "start …" or "search musica" instead.

## Wi‑Fi transfer

Add music from a PC without cables: **Settings → Wi‑Fi transfer** (or **Import → From a computer (Wi‑Fi)**).

1. Connect the phone and the PC to the same Wi‑Fi network.
2. Open the address shown on the phone (for example `http://192.168.1.23:8080`) in any PC browser.
3. Drag songs and `.lrc` files onto the page. They're imported as they arrive.

Keep musica open while transferring; the screen stays on until you leave the page. There's no password, so only use it on networks you trust. To test on the emulator, run `adb forward tcp:8080 tcp:8080` and open `http://localhost:8080`.

## Home-screen widget

**Android:** long-press the home screen → **Widgets** → **musica** → **Now Playing**. It shows the current song with play/pause and skip, and a tap opens the app.

**iOS (experimental, off by default):** iOS widgets need an App Group and a second App ID for the widget extension. A free Apple ID might not allow that, and your 3-app sideload limit counts App IDs. To try it, run the iOS workflow with **ios_widget** checked, then sideload that IPA. If Sideloadly fails to sign it, go back to a normal build. Your library is safe because the main bundle ID doesn't change.

## On-device models

- **Genre and mood detection** uses the Discogs-EffNet model bundled with the app (9 MB) plus Essentia's mood heads (0.9 MB), both in `assets/models/`. Analysis runs only while the app is open; check its progress in **Settings → Genres & moods**. Songs analysed before moods existed are listened to once more for their mood. Audiobooks and long tracks are skipped.
- **Lyrics transcription** uses Whisper models you download on first use: _Standard_ (142 MB, faster) or _Accurate_ (466 MB). Delete them in **Settings → Lyrics transcription**. A 4-minute song takes about 1–3 minutes on a recent phone. Expect rough timing, so check it in the sync editor afterwards. Songs in other languages work too. The language is detected from two clips in the middle of the song. For Hindi and Hinglish, the _Accurate_ model is much better, and it writes the lyrics in Roman script directly. _Standard_ output is rougher. Pick Devanagari in **Settings → Hindi lyrics** if you prefer it.
- **Studio (karaoke)** downloads the HT-Demucs vocal model (166 MB, from Hugging Face) when you turn on **Settings → Studio mode**. Each song is prepared once, in the background, when you first tap **Sing**: musica queues it, you keep listening, and a notification says when it's ready (allow notifications when asked). On iOS the work pauses while musica is suspended (in the background and not playing) and the words are timed once musica is back in front. musica separates the singer, finds the melody, and with a Whisper model installed, times every word. That takes several minutes of heavy CPU (about 1 GB of memory; Android uses half the cores at background priority so music and the UI stay smooth), so keep musica open. Background lyrics pause meanwhile. Delete the model or prepared songs in **Settings → Studio**. Recordings live in the app and aren't part of backups yet. The iOS build gets ONNX Runtime from Microsoft's `Microsoft.ML.OnnxRuntime` NuGet package in CI, because its CocoaPods downloads are broken.
- **Online lookups** are off until you turn on **Settings → Internet lookups**. They only fetch album artwork from iTunes and the Cover Art Archive. Nothing else is sent; lyrics are never looked up online.

## Troubleshooting

- **"Unable to verify app" / app won't open (iOS):** the 7-day signature expired. Re-sideload it.
- **Dev client can't find Metro:** run `npx expo start --dev-client --tunnel`, or check the Windows firewall allows Node on private networks.
- **No lock-screen controls on Android 13+:** allow notifications for musica.
- **musica missing from CarPlay's Now Playing:** play something on the phone first. Another audio app may have taken over Now Playing.
- **musica missing in Android Auto:** turn on **Unknown sources** in Android Auto developer settings (see above), then reconnect.
- **Android Auto shows an empty library right after connecting:** the first load starts musica in the background, which can take a few seconds. Go back and open the tab again.
- **FLAC won't play on an older iPhone:** iOS 11+ supports FLAC. Convert to ALAC (`.m4a`) for the widest support.
