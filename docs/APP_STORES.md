# Baba in Google Play and the App Store

Baba already installs straight from the website (see the deployment guide, step C6). Putting it in the app stores is optional. It helps people find it, and it's what some companies expect. The store versions open the same Baba website inside an app shell, so every deploy updates them automatically. You only send a new version to the store when the shell itself changes (icon, name, version number).

| | Google Play (Android) | App Store (iPhone / iPad) |
|---|---|---|
| Cost | $25 once | $99 a year (Apple Developer Program) |
| Needs a Mac | No | Yes (Xcode) |
| Notifications | Work as they do now | Need extra native work (see below) |
| Difficulty | Easy, about an hour | Harder, plus Apple's review |

---

## Google Play (Android)

The Android app is a **Trusted Web Activity**: Chrome shows Baba full screen with no browser bar, after Android has checked that the app and the website belong together. The file `/.well-known/assetlinks.json` (already built into Baba) proves that.

### 1. Make the app package (the easy way: PWABuilder)

1. Deploy Baba so the live address works, then open https://www.pwabuilder.com.
2. Type Baba's live address (for example `https://d2boik4dr2ej1o.cloudfront.net`) and press **Start**.
3. Click **Package for stores** → **Android** → **Generate package**.
   - **Package ID**: `com.baba.app` (or your own, e.g. `com.yourcompany.baba`; you can't change it later).
   - **App name**: `Baba`. Leave the colours as they are; Baba's manifest already sets them.
   - **Signing key**: choose **New** and fill in your name and company. PWABuilder makes the key for you.
4. Download the zip. **Keep the `signing.keystore` file and the passwords from `signing-key-info.txt` somewhere safe** (a password manager). Without them you can never update the app. Never put them in this repository.

The other way: [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap) on your own computer, using `infrastructure/android/twa-manifest.json` (replace `YOUR-APP-ADDRESS.example.com` with your address first):

```bash
npm install -g @bubblewrap/cli
```
```bash
bubblewrap init --manifest https://YOUR-APP-ADDRESS/manifest.webmanifest
```
```bash
bubblewrap build
```

### 2. Put it in Google Play

1. Sign up at https://play.google.com/console ($25 once). Personal accounts must test with 12 people for 14 days before the app can go public; organisation accounts don't.
2. **Create app** → name `Baba`, type **App**, **Free**.
3. **Test and release → Production** (or **Internal testing** first) → **Create new release** → upload the `.aab` file from the zip.
4. Fill in the store listing: short and full description, screenshots (take them from your phone), the 512 × 512 icon (`public/icons/icon-512.png`), and a privacy policy link (`https://YOUR-APP-ADDRESS/privacy`).
5. Complete **App content** (data safety, ads: no, target audience: 18+, business).

### 3. Link the app and the website (removes the browser bar)

1. Play Console → **Test and release → App integrity → App signing**. Copy the **SHA-256 certificate fingerprint** under "App signing key certificate" (it looks like `AB:CD:12:…`).
2. In the Codespace, add these two lines to `.env.local` (use your own package ID and fingerprint). The fingerprint is public, not a secret:
   ```
   ANDROID_PACKAGE_NAME=com.baba.app
   ANDROID_SHA256_FINGERPRINTS=AB:CD:12:...
   ```
   PWABuilder's zip also has its own key's fingerprint in `assetlinks.json`. Add it too, separated by a comma, so test installs from the zip work as well.
3. Run:
   ```bash
   bash infrastructure/aws-setup.sh
   ```
   Then deploy (GitHub Actions → Deploy to AWS → Run workflow).
4. Check that `https://YOUR-APP-ADDRESS/.well-known/assetlinks.json` shows your package name. If the app shows an address bar at the top, the fingerprint doesn't match. Copy it again from step 1.

Notifications, sharing into Baba (Share → Baba) and the shortcuts work in the Play version just as they do when installed from the website.

---

## App Store (iPhone / iPad)

Apple has no "website app" like Android's. The iOS version is a small Xcode project that shows Baba in a full-screen web view.

**Before you start, know this:**
- **You need a Mac with Xcode** (free from the Mac App Store) and an **Apple Developer Program** membership ($99 a year, https://developer.apple.com/programs/).
- **Apple's review rule 4.2 (minimum functionality)** rejects apps that are "just a website". Baba is a full app (chats, tasks, approvals, files), but reviewers judge what they see. Give them a test account that already has some chats and tasks, and mention app-like features in the review notes: sign-in with two-step verification, voice input, file uploads, approvals.
- **Notifications:** in the App Store version, web notifications don't work inside the web view. People who want notifications on iPhone can keep using Baba from the Home Screen (Safari → Share → Add to Home Screen), where they do work. Getting them into the App Store version means adding Apple Push Notifications natively (Firebase or APNs plus a small server change), which is a separate project.
- **Share into Baba** isn't available on iPhone either way (Apple doesn't support it for web apps).

### Steps

1. Open https://www.pwabuilder.com, type Baba's address, then **Package for stores** → **iOS** → **Generate package**. Use the bundle ID `com.baba.app` (or your own).
2. Unzip it on your Mac. In Terminal, in the `src` folder of the zip:
   ```bash
   pod install
   ```
   Then open the `.xcworkspace` file in Xcode.
3. Xcode → the project → **Signing & Capabilities** → choose your team (your Apple Developer account).
4. Try it on your iPhone (plug it in, choose it at the top, press ▶).
5. **Product → Archive** → **Distribute App** → **App Store Connect** → **Upload**.
6. At https://appstoreconnect.apple.com: **My Apps → +** → New App, fill in the listing (screenshots from an iPhone and an iPad, description, privacy policy link `https://YOUR-APP-ADDRESS/privacy`, the test account for the reviewers) → choose the build → **Submit for Review**.

Review usually takes 1–3 days. If it's rejected under 4.2, reply in App Store Connect explaining the app's features, with screenshots of tasks, approvals and the getting-started checklist.
