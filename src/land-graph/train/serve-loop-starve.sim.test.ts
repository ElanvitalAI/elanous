// TRAIN-SERVE-LOOP-STARVE (0.4.12 P0 · 12-12 03:2x KST): the serve's resolve held the main thread (spawnSync git per car ⊕ a 16 MB
// ledger parse) — `sample` of the live worker: 68 % spawnSync waits · 28 % sync reads · finished shard children <defunct> 2–6 min.
// Scene: one train's shard child (async, 200 ms) finishes WHILE the pick resolves the window (1.5 s of work).
//   inline (old) — the resolve is a spawnSync: the shard's exit is seen only after the resolve · the event loop ticks ~0 times
//   child  (new) — the resolve is `land train resolve` in its own process: the exit is seen on time · the loop keeps ticking
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { childResolve, sh } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

const ROOT = resolve(import.meta.dir, '../../..');
const policy = parseLandTrainPolicy(readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
test('the merged train reader scene checks both implementations through the registered world', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-reader-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'land', seed: 1, engine: 'legacy', only: 'TRAIN-KEEPS-ONE-READER-OPEN', stateRoot: root, runId: 'reader-merge', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);

const RESOLVE_MS = 1500;
const SHARD_MS = 200;

/** A stand-in `elanous` bin: `land train resolve --json <prs>` works RESOLVE_MS then prints the serve's JSON line (or fails). */
function fakeBin(dir: string, body: string): string {
  const f = join(dir, 'bin.ts');
  writeFileSync(f, `const prs = process.argv.slice(6).map(Number);\nawait new Promise((r) => setTimeout(r, ${RESOLVE_MS}));\n${body}\n`);
  return f;
}

async function scene(resolveWindow: (prs: number[]) => Promise<unknown>, prsIn: number[] = [101, 102, 103]) {
  let ticks = 0;
  const t0 = performance.now();
  const timer = setInterval(() => { ticks++; }, 50);
  let shardSeenMs = -1;
  const shard = sh('sleep', [String(SHARD_MS / 1000)], { timeoutMs: 10_000 }).then(() => { shardSeenMs = performance.now() - t0; });
  const out = await resolveWindow(prsIn);
  const resolvedMs = performance.now() - t0;
  await shard;
  clearInterval(timer);
  return { ticks, shardSeenMs, resolvedMs, out };
}

test('policy: the shipped serve resolves in a child (rollback = inline)', () => {
  expect(policy.intake.resolve).toEqual({ mode: 'child', timeoutSec: 600, parts: 3 });
});

test('old inline resolve (spawnSync) starves the loop: the finished shard child is seen only after the resolve — RED shape', async () => {
  const r = await scene(async () => { spawnSync('sleep', [String(RESOLVE_MS / 1000)]); return { cars: [], skipped: [] }; });
  expect(r.shardSeenMs).toBeGreaterThanOrEqual(RESOLVE_MS - 100); // the 200 ms child waited the whole resolve
  expect(r.ticks).toBeLessThanOrEqual(2);
});

test('child resolve: the shard child is seen on time and the loop keeps ticking while the window resolves', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'serve-starve-'));
  try {
    const bin = fakeBin(dir, `process.stdout.write('noise line\\n' + JSON.stringify({ cars: prs.map((pr) => ({ pr, head: 'a'.repeat(40), files: ['src/' + pr + '.ts'], changedLines: 1, priorRefusals: 0, receipt: 'G' })), skipped: [] }) + '\\n');`);
    const r = await scene(childResolve({ timeoutMs: 30_000, bin }));
    expect(r.shardSeenMs).toBeLessThan(RESOLVE_MS / 2);
    expect(r.resolvedMs).toBeGreaterThanOrEqual(RESOLVE_MS - 100);
    expect(r.ticks).toBeGreaterThanOrEqual(10);
    expect((r.out as { cars: { pr: number }[] }).cars.map((c) => c.pr)).toEqual([101, 102, 103]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A-LOOK-IN-PARTS: three children read the window side by side, the answer keeps its order, and a child that fails leaves only its own PRs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'serve-starve-'));
  try {
    const bin = join(dir, 'bin.ts'), took: number[][] = [], asked: number[][] = [], prs = [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
    writeFileSync(bin, `const a = process.argv.slice(6), share = a[0] === '--share' ? Number(a.splice(0, 2)[1]) : 1, prs = a.map(Number);
await new Promise((r) => setTimeout(r, ${RESOLVE_MS})); // the work of a look
if (prs.includes(7)) process.exit(3);
if (prs.includes(12)) await new Promise((r) => setTimeout(r, 300)); // the first part ends last
process.stdout.write(JSON.stringify({ cars: prs.slice(1).map((pr) => ({ pr, share })), skipped: [{ pr: prs[0], why: 'merge conflict with main: a.ts', wait: 'clash-with-main', hold: { head: 'a'.repeat(40) } }] }) + '\\n');\n`);
    for (const parts of [1, 3]) {
      const t0 = performance.now(), out = await childResolve({ timeoutMs: 30_000, bin, parts: () => parts, clashes: async found => { asked.push(found.map(c => c.pr)); } })(parts === 1 ? prs.filter(pr => pr !== 7) : prs); took.push([performance.now() - t0]);
      if (parts === 1) { expect(out.cars.map(c => c.pr)).toEqual([11, 10, 9, 8, 6, 5, 4, 3, 2, 1]); expect(out.cars[0]).toMatchObject({ share: 1 }); continue; }
      expect(out.cars.map(c => c.pr)).toEqual([11, 10, 9, 3, 2, 1]); expect(out.cars[0]).toMatchObject({ share: 3 });
      expect(out.skipped.map(s => [s.pr, !!s.transient])).toEqual([[12, false], [8, true], [7, true], [6, true], [5, true], [4, false]]);
    }
    expect(took[1]![0]!).toBeLessThan(2 * RESOLVE_MS); // three parts one after the other would take three times the work
    expect(asked).toEqual([[12, 4]]); // repair is asked for once and in the order of the queue, whichever part ended first; a single child asks by itself
    // few PRs stay in one child
    expect((await childResolve({ timeoutMs: 30_000, bin, parts: () => 3 })([1, 2, 3])).cars[0]).toMatchObject({ share: 1 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000); // three looks of 1.5 s and their children

test('a failing or overrunning resolve child = every PR a transient skip (the lines stay queued)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'serve-starve-'));
  try {
    const failing = await childResolve({ timeoutMs: 30_000, bin: fakeBin(dir, `console.error('boom'); process.exit(3);`) })([7, 8]);
    expect(failing.cars).toEqual([]);
    expect(failing.skipped.map((s) => [s.pr, s.transient, s.why.startsWith('resolve child rc=3')])).toEqual([[7, true, true], [8, true, true]]);
    const slow = await childResolve({ timeoutMs: 300, bin: fakeBin(dir, `process.stdout.write('{"cars":[],"skipped":[]}\\n');`) })([9]);
    expect(slow.skipped).toEqual([{ pr: 9, why: expect.stringMatching(/^resolve child timed out/), transient: true }]);
    expect(await childResolve({ timeoutMs: 300, bin: '/nonexistent' })([])).toEqual({ cars: [], skipped: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an incomplete or unsolicited child answer leaves every requested PR queued', async () => {
  for (const out of ['{"cars":[],"skipped":[]}', '{"cars":[{"pr":99}],"skipped":[{"pr":7}]}', 'unknown', '{broken']) {
    const resolve = childResolve({ timeoutMs: 1000, run: async () => ({ rc: 0, out }) });
    const result = await resolve([7, 8]);
    expect(result.cars).toEqual([]);
    expect(result.skipped.map(s => [s.pr, s.transient])).toEqual([[7, true], [8, true]]);
  }
});

test('the REAL `eln land train resolve` child (isolated HOME · stub gh = the GitHub boundary) answers the serve\'s JSON while a shard child exits on time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'serve-starve-real-'));
  try {
    mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'repo'));
    spawnSync('git', ['-C', join(dir, 'repo'), 'init', '-q']);
    // GitHub boundary: PR 999999 is merged (the resolve's direct state read) — no snapshot, no network
    writeFileSync(join(dir, 'bin', 'gh'), '#!/bin/sh\necho \'{"state":"closed","merged_at":"2026-12-11T00:00:00Z"}\'\n');
    chmodSync(join(dir, 'bin', 'gh'), 0o755);
    const env = { HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, LAND_TRAIN_REPO: join(dir, 'repo'), ELANOUS_ACTOR: 'sim' };
    const reader = childResolve({ timeoutMs: 120_000, env });
    try {
      const r = await scene(reader, [999999]);
      expect(r.out).toEqual({ cars: [], skipped: [{ pr: 999999, why: 'state MERGED' }] });
      expect(await reader([999999])).toEqual({ cars: [], skipped: [{ pr: 999999, why: 'state MERGED' }] });
      expect(r.shardSeenMs).toBeLessThan(r.resolvedMs);
    } finally { reader.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 150_000);
