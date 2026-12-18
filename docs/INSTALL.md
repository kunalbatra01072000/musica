# Installing musica on your phones ($0)

No Apple Developer account, no EAS, no paid services. Builds run on **GitHub Actions** (free), and the iPhone app is signed with your **free Apple ID** using **Sideloadly** on Windows.

There are two app variants. They can be installed side by side.

| Variant | Bundle ID | What it is |
| --- | --- | --- |
| `development` | `<id>.dev` | Dev client. It loads JS from Metro on your PC, so UI changes need no rebuild. |
| `release` | `<id>` | Standalone app with the JS bundled in. Use it day to day. |

---

## 1. One-time setup

1. **Create a GitHub repo** and push this folder:
   ```powershell
   cd C:\musica
   gh repo create musica --private --source . --push
   ```
   > Public repos get unlimited Actions minutes. Private repos get 2,000 min/month, and macOS minutes count ×10 (about 8–10 iOS builds a month). Both are free.
2. **Pick a unique bundle ID.** Free Apple IDs can't reuse IDs owned by others. In the repo, go to **Settings → Secrets and variables → Actions → Variables** and add:
   `MUSICA_BUNDLE_ID = com.<yourname>.musica`
3. **Windows tools (iPhone only):**
   - [Sideloadly](https://sideloadly.io)
   - iTunes and iCloud for Windows, the **non-Microsoft-Store** versions from apple.com (Sideloadly needs their drivers)
4. **iPhone:** go to **Settings → Privacy & Security → Developer Mode → On** (iOS 16+), then restart.
5. **Android:** allow **Install unknown apps** for your browser or file manager.

## 2. Build

Go to **GitHub → Actions**, pick a workflow, then click **Run workflow** and choose the variant:

- **iOS (unsigned IPA)** produces the artifact `musica-ios-<variant>` (`.ipa`)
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

## Troubleshooting

- **"Unable to verify app" / app won't open (iOS):** the 7-day signature expired. Re-sideload it.
- **Dev client can't find Metro:** run `npx expo start --dev-client --tunnel`, or check the Windows firewall allows Node on private networks.
- **No lock-screen controls on Android 13+:** allow notifications for musica.
- **FLAC won't play on an older iPhone:** iOS 11+ supports FLAC. Convert to ALAC (`.m4a`) for the widest support.
