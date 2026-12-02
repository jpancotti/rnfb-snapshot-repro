// Seeds the Firestore emulator with bench_500, bench_2000 and bench_5000: synthetic expense-like documents whose shape
// (field count, value types, string lengths, nesting) matches the averages measured on a real account. No real data.
//   firebase emulators:start --only firestore   (in another terminal)
//   node scripts/seed.mjs
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
initializeApp({ projectId: 'demo-rnfb-snapshot-repro' });
const db = getFirestore();

// Calibrated to a real account's expense documents (averages over 2,020 documents, values never read):
// 30 top-level fields and 79 values per document: 48 strings averaging 16 characters, 17 numbers, 9 booleans,
// 6 nulls, in 5 nested maps and 2 arrays. Encoded for the bridge that was about 2.7 KB per document.
let seed = 42;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const text = () => Array.from({ length: Math.max(1, Math.round(16 * (0.5 + random()))) },
    () => String.fromCharCode(97 + Math.floor(random() * 26))).join('');
const number = () => Math.round(random() * 1e6) / 100;

function syntheticDocument(index) {
    const document = { dateInt: 1_760_000_000 + index * 3600 };
    for (let field = 0; field < 12; field++) document[`s${field}`] = text();
    for (let field = 0; field < 6; field++) document[`n${field}`] = number();
    for (let field = 0; field < 3; field++) document[`b${field}`] = random() > 0.5;
    document.note = null;
    for (let map = 0; map < 5; map++) {
        document[`m${map}`] = {
            a: text(), b: text(), c: text(), d: text(), e: text(), f: text(),
            g: number(), h: number(), i: random() > 0.5, j: null,
        };
    }
    for (let array = 0; array < 2; array++) document[`list${array}`] = [text(), text(), text(), text()];
    return document;
}

// Shape check, same counting as the measurement on the real account.
{
    const shape = { topKeys: 0, leaves: 0, strings: 0, strChars: 0, numbers: 0, bools: 0, nulls: 0, maps: 0, arrays: 0 };
    const walk = v => {
        if (v === null) { shape.leaves++; shape.nulls++; }
        else if (typeof v === 'string') { shape.leaves++; shape.strings++; shape.strChars += v.length; }
        else if (typeof v === 'number') { shape.leaves++; shape.numbers++; }
        else if (typeof v === 'boolean') { shape.leaves++; shape.bools++; }
        else if (Array.isArray(v)) { shape.arrays++; v.forEach(walk); }
        else { shape.maps++; Object.values(v).forEach(walk); }
    };
    const sample = 1000;
    for (let index = 0; index < sample; index++) {
        const document = syntheticDocument(index);
        shape.topKeys += Object.keys(document).length;
        Object.values(document).forEach(walk);
    }
    seed = 42;
    const per = key => (shape[key] / sample).toFixed(1);
    console.log(`per document: ${per('topKeys')} top-level fields, ${per('leaves')} values (${per('strings')} strings of ` +
        `${(shape.strChars / shape.strings).toFixed(1)} chars, ${per('numbers')} numbers, ${per('bools')} booleans, ` +
        `${per('nulls')} nulls), ${per('maps')} maps, ${per('arrays')} arrays`);
}

for (const size of [500, 2000, 5000]) {
    const name = `bench_${size}`;
    const existing = await db.collection(name).count().get();
    if (existing.data().count === size) { console.log(`${name}: already ${size} documents`); continue; }
    for (let start = 0; start < size; start += 500) {
        const batch = db.batch();
        for (let index = start; index < Math.min(size, start + 500); index++) {
            batch.set(db.collection(name).doc(`doc${String(index).padStart(5, '0')}`), syntheticDocument(index));
        }
        await batch.commit();
    }
    console.log(`${name}: wrote ${size} documents`);
}
