# Review log

Every review shared while testing musica, with what was done about it. Newest first.

**Status:** ✅ fixed and checked on a device · 🔧 fixed in code, not yet on the device (waiting for a build) · 🧪 fixed and built, needs a retest on the iPhone · ❌ dropped / won't do · ⏳ open

**Waiting for the next iOS build:** `50c1574` (Here All Night), `b42595e` (key ±12), take alignment (R4.4), and R4.5–R4.11. The GitHub Actions minutes ran out on 2026-12-21; they come back with the next billing month.

## 2026-12-21 · Round 4 (iPhone build from `295f130`)

| # | Review | Status | What changed |
|---|---|---|---|
| R4.11 | On the karaoke page, let me scroll through the lyrics and pick a line to start from, not just drag the slider | 🔧 | The lyrics are now a scrollable list of the whole song that follows the singing. Scroll freely (it returns to the current line ~3.5 s after you stop), tap a line to jump there, long-press for Sing from here / Start recording here / End recording here. Lines outside the part being recorded are dimmed. Checked on the emulator. |
| R4.10 | Tapping the "Records 0:27 – 3:39" pill on the karaoke page does nothing (the menu seems to open behind the page) | 🔧 | Right: on iOS the karaoke page is a full-screen layer, and its menus (what to record, line actions, discard take) and its toasts were shown behind it. It now has its own menu and toast layer, like the editors. |
| R4.1 | Key can only be lowered/raised by 6 semitones; should be 12 | 🔧 | Range is now −12…+12 on both platforms; iOS's native pitch shifter had its own ±6 cap (`b42595e`). |
| R4.2 | "Here All Night" shows an error toast on Sing ("The operation couldn't be completed. (Foundation…"); other songs work | 🔧 | The MP3's last frame is cut short (common in downloaded files). iOS's reader fails on that frame without an error, and prep discarded the whole song. Both iOS decoders now treat it as the end of the song once ≥90% is read; a truly broken file says it may be damaged (`50c1574`). |
| R4.9 | If nothing is playing when Wrapped opens, play something relevant as I go through it | 🔧 | A Wrapped soundtrack: each story plays its song from about 30% in (the catchy middle): top song, first song, top artist's song, the song on repeat, top genre/mood/era/album songs, and your best karaoke take on the karaoke story; your top songs are queued after. Only when nothing was playing; pausing turns it off; music keeps going after closing. Checked on the emulator. |
| R4.8 | Stats and Wrapped don't cover karaoke or moods; a lot is missing | 🔧 | Stats: new Moods, Eras (song decades), On repeat (most plays of one song in a day, tap to play) and Karaoke (takes, time sung, average/best score, most-sung song, songs made ready) cards. Wrapped: new stories for your first song, the song on repeat, your mood, your era and karaoke ("You took the mic"), plus top mood and karaoke takes in the summary; a few karaoke takes are enough for a Wrapped. Short times read "40 s" instead of "0 min". Checked on the emulator. |
| R4.7 | Songs imported into an album that has an artist should get that artist instead of staying blank/unknown | 🔧 | A song imported into an album is credited to the album's artist: it becomes the artist when the song had none (or "Unknown Artist"), and is added alongside other artists ("Singer, Album Artist"). "Unknown"/"Various Artists" albums don't change anything; original tags are untouched. |
| R4.6 | Generating lyrics from the player shows a toast; use the spinner experience we built | 🔧 | For the playing song, progress now shows in the player (spinner on the lyrics button, "Writing lyrics… X%" in the lyrics view, with Stop) and ends with "Lyrics ready · Check timing"; other songs keep the progress toast. Checked on the emulator. |
| R4.5 | What's the Smart shuffle toggle in Settings? | 🔧 | Shuffle that flows between similar-sounding songs and avoids the same artist twice in a row. The row now says so. |
| R4.4 | In recordings the music seems to play twice, with a gap between the two | 🔧 | Measured on the latest take ("I Knew You Were Trouble", sung on the speaker): the music the mic picked up arrives 250 ms late, but only the 118 ms that iOS reports was removed, so the mix had the backing track at 0 ms and the leaked copy at ~135 ms (and the voice ~135 ms late too). musica now measures each speaker take's real delay from the leaked music (onset matching on the first 40 s) and lines it up; re-mixing an older speaker take re-measures it. Headphone takes keep the reported delay. |
| R4.3 | Curious: how long would karaoke prep take on the PC vs the iPhone? | — | Measured: iPhone 13 ~7 min for a 4:13 song (separation ~6¼ min + word timing); this laptop ~2.4 min of separation at full speed (it has the RAM for the faster mode), ~5.4 min with the phone's memory-safe settings. |

## 2026-12-20 · Round 3 (karaoke sections, remix)

| # | Review | Status | What changed |
|---|---|---|---|
| R3.1 | Option to skip to the first lyric (intros of 30–40 s) and to finish early (long endings) | 🧪 | Record covers the song without long instrumental intros/endings by default, a **Skip intro** pill jumps to the singing, and a **Finish now** pill appears during a long ending (`13ea7e5`, `d858d3f`). Checked on the emulator with real songs. |
| R3.2 | Start from a particular lyric and end wherever; tapping a lyric line jumps there | 🧪 | Tap a line to jump; long-press for Sing from here / Start recording here / End recording here; **Lines** sheet with Start/End per line; the chip above Record shows and changes the part (`13ea7e5`). Checked on the emulator. |
| R3.3 | Remix of a recording isn't great: with guide vocal on while recording, the singer stays even with guide at 0 in the remix | 🧪 | Cause: on the phone speaker the mic recorded the guide singer into the voice track (confirmed from the takes on the iPhone). The guide is now muted while recording on the speaker (the mix still adds the clean guide stem), takes remember they were sung on the speaker and the Mix sheet explains it, closing the sheet re-mixes and plays, and a re-mix keeps playing (`8054059`). Old takes keep the leaked singer. |
| R3.4 | Test on real songs on the emulator | ✅ | Copied three songs (with their lyrics) from the iPhone over USB. This found several bugs, fixed below. |

Also fixed while testing round 3: `♪` lines treated as lyrics (`7eb1843`); a synced lyric line ran until the next one, so long endings weren't detected (`d858d3f`); Android stems for songs over ~3 min failed to save (`8600eab`); Android Mix sheet sliders ignored touch (`295f130`); Android prep used every core and froze the screen, now half the cores at background priority (`04a3f1a`); folder import ignored `.lrc` files beside songs and share-in matched them too early (`9a321f2`); mangled `–`, `…`, `’` in new labels (`b4b721a`).

## 2026-12-20 · Round 2 (karaoke retest)

| # | Review | Status | What changed |
|---|---|---|---|
| R2.1 | "View" on the "karaoke is already being prepared" toast does nothing; player doesn't minimise; spinner around the mic seems stuck | 🧪 | The player now collapses on any navigation, so View opens the Karaoke screen in front (`572cbc2`). Spinner: not reproduced since; retest. |
| R2.2 | Phone hung and musica crashed | ✅ | Out of memory: Whisper loaded while separating. The speech model is released before separation and words are timed only when the queue is idle (`572cbc2`). |
| R2.3 | musica crashed while playing audio | ✅ | iOS killed it for background CPU use. Separation is throttled to about half a core in the background (`572cbc2`). |
| R2.4 | Pause the CI build for more reviews | ✅ | Cancelled; later builds bundle review rounds. |

## 2026-12-20 · Round 1 (first karaoke test, build 25 from `4f9734c`)

| # | Review | Status | What changed |
|---|---|---|---|
| R1.1 | Singer removed perfectly; saving was quick | ✅ | — |
| R1.2 | Scoring is harsh; make it relaxed | 🧪 | More credit near the note, octaves ignored, gentler grades and stars (`4f9734c`, as are R1.3–R1.12). |
| R1.3 | Play and record buttons are confusing while recording | 🧪 | Labelled transport: Start over · big red Record (always counts in) · Practice, plus a REC pill. |
| R1.4 | An alarm rang and the recording hung midway | 🧪 | Interruptions (alarm, call, other app) end the take and keep what was sung. |
| R1.5 | Restart icon is not clear | 🧪 | Labelled "Start over". |
| R1.6 | Recording shared as a video, not audio | 🧪 | Shared as a titled `.m4a` audio file. Which app showed it as video is still unknown. |
| R1.7 | No lyrics on recordings | 🧪 | Recordings show the song's lyrics in the player, in time with the take. |
| R1.8 | A quick-karaoke section listing songs already ready to sing | 🧪 | Karaoke screen, "Ready to sing" shelf on Home, Karaoke row in Playlists. |
| R1.9 | Generating karaoke should be fire-and-forget, with a ring on the mic and a notification when ready (even when musica isn't open) | 🧪 | Prep queue in the background, progress ring on the mic, toast or local notification when ready. Notifications not yet confirmed on the iPhone. |
| R1.10 | Show the active karaoke generation and the queue; tapping the mic on a second song gave a "one song is processing" error | 🧪 | "Getting ready" list on the Karaoke screen with per-song progress and cancel; songs queue instead of erroring. Checked on the emulator. |
| R1.11 | Recording name and cover should be editable | 🧪 | Rename (pencil) and cover (photo or song cover). |
| R1.12 | "Go to album/artist" and "Open recording" from the player happen behind the player | 🧪 | The player collapses before navigating. |

## Earlier rounds (v1–v2, summarised)

| Review | Status | What changed |
|---|---|---|
| Hindi songs get no lyrics; Hindi, English and Hinglish are the minimum | ✅ | Language detected from the middle of the song (intros are instrumental); Hinglish written in Roman script by default, Devanagari in Settings. |
| GitHub Actions minutes at 90% | ✅ | Android CI made manual, no tests on the iOS runner. |
| Siri says musica hasn't added support for anything | 🧪 | Build numbers increase per build, fewer spoken phrases, non-media phrases, Siri help screen. |
| No sign of background lyrics generation | ✅ | Progress in the lyrics panel, spinner on the lyrics button, import toasts. |
| Storage 1.2 GB for 148 songs | ❌ | No quality compromise; Storage screen dropped at the user's request. |
| v1 iPhone reviews: pickers not opening, per-song artwork, lock-screen cover, press highlight, toasts, drag songs onto albums, playlist covers, multiple artists, artist radio, genre quality, swipe for next/previous, online lyrics removed | ✅ | Fixed in v1/v2 (see git history). |
