import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { readResBudget } from '../../../res-graphs/spend.js';
import { decideCapacity, parseCapacityPolicy, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { wakeSpotWorkers } from '../../../kit/gate-desk/spot-wake.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const now = new Date('2026-12-15T01:00:00Z');
const cap = parse(readFileSync(join(repo, 'graphs/loop-agents/gate-desk/agent.yaml'), 'utf8')).phase.knobs.scale_slots_max.ACCEL as number;
const budget = readResBudget()!;
const limit = budget.monthlyCapKrw / budget.usdKrw;
const graph = 'guardian-spot-workers';

export async function runDecisionStallProof(universeRoot: string, mutateWake = false): Promise<void> {
  async function scene(needSlots: number, spend = 0, quota = 100, trigger = false, heldDuringProbe = 0, readySpots = 0) {
    const root = mkdtempSync(join(universeRoot, 'spot-decision-'));
    const req: RequestRow = { v: 1, id: 'desk-1', type: 'request', kind: 'scale-up', at: '2026-12-15T00:59:00Z', by: 'GATE-DESK', why: 'queue', lane: 'pregate', slots: 3, ttlMin: 10, expiresAt: '2026-12-15T01:09:00Z', reason: { queued: 30, oldestAgeMin: 5, estMin: 3, targetMin: 10, running: 0, room: 0, needSlots } };
    const answer = decideCapacity({ rows: [req], nowMs: now.getTime(), planCapSlots: cap, policy: parseCapacityPolicy(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8')), candidates: [], leases: [], failures: [], spend: { estKrw: 0, capKrw: budget.monthlyCapKrw, usdKrw: budget.usdKrw } }, { requestLease: () => { throw Error('unexpected lease'); }, releaseLease: () => {}, card: () => 'unexpected' });
    const op: string[] = [];
    const rows = [req, ...answer.rows];
    let probed = false;
    const w = spotWorld(root, { now, monthSpendUsd: spend, monthlyKrw: budget.monthlyCapKrw * 2,
      firstTries: loadSpotPolicy().scaleUp.stepMax,
      quotaAvailable: () => {
        // A concurrent desk lease settles between the guard and the first reservation.
        if (!probed && heldDuringProbe) rows.push({ ...answer.room, id: 'concurrent-room', lanes: {
          pregate: [{ host: req.id, slots: heldDuringProbe, freeSlots: 0, leaseId: 'lease', grantedAt: now.toISOString(), expiresAt: null }],
        } });
        probed = true;
        return quota;
      },
      deskRows: () => rows, askOp: (_, detail) => op.push(detail) });
    try {
      if (readySpots > 0) {
        const fleetDir = join(w.root, 'spot-workers');
        mkdirSync(fleetDir, { recursive: true });
        const at = new Date(now.getTime() - 600_000).toISOString();
        const workers = Array.from({ length: readySpots }, (_, i) => ({
          host: `spot-seed-${i + 1}`, offerId: 'aws-spot-r8g-2xl-c', provider: 'aws', market: 'spot',
          region: 'ap-northeast-2', zone: 'ap-northeast-2a', type: 'r8g.2xlarge',
          instanceId: `i-seed-${i + 1}`, publicIp: null, tailnetIp: null, hourlyUsd: 0.2,
          state: 'ready', launchedAt: at, stateAt: at, readyAt: at,
        }));
        writeFileSync(join(fleetDir, 'fleet.json'), JSON.stringify({ workers, massHoldUntil: null }));
      }
      if (trigger) {
        const db = openTriggerRegistry(root);
        try {
          registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/guardian-spot-workers.yaml'), repo), { now, packageRoot: repo });
          const opts = { vars: { stateRoot: root, seatState: join(root, 'seat') }, scheduleAction: async () => {}, postCard: async () => 'sim' };
          await tickTriggers(db, { ...opts, now: () => new Date('2026-12-15T00:57:00Z'), runGraph: async (_, __, runId) => ({ status: 'done', runId }) });
          const wake = mutateWake ? null : wakeSpotWorkers(root, answer.responses, now);
          equal(wake?.window, now.toISOString(), 'refusal must wake trigger outside cron minute');
          equal(wakeSpotWorkers(root, answer.responses, now), null, 'wake deduplicated');
          const paths: string[][] = [];
          await tickTriggers(db, { ...opts, now: () => now, runGraph: async (decl, _, runId) => { equal(decl.graphId, graph); paths.push(await w.walk(graph)); return { status: 'done', runId }; } });
          deepStrictEqual(paths, [['facts', 'guard', 'launch', 'report', 'done', 'prepare', 'done']]);
          equal(w.calls.filter(x => x.startsWith('launch:')).length, 1);
          const launches = w.events().filter(e => e.kind === 'launch');
          equal(launches.length, 1);
          deepStrictEqual({ decidedBy: launches[0].decidedBy, requestIds: launches[0].requestIds, market: launches[0].market, instanceId: launches[0].instanceId }, { decidedBy: 'standing', requestIds: ['desk-1'], market: 'spot', instanceId: w.fleet().workers[0]?.instanceId });
          equal(w.fleet().workers[0]?.state, 'ready');
          w.tick(1); await w.walk(graph);
          equal(w.calls.filter(x => x.startsWith('launch:')).length, 1, 'no duplicate launch');
          deepStrictEqual(op, []);
        } finally { db.close(); }
      } else {
        if (needSlots === 0) equal(wakeSpotWorkers(root, answer.responses, now), null);
        const path = await w.walk(graph);
        const { demand, scaleUp } = w.deps().policy;
        const fits = Math.floor(cap / demand.slotsPerWorker) - readySpots;
        if (spend > limit || !fits) {
          deepStrictEqual(path, ['facts', 'guard', 'report', 'done']);
          equal(op.length, 1); match(op[0], !fits ? /scale_slots_max/ : /budget/);
          equal(w.calls.filter(x => x.startsWith('launch:')).length, 0);
        } else if (spend === limit - 1) {
          deepStrictEqual(path, ['facts', 'guard', 'launch', 'report', 'done']);
          equal(op.length, 1); match(op[0], /budget/);
          equal(w.calls.filter(x => x.startsWith('launch:')).length, 0);
        } else if (needSlots && quota) {
          deepStrictEqual(path.slice(0, 3), ['facts', 'guard', 'launch']);
          const launches = w.events().filter(e => e.kind === 'launch');
          equal(launches.length, Math.min(fits, scaleUp.stepMax, Math.ceil(needSlots / demand.slotsPerWorker)));
          for (const e of launches) deepStrictEqual([e.decidedBy, e.market, e.slots, e.held], ['standing', 'spot', needSlots, heldDuringProbe]);
          deepStrictEqual(op, []);
        } else {
          deepStrictEqual(path, needSlots === 0 ? ['facts', 'guard', 'report', 'done'] : ['facts', 'guard', 'launch', 'report', 'done']);
          equal(w.calls.filter(x => x.startsWith('launch:')).length, 0);
          equal(w.events().filter(e => e.kind === 'launch').length, 0); deepStrictEqual(op, []);
        }
      }
    } finally { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
  }
  await scene(3, 0, 100, true);
  await scene(26, 0, 100, false, cap - loadSpotPolicy().demand.slotsPerWorker); // #51471: held fixed slots do not consume spot ceiling
  await scene(26, 0, 100, false, 0, Math.floor(cap / loadSpotPolicy().demand.slotsPerWorker) - 1); // #428988: one spot worker still fits
  await scene(26, 0, 100, false, 0, Math.floor(cap / loadSpotPolicy().demand.slotsPerWorker)); // ceiling full: asks OP
  await scene(26);
  await scene(cap + 1);
  await scene(3, limit + 1); await scene(0); await scene(3, 0, 0); await scene(3, limit - 1); await scene(cap);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-SPOT-DECISION-STALL-PROOF',
  title: 'A desk refusal wakes the real trigger and launches only within standing spot guardrails',
  async run(ctx) { await runDecisionStallProof(ctx.universeRoot); return { ok: true }; },
}];
