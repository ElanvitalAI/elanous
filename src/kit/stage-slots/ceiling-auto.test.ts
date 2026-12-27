import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, type Job } from '../gate-desk/index.js';
import { deskRoot } from '../gate-desk/live.js';
import { setOpsValue } from '../ops-values/door.js';
import { resetOpsValuesMemo } from '../ops-values/reader.js';
import { reconcileStageCeilings } from './ceiling-auto.js';
import { runStageSlotsNode } from './node.js';
import { liveStageSlotsPolicy, stageSlotsPolicyPath, stageSlotsSnapshotPath } from './live.js';

const ONE_MINUTE_MS = 60_000;
const T0 = Date.parse('2026-12-23T04:02:00.000Z');
const dirs: string[] = [];

afterEach(() => {
  resetOpsValuesMemo();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ceiling-auto-'));
  dirs.push(dir);
  const snap = stageSlotsSnapshotPath(dir);
  mkdirSync(join(dir, 'loop-agents', 'guardian'), { recursive: true });
  mkdirSync(deskRoot(dir), { recursive: true });
  const initialSlotCount = 8;
  writeFileSync(snap, JSON.stringify({ at: new Date(T0).toISOString(), stages: { 'cheap-check': { cap: initialSlotCount, lastGoodCap: initialSlotCount, why: 'demand' } } }));
  return dir;
}

function writeDeskScale(root: string, at: number, lane: Partial<{ capBound: boolean; hostRoom: number; capRoom: number; queued: number; oldestAgeMin: number }> = {}): void {
  writeFileSync(join(deskRoot(root), 'last-scale.json'), JSON.stringify({
    at: new Date(at).toISOString(),
    lanes: [{
      lane: 'cheap-check',
      capBound: lane.capBound ?? true,
      hostRoom: lane.hostRoom ?? 14,
      capRoom: lane.capRoom ?? 0,
      queued: lane.queued ?? 71,
      oldestAgeMin: lane.oldestAgeMin ?? 284,
      running: 8,
      room: 0,
      needSlots: 10,
      estMin: 8,
      targetMin: 10,
      over: true,
    }],
  }));
}

function writeJobs(root: string, jobs: Array<{ key: string; status: Job['status']; endedAt: number; why?: string }>): void {
  const store = fileDeskStore(deskRoot(root));
  mkdirSync(join(store.root, 'jobs'), { recursive: true });
  for (const j of jobs) {
    const iso = new Date(j.endedAt).toISOString();
    store.write({
      schema: 1,
      key: j.key,
      kind: 'cheap-check',
      by: 'TRAIN-MANAGER',
      params: { pr: '1', head: j.key, main: 'm1' },
      status: j.status,
      attempt: 1,
      submittedAt: iso,
      queuedAt: iso,
      startedAt: iso,
      endedAt: iso,
      updatedAt: iso,
      result: j.status === 'done' ? { rc: 0 } : { rc: null, why: j.why ?? 'failed' },
    } as Job);
  }
}

function writePulse(root: string, at: number, ratio: number): void {
  writeFileSync(join(root, 'loop-agents', 'guardian', 'last-pulse.json'), JSON.stringify({
    at: new Date(at).toISOString(),
    hqLoad: { host: 'hq', at, ratio, anywhereProcesses: 0, workloads: [], healthySince: ratio <= 1 ? at : null, validUntil: at + 5 * ONE_MINUTE_MS, done: ratio <= 1 },
  }));
}

const ceilingOf = (root: string, now: number): number | undefined =>
  liveStageSlotsPolicy(stageSlotsPolicyPath(), { stateRoot: root, now }).stages['cheap-check']?.ceiling;

describe('STAGE-CEILING-RAISES-ITSELF', () => {
  test('raises cap-bound lane with host room by one step with expiry, and restores previous on expiry', async () => {
    const root = makeRoot();
    await setOpsValue({ key: 'stage-slots.yaml#stages.cheap-check.ceiling', value: 10, by: 'OP', why: 'operator baseline' }, { stateRoot: root, now: new Date(T0 - 10 * ONE_MINUTE_MS) });
    writeDeskScale(root, T0);
    writeJobs(root, [
      { key: 'c1', status: 'done', endedAt: T0 - 5 * ONE_MINUTE_MS },
      { key: 'c2', status: 'done', endedAt: T0 - 2 * ONE_MINUTE_MS },
    ]);
    writePulse(root, T0, 0.5);

    const actions = await reconcileStageCeilings({ stateRoot: root, now: T0, ttlMin: 60, ghShareLeft: 0.8 });
    expect(actions.some(a => a.includes('raised 10→11'))).toBe(true);
    expect(ceilingOf(root, T0)).toBe(11);

    // Repeated call in the same state does not double-raise.
    const repeat = await reconcileStageCeilings({ stateRoot: root, now: T0 + 5 * ONE_MINUTE_MS, ttlMin: 60, ghShareLeft: 0.8 });
    expect(repeat).toEqual([]);
    expect(ceilingOf(root, T0 + 5 * ONE_MINUTE_MS)).toBe(11);

    // At expiry, ops-values automatically restores the previous operator value (10).
    expect(ceilingOf(root, T0 + 60 * ONE_MINUTE_MS)).toBe(10);
  });

  test('reverts to previous ceiling when finished checks per 20 min do not increase', async () => {
    const root = makeRoot();
    writeDeskScale(root, T0);
    writeJobs(root, [
      { key: 'c1', status: 'done', endedAt: T0 - 10 * ONE_MINUTE_MS },
      { key: 'c2', status: 'done', endedAt: T0 - 5 * ONE_MINUTE_MS },
    ]);
    await reconcileStageCeilings({ stateRoot: root, now: T0, ttlMin: 60, ghShareLeft: 0.8 });
    expect(ceilingOf(root, T0)).toBe(9);

    // 20 min later: only 2 finished checks in the new 20m window (no gain over baseline 2).
    const t20 = T0 + 20 * ONE_MINUTE_MS;
    writeDeskScale(root, t20);
    writeJobs(root, [
      { key: 'c3', status: 'done', endedAt: T0 + 10 * ONE_MINUTE_MS },
      { key: 'c4', status: 'done', endedAt: T0 + 15 * ONE_MINUTE_MS },
    ]);
    const actions = await reconcileStageCeilings({ stateRoot: root, now: t20, ttlMin: 60, ghShareLeft: 0.8 });
    expect(actions.some(a => a.includes('reverted 9→8'))).toBe(true);
    expect(ceilingOf(root, t20)).toBe(8);
  });

  test('does not raise a lane whose occupied slots end in timeouts', async () => {
    const root = makeRoot();
    writeDeskScale(root, T0);
    writeJobs(root, [
      { key: 't1', status: 'lost', endedAt: T0 - 5 * ONE_MINUTE_MS, why: 'past timeout 15m + grace' },
      { key: 't2', status: 'failed', endedAt: T0 - 2 * ONE_MINUTE_MS, why: 'remote-run-timeout' },
    ]);
    const actions = await reconcileStageCeilings({ stateRoot: root, now: T0, ttlMin: 60, ghShareLeft: 0.8 });
    expect(actions.some(a => a.includes('skipped (occupied slots ending in timeouts'))).toBe(true);
    expect(ceilingOf(root, T0)).toBe(8);
  });

  test('reverts immediately when timeout share rises, HQ load exceeds threshold, or GitHub budget falls below floor', async () => {
    for (const mode of ['timeout-share', 'hq-load', 'gh-budget'] as const) {
      const root = makeRoot();
      writeDeskScale(root, T0);
      writeJobs(root, [
        { key: 'c1', status: 'done', endedAt: T0 - 5 * ONE_MINUTE_MS },
        { key: 'c2', status: 'done', endedAt: T0 - 3 * ONE_MINUTE_MS },
      ]);
      writePulse(root, T0, 0.5);
      await reconcileStageCeilings({ stateRoot: root, now: T0, ttlMin: 60, ghShareLeft: 0.8 });
      expect(ceilingOf(root, T0)).toBe(9);

      const t5 = T0 + 5 * ONE_MINUTE_MS;
      writeDeskScale(root, t5);
      if (mode === 'timeout-share') {
        writeJobs(root, [{ key: 't1', status: 'lost', endedAt: t5 - ONE_MINUTE_MS, why: 'past timeout 15m + grace' }]);
      } else if (mode === 'hq-load') {
        writePulse(root, t5, 1.8);
      }
      const actions = await reconcileStageCeilings({
        stateRoot: root,
        now: t5,
        ttlMin: 60,
        ghShareLeft: mode === 'gh-budget' ? 0.01 : 0.8,
      });
      expect(actions.some(a => a.includes('reverted 9→8'))).toBe(true);
      expect(ceilingOf(root, t5)).toBe(8);
    }
  });

  test('runStageSlotsNode wires reconcileStageCeilings on live ticks', async () => {
    const root = makeRoot();
    const prevStateDir = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      writeDeskScale(root, T0);
      writeJobs(root, [
        { key: 'n1', status: 'done', endedAt: T0 - 5 * ONE_MINUTE_MS },
      ]);
      writePulse(root, T0, 0.5);
      const out = await runStageSlotsNode('live', { stateRoot: root, now: T0, runId: 'node-wire-test' });
      expect(out.outcome).toBe('ok');
      expect(Array.isArray(out.actions)).toBe(true);
      expect((out.actions as string[]).some(a => a.includes('ceiling-auto cheap-check: raised 8→9'))).toBe(true);
    } finally {
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevStateDir;
    }
  });
});
