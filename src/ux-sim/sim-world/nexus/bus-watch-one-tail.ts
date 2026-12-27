// BUS-WATCH-ONE-TAIL — One reader of the bus stream per process, reading only what was added.
// Exercises the shipped watchBus + createHqMailStreamServer + busPost entries in ctx.universeRoot.
import { strict as assert } from 'node:assert';
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { busPost, contextBusStreamFile, watchBus, type BusItem } from '../../../context-bus/stream.js';
import { liveHqMailPolicy } from '../../../kit/remote-hand/hq-mail-policy.js';
import { createHqMailStreamServer } from '../../../kit/remote-hand/hq-mail-stream.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'BUS-WATCH-ONE-TAIL';

const id = (n: number): string => `b-${String(n).padStart(6, '0')}`;
const line = (n: number, space = 'OP', body = `line ${n}`): string =>
  `${JSON.stringify({ id: id(n), at: '2026-12-24T00:00:00.000Z', type: 'status', from: 'X', body, refs: [], space })}\n`;
const lines = (from: number, to: number, space = 'OP'): string =>
  Array.from({ length: to - from + 1 }, (_, i) => line(from + i, space)).join('');

async function waitFor(cond: () => boolean, timeoutMs = 4000, stepMs = 15): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() >= deadline) throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (buf: string) => boolean,
  timeoutMs = 4000,
): Promise<string> {
  const dec = new TextDecoder();
  let buf = '';
  const deadline = Date.now() + timeoutMs;
  while (!predicate(buf)) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`stream read timed out after ${timeoutMs}ms; got=${buf.slice(0, 200)}`);
    const next = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`stream chunk timed out after ${left}ms`)), left)),
    ]);
    if (next.done) throw new Error(`stream closed early; got=${buf.slice(0, 200)}`);
    buf += dec.decode(next.value, { stream: true });
  }
  return buf;
}

function countSseBusItems(buf: string): number {
  let count = 0;
  for (const part of buf.split('\n\n')) {
    if (!part.includes('event: bus\n')) continue;
    const dataLine = part.split('\n').find((l) => l.startsWith('data: '));
    if (!dataLine) continue;
    const parsed = JSON.parse(dataLine.slice('data: '.length)) as unknown[];
    if (Array.isArray(parsed)) count += parsed.length;
  }
  return count;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: cell,
    title: 'One reader of the bus stream per process, reading only what was added',
    async run(ctx) {
      const root = join(ctx.universeRoot, `s${ctx.seed}`);
      rmSync(root, { recursive: true, force: true });
      const stops: Array<() => void> = [];
      const aborts: AbortController[] = [];
      const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
      const chmodRestore: string[] = [];

      try {
        // ── C1: One added line is parsed once in the daemon, however many watchers there are ──────────────────────
        {
          const c1Root = join(root, 'c1');
          const file = contextBusStreamFile(c1Root);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, lines(1, 200));

          const watcherCount = 25;
          const got: string[][] = [];
          for (let i = 0; i < watcherCount; i++) {
            const mine: string[] = [];
            got.push(mine);
            stops.push(watchBus(c1Root, (items: BusItem[]) => mine.push(...items.map((x) => x.id))));
          }

          const origParse = JSON.parse;
          let busLineParses = 0;
          JSON.parse = ((text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown) => {
            if (typeof text === 'string' && text.startsWith('{"id":"b-')) busLineParses += 1;
            return origParse.call(JSON, text, reviver);
          }) as typeof JSON.parse;

          try {
            appendFileSync(file, line(201));
            await waitFor(() => got.every((g) => g.length >= 1));
            for (const g of got) assert.deepEqual(g, [id(201)]);
            assert.equal(busLineParses, 1, `expected 1 JSON.parse for 1 added line across ${watcherCount} watchers, got ${busLineParses}`);
          } finally {
            JSON.parse = origParse;
          }
          ctx.recorder.event('c1.one-parse', { watchers: watcherCount, busLineParses });
        }

        // ── E1: Half-written last line, replaced, shortened, restarted file, late/resumed watchers ──────────────
        {
          // 1) Half-written last line (split inside a Korean UTF-8 character) waits for newline, then comes once.
          const halfRoot = join(root, 'e1-half');
          const halfFile = contextBusStreamFile(halfRoot);
          mkdirSync(dirname(halfFile), { recursive: true });
          writeFileSync(halfFile, lines(1, 3));
          const halfItems: BusItem[] = [];
          let halfGot: BusItem[] = halfItems;
          stops.push(watchBus(halfRoot, (items) => halfGot.push(...items)));
          const whole = Buffer.from(line(4, 'OP', '한글'), 'utf8');
          const cut = whole.indexOf(Buffer.from('글')) + 1;
          appendFileSync(halfFile, whole.subarray(0, cut));
          await new Promise((r) => setTimeout(r, 80));
          assert.deepEqual(halfGot, [], 'half-written line must not emit before newline');
          halfGot = halfItems;
          appendFileSync(halfFile, whole.subarray(cut));
          await waitFor(() => halfGot.length >= 1);
          assert.equal(halfGot.length, 1);
          assert.equal(halfGot[0]!.id, id(4));
          assert.equal(halfGot[0]!.body, '한글');

          // 2) Replaced file (rollup via rename): old lines do not repeat, new line is not lost.
          const repRoot = join(root, 'e1-replace');
          const repFile = contextBusStreamFile(repRoot);
          mkdirSync(dirname(repFile), { recursive: true });
          writeFileSync(repFile, lines(1, 20));
          const repGot: string[] = [];
          stops.push(watchBus(repRoot, (items) => repGot.push(...items.map((x) => x.id))));
          writeFileSync(`${repFile}.tmp`, lines(10, 21));
          renameSync(`${repFile}.tmp`, repFile);
          await waitFor(() => repGot.length >= 1);
          appendFileSync(repFile, line(22));
          await waitFor(() => repGot.length >= 2);
          assert.deepEqual(repGot, [id(21), id(22)]);

          // 3) Shortened file: nothing is lost or repeated.
          const shortRoot = join(root, 'e1-short');
          const shortFile = contextBusStreamFile(shortRoot);
          mkdirSync(dirname(shortFile), { recursive: true });
          writeFileSync(shortFile, lines(1, 20));
          const shortGot: string[] = [];
          stops.push(watchBus(shortRoot, (items) => shortGot.push(...items.map((x) => x.id))));
          writeFileSync(shortFile, lines(19, 21));
          await waitFor(() => shortGot.length >= 1);
          assert.deepEqual(shortGot, [id(21)]);

          // 4) Restarted file (removed and recreated) + stream that does not exist yet.
          const rstRoot = join(root, 'e1-restart');
          const rstFile = contextBusStreamFile(rstRoot);
          mkdirSync(dirname(rstFile), { recursive: true });
          writeFileSync(rstFile, lines(1, 3));
          const rstGot: string[] = [];
          stops.push(watchBus(rstRoot, (items) => rstGot.push(...items.map((x) => x.id))));
          rmSync(rstFile);
          await new Promise((r) => setTimeout(r, 30));
          writeFileSync(rstFile, line(4));
          await waitFor(() => rstGot.length >= 1);
          assert.deepEqual(rstGot, [id(4)]);

          const newRoot = join(root, 'e1-missing');
          const newFile = contextBusStreamFile(newRoot);
          const newGot: string[] = [];
          stops.push(watchBus(newRoot, (items) => newGot.push(...items.map((x) => x.id))));
          assert.equal(existsSync(newFile), false);
          writeFileSync(newFile, line(1));
          await waitFor(() => newGot.length >= 1);
          assert.deepEqual(newGot, [id(1)]);

          // 5) Late and resumed watchers: no line lost or given twice.
          const lrRoot = join(root, 'e1-late-resumed');
          const lrFile = contextBusStreamFile(lrRoot);
          mkdirSync(dirname(lrFile), { recursive: true });
          writeFileSync(lrFile, lines(1, 5));
          const early: string[] = [];
          const resumed: string[] = [];
          stops.push(watchBus(lrRoot, (items) => early.push(...items.map((x) => x.id))));
          stops.push(watchBus(lrRoot, (items) => resumed.push(...items.map((x) => x.id)), { fromId: id(3) }));
          assert.deepEqual(resumed, [id(4), id(5)]);
          appendFileSync(lrFile, line(6));
          await waitFor(() => early.length >= 1 && resumed.length >= 3);
          const late: string[] = [];
          const all: string[] = [];
          stops.push(watchBus(lrRoot, (items) => late.push(...items.map((x) => x.id))));
          stops.push(watchBus(lrRoot, (items) => all.push(...items.map((x) => x.id)), { fromId: null }));
          appendFileSync(lrFile, line(7));
          await waitFor(() => early.length >= 2 && resumed.length >= 4 && late.length >= 1 && all.length >= 7);
          assert.deepEqual(early, [id(6), id(7)]);
          assert.deepEqual(resumed, [id(4), id(5), id(6), id(7)]);
          assert.deepEqual(late, [id(7)]);
          assert.deepEqual(all, [1, 2, 3, 4, 5, 6, 7].map(id));
          ctx.recorder.event('e1.stream-edge-cases', { ok: true });
        }

        // ── E2: A read or one watcher fails: it catches up alone and the others go on ──────────────────────────
        {
          // 1) One watcher throws: others are not delayed; throwing watcher catches up alone without duplicates.
          const wRoot = join(root, 'e2-watcher');
          const wFile = contextBusStreamFile(wRoot);
          mkdirSync(dirname(wFile), { recursive: true });
          writeFileSync(wFile, lines(1, 3));
          let broken = true;
          const bad: string[] = [];
          const good: string[] = [];
          stops.push(watchBus(wRoot, (items) => {
            if (broken) throw new Error('simulated watcher failure');
            bad.push(...items.map((x) => x.id));
          }));
          stops.push(watchBus(wRoot, (items) => good.push(...items.map((x) => x.id))));

          appendFileSync(wFile, line(4));
          await waitFor(() => good.length >= 1);
          assert.deepEqual(good, [id(4)]);
          assert.deepEqual(bad, []);

          broken = false;
          appendFileSync(wFile, line(5));
          await waitFor(() => bad.length >= 2 && good.length >= 2);
          assert.deepEqual(bad, [id(4), id(5)]);
          assert.deepEqual(good, [id(4), id(5)]);

          // 2) A failed read loses nothing and retries without a new line (skip chmod check only if root/win32).
          if (process.platform !== 'win32' && process.getuid?.() !== 0) {
            const rRoot = join(root, 'e2-read');
            const rFile = contextBusStreamFile(rRoot);
            mkdirSync(dirname(rFile), { recursive: true });
            writeFileSync(rFile, lines(1, 3));
            const rGot: string[] = [];
            stops.push(watchBus(rRoot, (items) => rGot.push(...items.map((x) => x.id))));
            chmodRestore.push(rFile);
            chmodSync(rFile, 0o200);
            appendFileSync(rFile, line(4));
            await new Promise((r) => setTimeout(r, 80));
            assert.deepEqual(rGot, []);
            chmodSync(rFile, 0o600);
            await waitFor(() => rGot.length >= 1, 4000);
            assert.deepEqual(rGot, [id(4)]);
          }
          ctx.recorder.event('e2.failure-recovery', { ok: true });
        }

        // ── U1: 28 lines posted within 5s while 25 hand streams are open and the daemon keeps answering ──────────
        {
          const u1Root = join(root, 'u1');
          const u1File = contextBusStreamFile(u1Root);
          mkdirSync(dirname(u1File), { recursive: true });
          writeFileSync(u1File, lines(1, 200));

          const handCount = 25;
          const postCount = 28;
          const maxElapsedMs = 5000;

          const server = createHqMailStreamServer({
            read: (seat) => ({ seat, messages: [] }),
            watchBell: () => () => {},
            watchBus: (_seat, onItems) => watchBus(u1Root, (items) => onItems(items), { space: 'OP' }),
            policy: () => ({ ...liveHqMailPolicy(), keepaliveMs: 60_000 }),
          });

          const streamPromises: Promise<string>[] = [];
          for (let i = 1; i <= handCount; i++) {
            const seat = `HAND-${String(i).padStart(2, '0')}`;
            const ac = new AbortController();
            aborts.push(ac);
            const res = server.handle(new Request(`http://sim.local/hq/mail/stream?seat=${seat}`, { signal: ac.signal }));
            assert.equal(res.status, 200);
            const reader = res.body!.getReader();
            readers.push(reader);
            // Drain initial inbox frame so the stream is confirmed open and subscribed.
            const initial = await readUntil(reader, (b) => b.includes('event: inbox\n'));
            assert.ok(initial.includes(`"seat":"${seat}"`));
            streamPromises.push(readUntil(reader, (b) => countSseBusItems(b) >= postCount, 5000));
          }

          assert.equal(server.stats().open, handCount);
          const startedAt = Date.now();
          for (let i = 1; i <= postCount; i++) {
            const res = busPost(u1Root, { type: 'status', from: 'OP', body: `u1-msg-${i}`, source: 'sim' }, { space: 'OP', now: startedAt + i });
            assert.equal(res.kind, 'posted');
          }

          // Daemon keeps answering while 25 hand streams are open and receiving 28 lines.
          const probeAc = new AbortController();
          aborts.push(probeAc);
          const probe = server.handle(new Request('http://sim.local/hq/mail/stream?seat=HAND-PROBE', { signal: probeAc.signal }));
          assert.equal(probe.status, 200);
          const probeReader = probe.body!.getReader();
          readers.push(probeReader);
          const probeInbox = await readUntil(probeReader, (b) => b.includes('event: inbox\n'));
          assert.ok(probeInbox.includes('"seat":"HAND-PROBE"'));

          const buffers = await Promise.all(streamPromises);
          const elapsedMs = Date.now() - startedAt;
          for (const buf of buffers) {
            assert.equal(countSseBusItems(buf), postCount);
          }
          assert.ok(elapsedMs < maxElapsedMs, `expected 28 posts across 25 streams in < ${maxElapsedMs}ms, took ${elapsedMs}ms`);

          ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: postCount, timeMs: elapsedMs });
          ctx.recorder.event('u1.daemon-load', { handStreams: handCount, postedLines: postCount, elapsedMs, openStats: server.stats().open });
        }

        return { ok: true };
      } finally {
        for (const f of chmodRestore) {
          try { if (existsSync(f)) chmodSync(f, 0o600); } catch { /* ignore */ }
        }
        for (const stop of stops) {
          try { stop(); } catch { /* ignore */ }
        }
        for (const reader of readers) {
          try { await reader.cancel(); } catch { /* ignore */ }
        }
        for (const ac of aborts) {
          try { ac.abort(); } catch { /* ignore */ }
        }
      }
    },
  },
];
