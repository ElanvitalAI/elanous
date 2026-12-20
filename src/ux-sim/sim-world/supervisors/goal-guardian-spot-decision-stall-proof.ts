import { deepStrictEqual, equal, match, ok } from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decideCapacity, parseCapacityPolicy, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { wakeSpotWorkers } from '../../../kit/gate-desk/spot-wake.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const now = new Date('2026-12-15T01:00:00Z');
const graph = 'guardian-spot-workers';

export async function runDecisionStallProof(universeRoot: string, mutateWake = false): Promise<void> {
  async function scene(needSlots: number, spend = 0, quota = 100, trigger = false) {
    const root = mkdtempSync(join(universeRoot, 'spot-decision-'));
    const req: RequestRow = { v: 1, id: 'desk-1', type: 'request', kind: 'scale-up', at: '2026-12-15T00:59:00Z', by: 'GATE-DESK', why: 'queue', lane: 'test-run', slots: 3, ttlMin: 10, expiresAt: '2026-12-15T01:09:00Z', reason: { queued: 30, oldestAgeMin: 5, estMin: 3, targetMin: 10, running: 0, room: 0, needSlots } };
    const answer = decideCapacity({ rows: [req], nowMs: now.getTime(), planCapSlots: 27, policy: parseCapacityPolicy(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8')), candidates: [], leases: [], failures: [], spend: { estKrw: 0, capKrw: 4200000, usdKrw: 1400 } }, { requestLease: () => { throw Error('unexpected lease'); }, releaseLease: () => {}, card: () => 'unexpected' });
    const op: string[] = [];
    const w = spotWorld(root, { now, monthSpendUsd: spend, monthlyKrw: 5600000, quotaAvailable: () => quota, deskRows: () => [req, ...answer.rows], askOp: (_, detail) => op.push(detail) });
    try {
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
          deepStrictEqual(paths, [['facts', 'guard', 'launch', 'join', 'onboard', 'report', 'done']]);
          equal(w.calls.filter(x => x.startsWith('launch:')).length, 1);
          const launches = w.events().filter(e => e.kind === 'launch');
          equal(launches.length, 1);
          deepStrictEqual({ decidedBy: launches[0].decidedBy, requestIds: launches[0].requestIds, market: launches[0].market, instanceId: launches[0].instanceId }, { decidedBy: 'standing', requestIds: ['desk-1'], market: 'spot', instanceId: 'i-spot-aws-sim-1' });
          equal(w.fleet().workers[0]?.state, 'ready');
          w.tick(1); await w.walk(graph);
          equal(w.calls.filter(x => x.startsWith('launch:')).length, 1, 'no duplicate launch');
          deepStrictEqual(op, []);
        } finally { db.close(); }
      } else {
        if (needSlots === 0) equal(wakeSpotWorkers(root, answer.responses, now), null);
        const path = await w.walk(graph);
        if (needSlots === 28 || spend === 3100) {
          deepStrictEqual(path, ['facts', 'guard', 'report', 'done']);
          equal(op.length, 1); match(op[0], needSlots === 28 ? /scale_slots_max/ : /budget/);
          deepStrictEqual(w.calls, []);
        } else if (spend === 2999) {
          deepStrictEqual(path, ['facts', 'guard', 'launch', 'report', 'done']);
          equal(op.length, 1); match(op[0], /budget/);
          equal(w.calls.filter(x => x.startsWith('launch:')).length, 0);
        } else if (needSlots === 27) {
          deepStrictEqual(path.slice(0, 3), ['facts', 'guard', 'launch']);
          const n = w.calls.filter(x => x.startsWith('launch:')).length;
          ok(n > 0 && n <= Math.min(9, w.deps().policy.scaleUp.stepMax)); deepStrictEqual(op, []);
        } else {
          deepStrictEqual(path, needSlots === 0 ? ['facts', 'guard', 'report', 'done'] : ['facts', 'guard', 'launch', 'report', 'done']);
          equal(w.calls.filter(x => x.startsWith('launch:')).length, 0);
          equal(w.events().filter(e => e.kind === 'launch').length, 0); deepStrictEqual(op, []);
        }
      }
    } finally { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
  }
  await scene(3, 0, 100, true);
  await scene(28); await scene(3, 3100); await scene(0); await scene(3, 0, 0); await scene(3, 2999); await scene(27);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-SPOT-DECISION-STALL-PROOF',
  title: 'A desk refusal wakes the real trigger and launches only within standing spot guardrails',
  async run(ctx) { await runDecisionStallProof(ctx.universeRoot); return { ok: true }; },
}];
