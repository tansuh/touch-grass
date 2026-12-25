<img src="assets/images/icon.png" alt="Touch Grass icon: a white lotus on green" width="96" />

# Touch Grass

Use Instagram without the parts that keep you scrolling. Touch Grass opens Instagram inside the app
and applies the filters you choose. You can also limit your time on it.

**Status:** early beta for iPhone and Android. The Android version has not been tested with a real
Instagram login yet.

## Filters

You can combine these and change them at any time under **Settings > Filters**.

| Filter | What it does |
| --- | --- |
| **Block Reels** | Removes the Reels tab, and Reels from your feed |
| **Allow reels from friends** | With Reels blocked, still opens a single reel sent to you in messages, but not the next one |
| **Only people I follow** | Keeps your homepage and stories, but removes suggested posts, ads and Explore posts. Older posts from people you follow fill the feed instead |

## Screen time

Under **Settings > Screen time** you can set two daily limits, together or on their own:

- **Instagram:** all your time on Instagram in this app, including Reels.
- **Reels:** only the time you watch Reels.

When a limit runs out, a screen covers the page and stops its video and sound. You can ignore the limit
for 5 minutes or for the rest of the day. To make that harder, turn off **Allow ignoring for a day**.
Everything starts again at midnight.

## Privacy

- You log in on Instagram's own website. Touch Grass does not read or store your password.
- There is no Touch Grass server and no analytics.
- Your filter choices are saved only on your device.
- How long you use Instagram and Reels today, and your limits, are saved only on your device.

## Limitations

- This is Instagram's website, so some features of the official app are missing.
- The filters depend on how Instagram's website works, and can break when it changes. The app shows a
  notice when it can tell that they may not be working, but it cannot detect every case.
- With **Block Reels** on and **Allow reels from friends** off, tapping a reel in a chat may briefly
  show a blank page and reload the chat. With both on, the reel opens on a page of its own, which also
  takes a moment to load.
- With a filter on, the homepage loads the next posts before you get to them. If your filters hide almost
  everything, or your connection is slow, you can still catch up with it and see a spinner. It stops
  after many hidden posts in a row and says "No posts to show", or "No more posts to show" below the posts you can see.
- Screen time counts only Instagram in this app, not the official app or a browser. Time while you are
  logged out is not counted, and neither is time in the settings.
- Reels that play on the homepage count towards the Instagram limit, but not the Reels limit. The app
  can also miss reels when Instagram's website changes.
- Changing the date on your phone starts a new day, with new screen time.
- On Android, "Log in with Facebook" probably won't work, and you cannot pull down to refresh.
- On Android, keep **Android System WebView** updated in the Play Store. On old versions the filters
  can start too late.

## Account risk

With any filter on, Touch Grass asks Instagram for the next posts of your homepage by itself, before you
scroll to them. It sends the same requests as Instagram's own page, but more of them, and slows down
after 30 in a minute.

With **Only people I follow** on, Touch Grass changes some of the requests that the page sends to
Instagram, so that it asks for posts from people you follow instead of suggestions. Instagram may not
allow this, and it could carry some risk to your account. Use it at your own risk.

## Run it

You need [Node](https://nodejs.org) 22.13 or later (or 24.3 or later). For iPhone you also need Xcode
and [CocoaPods](https://cocoapods.org), and for Android JDK 17 and the Android SDK, which comes with
[Android Studio](https://developer.android.com/studio).

```bash
npm install
npm run ios       # or: npm run android
```

This builds the app, opens it in the iPhone simulator or Android emulator and reloads it as you edit.
The first build is slow.

### On your own iPhone

1. Run `npx expo prebuild --platform ios` if there is no `ios` folder, then `pod install` inside it.
2. Open `ios/TouchGrass.xcworkspace` in Xcode.
3. Under **Signing & Capabilities**, choose your team. If the bundle ID is taken, change
   `ios.bundleIdentifier` in `app.json` and run step 1 again.
4. In **Product > Scheme > Edit Scheme > Run**, set the build configuration to **Release**, so the app
   works without your Mac.
5. Turn on Developer Mode on the iPhone, select it in Xcode and press Run.

With a free Apple ID, the app stops opening after 7 days and needs installing again.

If Xcode offers to "Update to recommended settings", skip it. It can turn on User Script Sandboxing,
which makes the build fail.

### On your own Android phone

First create the key that signs the app. You only do this once:

```bash
export JAVA_HOME=/path/to/jdk-17   # if Java is not on your PATH
sh scripts/create-android-key.sh
```

This puts two files in `~/.touch-grass`, outside the project: `release.p12` is the key and
`signing.properties` has its password. **Back up both somewhere private, and never share them.** Android
only installs an update that is signed with the same key. If you lose them, you have to uninstall the app
and log in again, and anyone who has them can make an update that your phone accepts.

Then build an APK that works without your computer:

```bash
npx expo prebuild --platform android
export ANDROID_HOME=~/Library/Android/sdk
cd android
./gradlew :app:assembleRelease
```

Keep `--platform android`. Without it, the command also recreates the `ios` folder, and you lose your
signing setup in Xcode.

The APK is `android/app/build/outputs/apk/release/app-release.apk`. Copy it to the phone and open it, or
run `adb install` with its path. Do this only after the build says `BUILD SUCCESSFUL`, as an older APK may
still be in that folder.

Older versions were signed with a public debug key. If you have one of those, uninstall it once before
you install the new one. You then have to log in and choose your filters again.
The same goes for switching between this app and the one from `npm run android`, which uses the debug key.

## Development

```bash
npm run lint
npm run typecheck
npm test
npx playwright install webkit chromium   # once
npm run test:browser
```

The browser tests run the filter script in WebKit (iPhone) and Chromium (Android) against stand-in
pages. They never contact Instagram.

GitHub runs the same checks on every push to `main` and on pull requests.

| Path | Contents |
| --- | --- |
| `src/app` | Screens |
| `src/filters` | Filter switches and saved settings |
| `src/screen-time` | Screen time limits: the rules, the clock, the settings and the screen that covers the page |
| `src/instagram/page-script.ts` | The script that filters Instagram's pages. Start here when a filter breaks. Restart Metro after changing it |
| `src/instagram/feed-loader.ts` | Loads the homepage's next posts ahead, so that filters do not make you wait. Part of the page script |
| `src/instagram/media-hold.ts` | Stops video and sound while the page is covered. Part of the page script |
| `src/instagram/urls.ts` | Which links open in the app, in the browser or not at all |
| `tests` | Tests for the filters and links |
| `patches` | Changes to `react-native-webview` for Android: the filters start before Instagram's own scripts, and other websites stay out of the app when it is slow to answer. `npm install` applies them |
| `plugins` | Makes Android release builds use your own key |

The `ios` and `android` folders are generated and not in Git. Change `app.json` instead of editing them.

## Licence

[MIT](LICENSE)

## Disclaimer

Touch Grass is an unofficial project. It is not affiliated with or endorsed by Instagram or Meta.
