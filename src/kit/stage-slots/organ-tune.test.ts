import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, type Job } from '../gate-desk/index.js';
import { deskRoot } from '../gate-desk/live.js';
import { setOpsValue } from '../ops-values/door.js';
import { resetOpsValuesMemo, resolveOpsValues } from '../ops-values/reader.js';
import { liveStageSlotsPolicy, stageSlotsPolicyPath } from './live.js';
import { runStageSlotsNode } from './node.js';
import { reconcileOrganValues } from './organ-tune.js';

const ONE_MINUTE_MS = 60_000;
const T0 = Date.parse('2026-12-24T04:00:00.000Z');
const dirs: string[] = [];

afterEach(() => {
  resetOpsValuesMemo();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'organ-tune-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'loop-agents', 'guardian'), { recursive: true });
  mkdirSync(deskRoot(dir), { recursive: true });
  return dir;
}

function writeDeskLanes(
  root: string,
  at: number,
  lanes: Array<{ lane: string; hostRoom: number; oldestAgeMin: number; queued?: number }>,
): void {
  writeFileSync(
    join(deskRoot(root), 'last-scale.json'),
    JSON.stringify({
      at: new Date(at).toISOString(),
      lanes: lanes.map(l => ({
        lane: l.lane,
        capBound: false,
        hostRoom: l.hostRoom,
        queued: l.queued ?? 10,
        oldestAgeMin: l.oldestAgeMin,
      })),
    }),
  );
}

function writePulse(root: string, at: number, ratio: number): void {
  writeFileSync(
    join(root, 'loop-agents', 'guardian', 'last-pulse.json'),
    JSON.stringify({
      at: new Date(at).toISOString(),
      hqLoad: { host: 'hq', at, ratio, anywhereProcesses: 0, workloads: [], healthySince: ratio <= 1 ? at : null, validUntil: at + 5 * ONE_MINUTE_MS, done: ratio <= 1 },
    }),
  );
}

function writeJobs(root: string, jobs: Array<{ key: string; kind: string; status: Job['status']; endedAt: number; why?: string }>): void {
  const store = fileDeskStore(deskRoot(root));
  mkdirSync(join(store.root, 'jobs'), { recursive: true });
  for (const j of jobs) {
    const iso = new Date(j.endedAt).toISOString();
    store.write({
      schema: 1,
      key: j.key,
      kind: j.kind,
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

const ceilingOf = (root: string, stage: 'cheap-check' | 'judge' | 'repair', now: number): number | undefined =>
  liveStageSlotsPolicy(stageSlotsPolicyPath(), { stateRoot: root, now }).stages[stage]?.ceiling;

describe('HANDS-OFF-VALUES-TUNE-THEMSELVES', () => {
  test('each organ raises its own number while wait falls and lowers it when load or failures rise', async () => {
    const root = makeRoot();
    // Initial observation at T0: cheap-check (GATE-DESK) wait=20m, judge (REVIEW-LOOP) wait=18m
    writePulse(root, T0, 0.4);
    writeDeskLanes(root, T0, [
      { lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 20 },
      { lane: 'judge', hostRoom: 4, oldestAgeMin: 18 },
    ]);
    await reconcileOrganValues({ stateRoot: root, now: T0, ttlMin: 60 });
    expect(ceilingOf(root, 'cheap-check', T0)).toBe(8);
    expect(ceilingOf(root, 'judge', T0)).toBe(8);

    // At T0 + 5m: wait falls (20->12, 18->10) -> GATE-DESK and REVIEW-LOOP each raise their own ceiling
    const t5 = T0 + 5 * ONE_MINUTE_MS;
    writePulse(root, t5, 0.4);
    writeDeskLanes(root, t5, [
      { lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 12 },
      { lane: 'judge', hostRoom: 4, oldestAgeMin: 10 },
    ]);
    const upActions = await reconcileOrganValues({ stateRoot: root, now: t5, ttlMin: 60 });
    expect(upActions.some(a => a.includes('GATE-DESK') && a.includes('cheap-check.ceiling: raised 8→9'))).toBe(true);
    expect(upActions.some(a => a.includes('REVIEW-LOOP') && a.includes('judge.ceiling: raised 8→9'))).toBe(true);
    expect(ceilingOf(root, 'cheap-check', t5)).toBe(9);
    expect(ceilingOf(root, 'judge', t5)).toBe(9);

    const rows = resolveOpsValues(root).rows;
    expect(rows.find(r => r.key === 'stage-slots.yaml#stages.cheap-check.ceiling')?.by).toBe('GATE-DESK');
    expect(rows.find(r => r.key === 'stage-slots.yaml#stages.judge.ceiling')?.by).toBe('REVIEW-LOOP');

    // Repeated call in same state does not double-raise
    const repeat = await reconcileOrganValues({ stateRoot: root, now: t5 + ONE_MINUTE_MS, ttlMin: 60 });
    expect(repeat).toEqual([]);
    expect(ceilingOf(root, 'cheap-check', t5 + ONE_MINUTE_MS)).toBe(9);

    // After eval window (20m), wait fell further and load/failures rose -> organs lower their own values
    const t30 = t5 + 25 * ONE_MINUTE_MS;
    writePulse(root, t30, 1.5); // HQ load > maxPerCpu (1.0)
    writeDeskLanes(root, t30, [
      { lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 8 },
      { lane: 'judge', hostRoom: 4, oldestAgeMin: 6 },
    ]);
    // First tick at t30 sees wait improved (12->8), so active entry expires or settles; next tick lowers on high load
    await reconcileOrganValues({ stateRoot: root, now: t30, ttlMin: 60 });
    // Now at t30, load is 1.5 (overloaded) -> rollback happened if active, and at t31 with load still 1.5 it lowers 8->7
    const t31 = t30 + ONE_MINUTE_MS;
    writePulse(root, t31, 1.5);
    writeDeskLanes(root, t31, [
      { lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 8 },
      { lane: 'judge', hostRoom: 4, oldestAgeMin: 6 },
    ]);
    const downActions = await reconcileOrganValues({ stateRoot: root, now: t31, ttlMin: 60 });
    expect(downActions.some(a => a.includes('GATE-DESK') && a.includes('lowered 8→7'))).toBe(true);
    expect(ceilingOf(root, 'cheap-check', t31)).toBe(7);
  });

  test('a change that did not help returns to the old value by itself', async () => {
    const root = makeRoot();
    writePulse(root, T0, 0.4);
    writeDeskLanes(root, T0, [{ lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 20 }]);
    writeJobs(root, [{ key: 'j1', kind: 'cheap-check', status: 'done', endedAt: T0 - 2 * ONE_MINUTE_MS }]);
    await reconcileOrganValues({ stateRoot: root, now: T0, ttlMin: 60, evalWindowMin: 20 });

    const t5 = T0 + 5 * ONE_MINUTE_MS;
    writePulse(root, t5, 0.4);
    writeDeskLanes(root, t5, [{ lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 15 }]);
    await reconcileOrganValues({ stateRoot: root, now: t5, ttlMin: 60, evalWindowMin: 20 });
    expect(ceilingOf(root, 'cheap-check', t5)).toBe(9);

    // 20m later: wait did NOT fall further (15 -> 16) and finished did NOT increase (0 <= 1) -> reverts 9 -> 8
    const t25 = t5 + 20 * ONE_MINUTE_MS;
    writePulse(root, t25, 0.4);
    writeDeskLanes(root, t25, [{ lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 16 }]);
    const actions = await reconcileOrganValues({ stateRoot: root, now: t25, ttlMin: 60, evalWindowMin: 20 });
    expect(actions.some(a => a.includes('GATE-DESK') && a.includes('reverted 9→8'))).toBe(true);
    expect(ceilingOf(root, 'cheap-check', t25)).toBe(8);
  });

  test('lowers value when failures rise and never treats unreadable telemetry as zero', async () => {
    const root = makeRoot();
    // Missing/unreadable telemetry does not crash or fabricate 0
    const emptyActions = await reconcileOrganValues({ stateRoot: root, now: T0 });
    expect(emptyActions).toEqual([]);

    // Rising failures lower RUN-DOCTOR's repair ceiling
    writePulse(root, T0, 0.4);
    writeDeskLanes(root, T0, [{ lane: 'repair', hostRoom: 4, oldestAgeMin: 10 }]);
    writeJobs(root, [
      { key: 'r1', kind: 'land-repair', status: 'failed', endedAt: T0 - 2 * ONE_MINUTE_MS, why: 'remote-run-timeout' },
      { key: 'r2', kind: 'land-repair', status: 'failed', endedAt: T0 - ONE_MINUTE_MS, why: 'remote-run-timeout' },
    ]);
    const actions = await reconcileOrganValues({ stateRoot: root, now: T0, ttlMin: 60 });
    expect(actions.some(a => a.includes('RUN-DOCTOR') && a.includes('repair.ceiling: lowered 8→7'))).toBe(true);
    expect(ceilingOf(root, 'repair', T0)).toBe(7);
  });

  test('no organ may change a money, secret, or permission value', async () => {
    const root = makeRoot();
    for (const organ of ['GATE-DESK', 'REVIEW-LOOP', 'RUN-DOCTOR', 'GUARDIAN', 'OP']) {
      const moneyRes = await setOpsValue(
        { key: 'vm-budget.yaml#monthly_cap_krw', value: 999, by: organ, why: 'auto tune' },
        { stateRoot: root, now: new Date(T0) },
      );
      expect(moneyRes.ok).toBe(false);
      expect(moneyRes.forbidden).toBe(true);

      const secretRes = await setOpsValue(
        { key: 'auth.yaml#api_token', value: 'hacked', by: organ, why: 'auto tune' },
        { stateRoot: root, now: new Date(T0) },
      );
      expect(secretRes.ok).toBe(false);
      expect(secretRes.forbidden).toBe(true);

      const permRes = await setOpsValue(
        { key: 'bus-v1-permissions.yaml#permissions.admin', value: 'all', by: organ, why: 'auto tune' },
        { stateRoot: root, now: new Date(T0) },
      );
      expect(permRes.ok).toBe(false);
      expect(permRes.forbidden).toBe(true);
    }
  });

  test('runStageSlotsNode wires reconcileOrganValues on live ticks', async () => {
    const root = makeRoot();
    writePulse(root, T0, 0.4);
    writeDeskLanes(root, T0, [{ lane: 'cheap-check', hostRoom: 6, oldestAgeMin: 20 }]);
    await runStageSlotsNode('live', { stateRoot: root, now: T0, runId: 'organ-wire-1' });

    const t5 = T0 + 5 * ONE_MINUTE_MS;
    writePulse(root, t5, 0.4);
    writeDeskLanes(root, t5, [{ lane: 'cheap-check', hostRoom: 6, oldestAgeMin: 12 }]);
    const out = await runStageSlotsNode('live', { stateRoot: root, now: t5, runId: 'organ-wire-2' });
    expect(out.outcome).toBe('ok');
    expect((out.actions as string[]).some(a => a.includes('organ-tune GATE-DESK') && a.includes('raised 8→9'))).toBe(true);
  });
});
