# touch-grass

An iPhone and Android app for using Instagram with filters you choose and combine:

- Block Reels, with an option to still open reels sent by friends
- Only see content from people you follow
- Screen time limits (idea, not built)

On iPhone, Instagram's website opens inside the app with the filters applied. Filtering on Android is
not built yet.

## Development

Needs Node 22.13+, plus Xcode for iPhone or Android Studio for Android.

```bash
npm install
npm run ios        # or: npm run android
npm run lint
npm run typecheck
npm test
```
