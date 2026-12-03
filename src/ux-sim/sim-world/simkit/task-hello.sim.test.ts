// SIMKIT-EXAMPLE-TASK-HELLO — the example through the real kit pipeline (graph simkit-run · kernel · isolation) and the A/B
// pipeline (graph simkit-ab · decision node) with an in-process side. Literals only.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKitAb } from '../../simkit/ab.js';
import { runSimKit } from '../../simkit/run.js';

const parent = mkdtempSync(join(tmpdir(), 'simkit-hello-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));
const VARIANT = 'ELANOUS_SIMKIT_HELLO_VARIANT';

async function run(seeds: number[], variant?: string) {
  const prior = process.env[VARIANT];
  if (variant) process.env[VARIANT] = variant; else delete process.env[VARIANT];
  try { return await runSimKit({ ref: 'simkit/task-hello', seeds, isolate: 'inline', parent, publish: () => null, sourceHead: null }); }
  finally { if (prior === undefined) delete process.env[VARIANT]; else process.env[VARIANT] = prior; }
}

describe('task-hello through SimKit', () => {
  test('green on 2 seeds × both engines · exact metrics · isolation env seen by every run · digest repeats', async () => {
    const first = await run([1, 2]);
    expect(first.graphStatus).toBe('done');
    expect(first.receipt.verdict).toBe('green');
    expect(first.receipt.scenes).toEqual(['TASK-HELLO', 'TASK-HELLO-NO-GUESS']);
    expect(first.receipt.totals).toMatchObject({ runs: 4, pass: 4, xfail: 0, failures: 0 });
    // variant a: 2 greeted tasks × 3 calls + 1 asked task × 4 calls = 10 calls per seed-engine · 4 seed-engines
    expect(first.receipt.totals.metrics).toEqual({ tasks: 12, completed: 12, calls: 40, costUsd: 0.04, hints: 4, timeMs: 32000, isolated: 8 });
    const again = await run([1, 2]);
    expect(again.receipt.digest).toBe(first.receipt.digest);
  });
  test('variant c (never asks) still passes NO-GUESS by refusing — and completes 2 of 3 tasks', async () => {
    const c = await run([1], 'c');
    expect(c.receipt.verdict).toBe('green');
    expect(c.receipt.totals.metrics).toMatchObject({ tasks: 6, completed: 4, hints: 0 });
  });
  test('A/B: variant b vs a → b-better (cost) · c vs a → b-regressed (completion)', async () => {
    const side = async (_s: 'a' | 'b', _dir: string, _sha: string | null, env: Readonly<Record<string, string>>) => (await run([1], env[VARIANT])).receipt;
    const git = () => ({ status: 0, stdout: 'f'.repeat(40), stderr: '' });
    const ab = (b: string) => runSimKitAb({ pack: 'simkit/task-hello', seeds: [1], engine: 'both', parent, runSide: side, git,
      a: { ref: parent, env: { [VARIANT]: 'a' } }, b: { ref: parent, env: { [VARIANT]: b } } });
    const better = (await ab('b')).receipt;
    expect(better.verdict).toBe('b-better');
    expect(better.axes!.input).toMatchObject({ completion_delta: 0, cost_ratio: 0.4, cost_axis: -1, time_ratio: 0.4, time_from_metric: 1, b_new_failures: 0 });
    const worse = (await ab('c')).receipt;
    expect(worse.verdict).toBe('b-regressed');
    expect(worse.decision!.rationale).toBe('B completes fewer scenes');
  });
});

describe('no OS sandbox on this host (inside a capsule)', () => {
  test('falls back to inline, still green, and the receipt says so', async () => {
    const r = await runSimKit({ ref: 'simkit/TASK-HELLO', seeds: [1], parent, publish: () => null, sourceHead: null,
      sandboxAvailable: () => 'network-zero simulation requires a usable Linux unshare -rn or bwrap --unshare-net' });
    expect(r.receipt.verdict).toBe('green');
    expect(r.receipt.sandbox).toBe('inline');
    expect(r.receipt.events).toEqual(['sandbox-unavailable: ran inline without the OS network wall (network-zero simulation requires a usable Linux unshare -rn or bwrap --unshare-net)']);
  });
});
