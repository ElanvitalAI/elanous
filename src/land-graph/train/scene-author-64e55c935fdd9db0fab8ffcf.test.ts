// SCENE-AUTHOR-64E55C935FDD9DB0FAB8FFCF · RAIL-WAIT-TRAIN-MERGE-IDLE — the real merge step (live.ts `landMergeLocked`, which spawns the
// merge through the kernel flock in upgrade-handoff.ts `withTrainMergeLock`) is serialized, and a lock wait cut by its bound is a
// transport HOLD (requeue on the same head) — never a refusal and never a merge that started anyway.
// Disabling the lock (withTrainMergeLock not taking the advisory lock) fails all three tests.
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { landMergeLocked } from './live.js';
import { runSimKit } from '../../ux-sim/simkit/run.js';

const mergeArgv = (script: string) => ['sh', '-c', script];
const opts = { env: process.env, retryMs: 10 } as const;

test('a merge waiting on a held lock past its bound is held (not refused) and never spawns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rail-wait-bound-'));
  const lockFile = join(dir, 'merge.lock');
  const marker = join(dir, 'ran');
  const holder = tryAdvisoryFileLock(lockFile);
  try {
    if (!holder) throw new Error('Expected an uncontended fixture lock');
    // 출처: #48850 held-lock fixture — 15 retry intervals at 10 ms; the lock stays held until return, with no elapsed-time assertion.
    const out = await landMergeLocked({ ...opts, lockFile, timeoutMs: 150, argv: mergeArgv(`echo ran > ${marker}`) });
    expect(out.landed).toBe(false);
    expect(out.held).toBe(true);
    expect(out.detail).toContain('merge lock: deadline');
    expect(existsSync(marker)).toBe(false);
  } finally { holder?.(); rmSync(dir, { recursive: true, force: true }); }
});

test('with the lock free the merge runs and lands', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rail-wait-free-'));
  const marker = join(dir, 'ran');
  try {
    const out = await landMergeLocked({ ...opts, lockFile: join(dir, 'merge.lock'), timeoutMs: 5000, argv: mergeArgv(`echo ran > ${marker}`) });
    expect(out.landed).toBe(true);
    expect(existsSync(marker)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('two real merge processes never overlap: the second starts only after the first has ended', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rail-wait-serial-'));
  const lockFile = join(dir, 'merge.lock');
  const log = join(dir, 'log');
  const merge = (name: string) => landMergeLocked({
    ...opts, lockFile, timeoutMs: 10_000, argv: mergeArgv(`echo start-${name} >> ${log}; sleep 0.3; echo end-${name} >> ${log}`),
  });
  try {
    const first = merge('a');
    await Bun.sleep(100); // a holds the lock, b must wait for it
    const second = merge('b');
    const [a, b] = await Promise.all([first, second]);
    expect(a.landed && b.landed).toBe(true);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['start-a', 'end-a', 'start-b', 'end-b']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('SimKit verifies the #48850 retry through the registered rail pack', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'rail-retry-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-48850-PROOF',
      seeds: [1],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-48850-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);

test('SimKit verifies that the landing line stops when told through the registered supervisors pack', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'landing-line-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/LANDING-LINE-STOPS-WHEN-TOLD', seeds: [1], isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['LANDING-LINE-STOPS-WHEN-TOLD']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 30_000);
