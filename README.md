# RNFirebase: every query snapshot document is serialized twice

Minimal reproduction for `@react-native-firebase/firestore` 27.2.0 on Android and iOS (Expo SDK 58, React Native 0.88.1).

For each added or modified document in a query snapshot, both native modules build the document's serialized map
twice: once for `documents` and once more inside its entry in `changes`
(`ReactNativeFirebaseFirestoreSerialize.java` on Android and `RNFBFirestoreSerialize.m` on iOS). A first snapshot, and
every `get()`, reports every document as `added`, so the whole result is converted field by field twice and crosses
the bridge twice.

The app in this repo times how long large snapshots take to reach JavaScript against the local Firestore emulator,
with synthetic documents shaped like real expense records (30 top-level fields, 81 leaf values, 5 nested maps, 2
arrays). `patches/@react-native-firebase+firestore+27.2.0.patch` sends each added or modified document once and has
its change name it by index (`di`); JavaScript restores `doc` from `documents[di]` before building each
`DocumentChange`.

## Run it

Requirements: Node 24, JDK 21 for the emulator, Android SDK + Android device on USB (for Android), Xcode + CocoaPods
(for iOS).

```bash
npm install                                   # does not apply the patch: see "Patched build"
firebase emulators:start --only firestore --project demo-rnfb-snapshot-repro
node scripts/seed.mjs                         # bench_500, bench_2000, bench_5000
```

### Android

```bash
adb reverse tcp:8080 tcp:8080                 # the app connects to 127.0.0.1:8080
```

Upstream build:

```bash
npx expo prebuild --platform android
npx patch-package --reverse                   # only if the patch was applied before
cd android && EXPO_PUBLIC_VARIANT=upstream ./gradlew app:createBundleReleaseJsAndAssets --rerun app:assembleRelease && cd ..
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

`--rerun` matters: Gradle otherwise reuses the previous JS bundle, so the variant label (and the JS half of the patch)
would not change between builds.

Patched build:

```bash
npx patch-package
cd android && EXPO_PUBLIC_VARIANT=patched ./gradlew app:createBundleReleaseJsAndAssets --rerun app:assembleRelease && cd ..
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

Real Android devices: `firebase.json` sets `react-native.android_bypass_emulator_url_remap`, because RNFirebase
otherwise rewrites `127.0.0.1` to `10.0.2.2` (the Android emulator's host address) and a physical phone never reaches
the emulator. Keep the screen on during a run; some phones freeze apps when it sleeps.

### iOS (Simulator)

Upstream build:

```bash
npx patch-package --reverse                   # only if the patch was applied before
npx expo prebuild --platform ios --clean
cd ios && EXPO_PUBLIC_VARIANT=upstream xcodebuild -workspace RNFBSnapshotRepro.xcworkspace -scheme RNFBSnapshotRepro -configuration Release -sdk iphonesimulator -arch arm64 build && cd ..
```

Patched build:

```bash
npx patch-package
cd ios && EXPO_PUBLIC_VARIANT=patched xcodebuild -workspace RNFBSnapshotRepro.xcworkspace -scheme RNFBSnapshotRepro -configuration Release -sdk iphonesimulator -arch arm64 build && cd ..
```

Install the built `.app` on a booted iOS simulator (`xcrun simctl install booted <path.app>` and
`xcrun simctl launch booted com.example.rnfbsnapshotrepro`).

### Reading results

Open the app. It first logs which native serializer is running (counted from the payload: changes sent by index or
with a full document copy). Then, after 3 s, for 500, 2,000 and 5,000 documents it runs 5 `onSnapshot` first snapshots
and 5 `getDocsFromCache` calls, and prints medians and individual runs on screen (and to logcat on Android via
`adb logcat ReactNativeJS:V '*:S' | grep REPRO`).

It then runs two correctness checks:
1. a 5-snapshot single-change sequence (add, modify, remove, prepend, reorder);
2. a 3-snapshot multi-change `writeBatch` with `{ includeMetadataChanges: true }` where one document is added and
   another moves ahead of it in the same snapshot (`newIndex` differs from final index in `documents`), plus a removal
   and metadata settlement.

The digests must match between upstream and patched builds.

## Results

See `RESULTS.md`.
