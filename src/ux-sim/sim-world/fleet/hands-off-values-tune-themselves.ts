// HANDS-OFF-VALUES-TUNE-THEMSELVES — Each organ raises its own number while the wait falls and lowers it when load or failures rise
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore, type Job } from '../../../kit/gate-desk/index.js';
import { deskRoot } from '../../../kit/gate-desk/live.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resetOpsValuesMemo, resolveOpsValues } from '../../../kit/ops-values/reader.js';
import { liveStageSlotsPolicy, stageSlotsPolicyPath } from '../../../kit/stage-slots/live.js';
import { runStageSlotsNode } from '../../../kit/stage-slots/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ONE_MINUTE_MS = 60_000;
const T0 = Date.parse('2026-12-24T04:00:00.000Z');

function writeDeskLanes(
  root: string,
  at: number,
  lanes: Array<{ lane: string; hostRoom: number; oldestAgeMin: number }>,
): void {
  mkdirSync(deskRoot(root), { recursive: true });
  writeFileSync(
    join(deskRoot(root), 'last-scale.json'),
    JSON.stringify({
      at: new Date(at).toISOString(),
      lanes: lanes.map(l => ({
        lane: l.lane,
        capBound: false,
        hostRoom: l.hostRoom,
        queued: 10,
        oldestAgeMin: l.oldestAgeMin,
      })),
    }),
  );
}

function writePulse(root: string, at: number, ratio: number): void {
  mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HANDS-OFF-VALUES-TUNE-THEMSELVES',
    title: 'Each organ raises its own number while the wait falls and lowers it when load or failures rise',
    async run(ctx) {
      resetOpsValuesMemo();
      const root = ctx.universeRoot;
      try {
        // Baseline observation at T0
        writePulse(root, T0, 0.4);
        writeDeskLanes(root, T0, [
          { lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 20 },
          { lane: 'judge', hostRoom: 4, oldestAgeMin: 18 },
        ]);
        await runStageSlotsNode('live', { stateRoot: root, now: T0, runId: 'sim-t0' });
        const p0 = liveStageSlotsPolicy(stageSlotsPolicyPath(), { stateRoot: root, now: T0 });
        assert.equal(p0.stages['cheap-check']?.ceiling, 8);
        assert.equal(p0.stages['judge']?.ceiling, 8);

        // C1 (raise while wait falls): each organ raises its own ceiling
        const t5 = T0 + 5 * ONE_MINUTE_MS;
        writePulse(root, t5, 0.4);
        writeDeskLanes(root, t5, [
          { lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 12 },
          { lane: 'judge', hostRoom: 4, oldestAgeMin: 10 },
        ]);
        const upTick = await runStageSlotsNode('live', { stateRoot: root, now: t5, runId: 'sim-t5' });
        assert.equal(upTick.outcome, 'ok');
        const pUp = liveStageSlotsPolicy(stageSlotsPolicyPath(), { stateRoot: root, now: t5 });
        assert.equal(pUp.stages['cheap-check']?.ceiling, 9);
        assert.equal(pUp.stages['judge']?.ceiling, 9);
        const rowsUp = resolveOpsValues(root).rows;
        assert.equal(rowsUp.find(r => r.key === 'stage-slots.yaml#stages.cheap-check.ceiling')?.by, 'GATE-DESK');
        assert.equal(rowsUp.find(r => r.key === 'stage-slots.yaml#stages.judge.ceiling')?.by, 'REVIEW-LOOP');
        ctx.recorder.event('organ.raised', { cheapCheck: 9, judge: 9 });

        // C2 (rollback when change did not help): initial 8 -> raised 9 -> wait rises (12 -> 14, 10 -> 12) and no new completions -> restores 8
        const t25 = t5 + 20 * ONE_MINUTE_MS;
        writePulse(root, t25, 0.4);
        writeDeskLanes(root, t25, [
          { lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 14 },
          { lane: 'judge', hostRoom: 4, oldestAgeMin: 12 },
        ]);
        await runStageSlotsNode('live', { stateRoot: root, now: t25, runId: 'sim-t25' });
        const pReverted = liveStageSlotsPolicy(stageSlotsPolicyPath(), { stateRoot: root, now: t25 });
        assert.equal(pReverted.stages['cheap-check']?.ceiling, p0.stages['cheap-check']?.ceiling);
        assert.equal(pReverted.stages['judge']?.ceiling, p0.stages['judge']?.ceiling);
        ctx.recorder.event('organ.reverted', { cheapCheck: 8, judge: 8 });

        // C1 (lower when load alone rises): HQ load rises with zero failures -> both organs lower their own ceilings
        const t30 = t25 + 5 * ONE_MINUTE_MS;
        writePulse(root, t30, 1.6);
        writeDeskLanes(root, t30, [
          { lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 14 },
          { lane: 'judge', hostRoom: 4, oldestAgeMin: 12 },
        ]);
        const loadDownTick = await runStageSlotsNode('live', { stateRoot: root, now: t30, runId: 'sim-t30' });
        assert.equal(loadDownTick.outcome, 'ok');
        const pLoadDown = liveStageSlotsPolicy(stageSlotsPolicyPath(), { stateRoot: root, now: t30 });
        assert.equal(pLoadDown.stages['cheap-check']?.ceiling, 7);
        assert.equal(pLoadDown.stages['judge']?.ceiling, 7);
        const rowsLoadDown = resolveOpsValues(root).rows;
        assert.equal(rowsLoadDown.find(r => r.key === 'stage-slots.yaml#stages.cheap-check.ceiling')?.by, 'GATE-DESK');
        assert.equal(rowsLoadDown.find(r => r.key === 'stage-slots.yaml#stages.judge.ceiling')?.by, 'REVIEW-LOOP');
        ctx.recorder.event('organ.lowered.load', { cheapCheck: 7, judge: 7 });

        // C1 (lower when failures alone rise): after t30 override expires, load is normal (0.4) and failures rise -> both organs lower their own ceilings
        const t90 = t30 + 60 * ONE_MINUTE_MS;
        writePulse(root, t90, 0.4);
        writeDeskLanes(root, t90, [
          { lane: 'cheap-check', hostRoom: 8, oldestAgeMin: 14 },
          { lane: 'judge', hostRoom: 4, oldestAgeMin: 12 },
        ]);
        writeJobs(root, [
          { key: 'cc-f1', kind: 'cheap-check', status: 'failed', endedAt: t90 - ONE_MINUTE_MS, why: 'remote-run-timeout' },
          { key: 'jg-f1', kind: 'judge-evidence', status: 'failed', endedAt: t90 - ONE_MINUTE_MS, why: 'remote-run-timeout' },
        ]);
        const failDownTick = await runStageSlotsNode('live', { stateRoot: root, now: t90, runId: 'sim-t90' });
        assert.equal(failDownTick.outcome, 'ok');
        const pFailDown = liveStageSlotsPolicy(stageSlotsPolicyPath(), { stateRoot: root, now: t90 });
        assert.equal(pFailDown.stages['cheap-check']?.ceiling, 7);
        assert.equal(pFailDown.stages['judge']?.ceiling, 7);
        assert.equal(pUp.stages['cheap-check']?.ceiling, 9);
        assert.equal(pUp.stages['judge']?.ceiling, 9);
        assert.equal(pLoadDown.stages['cheap-check']?.ceiling, 7);
        assert.equal(pLoadDown.stages['judge']?.ceiling, 7);
        const rowsFailDown = resolveOpsValues(root).rows;
        const crossOrgan = await setOpsValue({ key: 'stage-slots.yaml#stages.judge.ceiling', value: 10, by: 'GATE-DESK', why: 'sim' }, { stateRoot: root, now: new Date(t90) });
        assert.equal(rowsFailDown.find(r => r.key === 'stage-slots.yaml#stages.cheap-check.ceiling')?.by, 'GATE-DESK');
        assert.equal(rowsFailDown.find(r => r.key === 'stage-slots.yaml#stages.judge.ceiling')?.by, 'REVIEW-LOOP');
        assert.equal(crossOrgan.ok, false);
        ctx.recorder.event('organ.lowered.failures', { cheapCheck: 7, judge: 7 });

        // E1 (no organ changes a money, secret, or permission value — every organ refused every protected key, and values stay unchanged)
        const protectedAttempts: Array<{ key: string; value: string | number }> = [
          { key: 'vm-budget.yaml#monthly_cap_krw', value: 500 },
          { key: 'auth.yaml#api_token', value: 'x' },
          { key: 'bus-v1-permissions.yaml#permissions.admin', value: 'all' },
        ];
        const protectedBefore = resolveOpsValues(root).rows.filter(r => protectedAttempts.some(p => p.key === r.key));
        for (const organ of ['GATE-DESK', 'REVIEW-LOOP', 'RUN-DOCTOR', 'RELEASE-ROCKET', 'GUARDIAN', 'OP']) {
          for (const target of protectedAttempts) {
            const out = await setOpsValue({ key: target.key, value: target.value, by: organ, why: 'sim' }, { stateRoot: root, now: new Date(t90) });
            assert.equal(out.ok, false);
            assert.equal(out.forbidden, true);
          }
        }
        const protectedAfter = resolveOpsValues(root).rows.filter(r => protectedAttempts.some(p => p.key === r.key));
        assert.deepEqual(protectedAfter, protectedBefore);
        ctx.recorder.event('organ.protected_refused', { money: true, secret: true, permission: true });

        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error), 'organ-tune-check-failed');
      } finally {
        resetOpsValuesMemo();
      }
    },
  },
];
