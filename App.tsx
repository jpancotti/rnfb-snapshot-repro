// Times how long a large Firestore query snapshot takes to reach JavaScript with @react-native-firebase/firestore.
// Runs against the local Firestore emulator (scripts/seed.mjs fills it). Results show on screen and in logcat as [REPRO].
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import {
    collection,
    connectFirestoreEmulator,
    deleteDoc,
    doc,
    getDocs,
    getDocsFromCache,
    getFirestore,
    onSnapshot,
    orderBy,
    query,
    setDoc,
    updateDoc,
    writeBatch,
} from '@react-native-firebase/firestore';

const VARIANT = process.env.EXPO_PUBLIC_VARIANT ?? 'unlabelled';
const EMULATOR_HOST = process.env.EXPO_PUBLIC_EMULATOR_HOST ?? '127.0.0.1';
const SIZES = [500, 2000, 5000];
const RUNS = 5;

const db = getFirestore();
connectFirestoreEmulator(db, EMULATOR_HOST, 8080);

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const canonical = (value: unknown): unknown =>
    Array.isArray(value)
        ? value.map(canonical)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map(k => [k, canonical((value as Record<string, unknown>)[k])]))
          : value;

/** Subscribe, wait for the first snapshot holding all `size` documents, unsubscribe. */
function firstFullSnapshot(name: string, size: number): Promise<{ ms: number; fromCache: boolean }> {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const unsubscribe = onSnapshot(collection(db, name), snapshot => {
            if (snapshot.size < size) return;
            const ms = Date.now() - start;
            unsubscribe();
            resolve({ ms, fromCache: snapshot.metadata.fromCache });
        }, reject);
    });
}

async function timed(fn: () => Promise<{ size: number }>, size: number) {
    const start = Date.now();
    const snapshot = await fn();
    if (snapshot.size !== size) throw new Error(`expected ${size} documents, got ${snapshot.size}`);
    return Date.now() - start;
}

/** Which native serializer is running: the patched one names each added or modified change's document by index ("di"). */
async function nativeSerializer() {
    const snapshot = await getDocs(collection(db, 'bench_500'));
    const changes = snapshot.docChanges() as any[];
    if (!changes.length) return 'unknown (query returned no documents)';
    const withIndex = changes.filter(change => typeof change._nativeData?.di === 'number').length;
    if (withIndex === changes.length) return `patched (documents sent once; ${withIndex}/${changes.length} changes by index)`;
    if (withIndex === 0) return `upstream (documents sent twice; 0/${changes.length} changes by index)`;
    return `mixed (${withIndex}/${changes.length} changes by index)`;
}

async function benchmark(log: (line: string) => void) {
    log(`variant=${VARIANT} emulator=${EMULATOR_HOST}:8080 runs=${RUNS} native=${await nativeSerializer()}`);
    for (const size of SIZES) {
        const name = `bench_${size}`;
        // Warm-up: fills the local cache from the emulator, so every measured run starts from the same state.
        await timed(() => getDocs(collection(db, name)), size);
        const listen: number[] = [];
        const listenCache: boolean[] = [];
        const cacheGet: number[] = [];
        for (let run = 0; run < RUNS; run++) {
            const result = await firstFullSnapshot(name, size);
            listen.push(result.ms);
            listenCache.push(result.fromCache);
            await pause(300);
            cacheGet.push(await timed(() => getDocsFromCache(collection(db, name)), size));
            await pause(300);
        }
        log(`variant=${VARIANT} docs=${size} onSnapshot median=${median(listen)}ms runs=[${listen.join(',')}] fromCache=[${listenCache.join(',')}]`);
        log(`variant=${VARIANT} docs=${size} getDocsFromCache median=${median(cacheGet)}ms runs=[${cacheGet.join(',')}]`);
    }
    await correctness(log);
    await batchCorrectness(log);
    log(`variant=${VARIANT} done`);
}

/**
 * Records every snapshot the app sees while documents are added, modified, removed and reordered, as the app reads it:
 * docs in order with data, and each change's type, document, oldIndex, newIndex and data. The record must be
 * identical with and without the patch.
 */
async function correctness(log: (line: string) => void) {
    const col = collection(db, 'correctness');
    for (const existing of (await getDocs(col)).docs) await deleteDoc(existing.ref);
    for (let index = 0; index < 5; index++) await setDoc(doc(col, `d${index}`), { rank: index, label: `doc ${index}` });

    const records: string[] = [];
    let waiting: (() => void) | null = null;
    const next = () => new Promise<void>(resolve => { waiting = resolve; });
    const first = next();
    const unsubscribe = onSnapshot(query(col, orderBy('rank')), snapshot => {
        records.push(JSON.stringify(canonical({
            docs: snapshot.docs.map(d => [d.id, d.data()]),
            changes: snapshot.docChanges().map(c => [c.type, c.doc.id, c.oldIndex, c.newIndex, c.doc.data()]),
        })));
        const resolve = waiting;
        waiting = null;
        resolve?.();
    });
    await first;
    const step = async (write: () => Promise<void>) => { const seen = next(); await write(); await seen; await pause(300); };
    await step(() => updateDoc(doc(col, 'd2'), { label: 'changed' }));
    await step(() => deleteDoc(doc(col, 'd3')));
    await step(() => setDoc(doc(col, 'd5'), { rank: -1, label: 'new first' }));
    await step(() => updateDoc(doc(col, 'd0'), { rank: 10 }));
    unsubscribe();

    let digest = 0;
    const all = records.join('\n');
    for (let i = 0; i < all.length; i++) digest = (digest * 31 + all.charCodeAt(i)) | 0;
    log(`variant=${VARIANT} correctness snapshots=${records.length} digest=${digest}`);
    records.forEach((record, index) => console.log(`[REPRO] variant=${VARIANT} correctness#${index} ${record}`));
}

/**
 * Multi-change batch in one snapshot: adds a doc and moves another ahead of it in the same batch
 * (so `newIndex` differs from the final index in `documents`), removes a doc, and checks
 * `includeMetadataChanges: true` when pending writes settle.
 */
async function batchCorrectness(log: (line: string) => void) {
    const col = collection(db, 'correctness_batch');
    for (const existing of (await getDocs(col)).docs) await deleteDoc(existing.ref);
    for (let index = 0; index < 3; index++) await setDoc(doc(col, `b${index}`), { rank: index + 1, label: `doc ${index}` });

    const records: string[] = [];
    let phase: 'init' | 'pending' | 'settled' | 'done' = 'init';
    let resolvePhase: (() => void) | null = null;
    const waitPhase = () => new Promise<void>(resolve => { resolvePhase = resolve; });
    const ready = waitPhase();
    const unsubscribe = onSnapshot(query(col, orderBy('rank')), { includeMetadataChanges: true }, snapshot => {
        if (phase === 'init') {
            if (snapshot.metadata.hasPendingWrites || snapshot.size !== 3) return;
            records.push(JSON.stringify(canonical({
                phase: 'init',
                docs: snapshot.docs.map(d => [d.id, d.data()]),
                changes: snapshot.docChanges().map(c => [c.type, c.doc.id, c.oldIndex, c.newIndex, c.doc.data()]),
            })));
            phase = 'pending';
            const r = resolvePhase; resolvePhase = null; r?.();
            return;
        }
        if (phase === 'pending') {
            const changes = snapshot.docChanges();
            if (!changes.length) return;
            records.push(JSON.stringify(canonical({
                phase: 'batch',
                docs: snapshot.docs.map(d => [d.id, d.data()]),
                changes: changes.map(c => [c.type, c.doc.id, c.oldIndex, c.newIndex, c.doc.data()]),
            })));
            if (snapshot.metadata.hasPendingWrites) {
                phase = 'settled';
            } else {
                phase = 'done';
                const r = resolvePhase; resolvePhase = null; r?.();
            }
            return;
        }
        if (phase === 'settled' && !snapshot.metadata.hasPendingWrites) {
            records.push(JSON.stringify(canonical({
                phase: 'settled',
                docs: snapshot.docs.map(d => [d.id, d.data()]),
                changesNoMeta: snapshot.docChanges({ includeMetadataChanges: false }).map(c => [c.type, c.doc.id]),
                changesWithMeta: snapshot.docChanges({ includeMetadataChanges: true }).map(c => [c.type, c.doc.id, c.oldIndex, c.newIndex, c.doc.data(), c.doc.metadata.hasPendingWrites]),
            })));
            phase = 'done';
            const r = resolvePhase; resolvePhase = null; r?.();
        }
    });
    await ready;
    const done = waitPhase();
    const batch = writeBatch(db);
    batch.delete(doc(col, 'b1'));
    batch.set(doc(col, 'b3'), { rank: 0, label: 'added first' });
    batch.update(doc(col, 'b2'), { rank: -1, label: 'moved before added' });
    await batch.commit();
    await done;
    unsubscribe();

    let digest = 0;
    const all = records.join('\n');
    for (let i = 0; i < all.length; i++) digest = (digest * 31 + all.charCodeAt(i)) | 0;
    log(`variant=${VARIANT} batchCorrectness snapshots=${records.length} digest=${digest}`);
    records.forEach((record, index) => console.log(`[REPRO] variant=${VARIANT} batchCorrectness#${index} ${record}`));
}

export default function App() {
    const [lines, setLines] = useState<string[]>([]);
    useEffect(() => {
        const log = (line: string) => {
            console.log(`[REPRO] ${line}`);
            setLines(previous => [...previous, line]);
        };
        // Let launch work settle before timing.
        const timer = setTimeout(() => {
            benchmark(log).catch(error => log(`error ${error?.message ?? error}`));
        }, 3000);
        return () => clearTimeout(timer);
    }, []);
    return (
        <ScrollView contentContainerStyle={styles.container}>
            <StatusBar style="dark" />
            <Text style={styles.title}>RNFB snapshot benchmark</Text>
            {lines.map((line, index) => <Text key={index} style={styles.line}>{line}</Text>)}
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    container: { flexGrow: 1, padding: 24, paddingTop: 64, gap: 8, backgroundColor: '#ffffff' },
    title: { fontSize: 20, fontWeight: '600', color: '#000000' },
    line: { fontFamily: 'monospace', fontSize: 12, color: '#000000' },
});
