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

const ROOT = resolve(import.meta.dir, '../../..');
const policy = parseLandTrainPolicy(readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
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
  expect(policy.intake.resolve).toEqual({ mode: 'child', timeoutSec: 600 });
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

test('the REAL `eln land train resolve` child (isolated HOME · stub gh = the GitHub boundary) answers the serve\'s JSON while a shard child exits on time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'serve-starve-real-'));
  try {
    mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'repo'));
    spawnSync('git', ['-C', join(dir, 'repo'), 'init', '-q']);
    // GitHub boundary: PR 999999 is merged (the resolve's direct state read) — no snapshot, no network
    writeFileSync(join(dir, 'bin', 'gh'), '#!/bin/sh\necho \'{"state":"closed","merged_at":"2026-12-11T00:00:00Z"}\'\n');
    chmodSync(join(dir, 'bin', 'gh'), 0o755);
    const env = { HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, LAND_TRAIN_REPO: join(dir, 'repo'), ELANOUS_ACTOR: 'sim' };
    const r = await scene(childResolve({ timeoutMs: 120_000, env }) /* the production default bin — the serve's own `elanous` */, [999999]);
    expect(r.out).toEqual({ cars: [], skipped: [{ pr: 999999, why: 'state MERGED' }] });
    expect(r.shardSeenMs).toBeLessThan(r.resolvedMs); // the shard exit was served while the real child resolved
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 150_000);
