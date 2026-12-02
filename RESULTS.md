# Results

Release builds, `@react-native-firebase/firestore` 27.2.0, Firestore emulator on the host, synthetic documents (see
`scripts/seed.mjs`: 30 top-level fields, 81 leaf values, 5 nested maps, 2 arrays). Upstream and patched builds
alternated, two app launches each, 5 timed runs per size per launch (n = 10 per cell). Every measured snapshot was
served from the local cache (`fromCache=true`), after a warm-up read from the emulator.

Each build logs which native serializer it is running, from the payload itself: upstream sent 0 of 500 changes by
index (every change carried a full document copy), patched sent 500 of 500 by index.

Time from the call to the first snapshot holding every document, in JavaScript. Median (range).

## Android

Galaxy Note 10 (SM-N970U, Snapdragon 855, Android 12), over `adb reverse`.

| Documents | Call | Upstream | Patched | Patched / upstream |
|---|---|---|---|---|
| 500 | `onSnapshot` | 496 ms (478–517) | 334 ms (301–353) | 0.67 |
| 500 | `getDocsFromCache` | 516 ms (475–554) | 334 ms (320–341) | 0.65 |
| 2,000 | `onSnapshot` | 1,926 ms (1,905–2,026) | 1,263 ms (1,237–1,300) | 0.66 |
| 2,000 | `getDocsFromCache` | 2,024 ms (1,947–2,112) | 1,278 ms (1,247–1,324) | 0.63 |
| 5,000 | `onSnapshot` | 5,166 ms (4,882–5,705) | 3,708 ms (3,392–3,938) | 0.72 |
| 5,000 | `getDocsFromCache` | 5,180 ms (5,051–5,293) | 3,340 ms (3,149–3,455) | 0.64 |

End-to-end saving: 28–37%.

## iOS

iPhone 17 Pro simulator (iOS 27.2, Apple Silicon arm64), connecting to `127.0.0.1:8080`.

| Documents | Call | Upstream | Patched | Patched / upstream |
|---|---|---|---|---|
| 500 | `onSnapshot` | 301 ms (278–364) | 181 ms (178–281) | 0.60 |
| 500 | `getDocsFromCache` | 208 ms (201–219) | 141 ms (137–145) | 0.68 |
| 2,000 | `onSnapshot` | 1,120 ms (1,072–1,305) | 678 ms (659–764) | 0.61 |
| 2,000 | `getDocsFromCache` | 814 ms (787–870) | 536 ms (513–577) | 0.66 |
| 5,000 | `onSnapshot` | 2,892 ms (2,805–3,407) | 1,711 ms (1,641–1,990) | 0.59 |
| 5,000 | `getDocsFromCache` | 2,020 ms (1,990–2,414) | 1,301 ms (1,269–1,331) | 0.64 |

End-to-end saving: 32–41%.

The time includes Firestore's own cache query and RNFirebase's JavaScript parse, which the patch does not change, so
the end-to-end saving is smaller than the halving of the native conversion.

## Correctness

- **Single-change sequence (`correctness`):** add 5 documents, listen ordered by `rank`, then modify one, remove one,
  add one that sorts first, and move one to the end. Produced 5 snapshots in both builds on Android and iOS, with
  identical documents and changes (every document's id and data in order, and every change's type, document id,
  `oldIndex`, `newIndex` and data).
- **Multi-change batch with metadata (`batchCorrectness`):** listen with `{ includeMetadataChanges: true }`, then in
  one `writeBatch` delete `b1`, add `b3` (`rank: 0`) and move `b2` (`rank: -1`) ahead of `b3` so `b3`'s `newIndex` (0)
  differs from its final index in `documents` (1), and wait for pending writes to settle. Verified on Android (Galaxy
  Note 10) and iOS across both builds: all 3 snapshots (`init`, `batch`, `settled`, including
  `docChanges({ includeMetadataChanges: true })` and `docChanges({ includeMetadataChanges: false })`) matched with 0
  semantic mismatches. On Android the records were identical, digest `-1492046283` in both builds.
