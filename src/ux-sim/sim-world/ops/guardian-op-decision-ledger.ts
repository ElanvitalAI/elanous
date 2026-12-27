import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, runGuardian, type GuardianView } from '../../../guardian-agent/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { PAID_VM_CARD_FALLBACK, SINCE_KEY } from '../../../kit/paid-vm-card-gate/index.js';
import { decideCapacity, parseCapacityPolicy, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { readResBudget } from '../../../res-graphs/spend.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { replayPaidVmDemand } from '../supervisors/guardian-paid-vm-ask-repeat.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const graph = 'guardian-spot-workers';
const now = new Date('2026-12-15T01:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-OP-DECISION-LEDGER',
  title: 'Guardian applies an authorized capacity decision',
  async run(ctx) {
    const root = ctx.universeRoot;
    const ledger = new DecisionLedger({ stateDir: root, now: () => now, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const record = ledger.recordSeatDecision({ seat: 'OP', title: 'paid_vm_standing', delegation: 'local overload and ready work',
      decidedAt: '2026-12-14T14:00:00Z', refs: ['mail:#387627', 'mail:#387634', 'mail:#387744'],
      decision: JSON.stringify({ decision: 'no', prefer: 'spot', until: '2026-12-20T00:00:00Z' }) });
    const request: RequestRow = { v: 1, id: 'desk-1', type: 'request', kind: 'scale-up', at: '2026-12-15T00:59:00Z', by: 'GATE-DESK', why: 'queue', lane: 'test-run', slots: 3, ttlMin: 10, expiresAt: '2026-12-15T01:09:00Z', reason: { queued: 600, oldestAgeMin: 5, estMin: 3, targetMin: 10, running: 0, room: 0, needSlots: 3 } };
    const budget = readResBudget()!;
    const answer = decideCapacity({ rows: [request], nowMs: now.getTime(), planCapSlots: 100, policy: parseCapacityPolicy(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8')), candidates: [], leases: [], failures: [], spend: { estKrw: 0, capKrw: budget.monthlyCapKrw, usdKrw: budget.usdKrw } }, { requestLease: () => { throw Error('unexpected lease'); }, releaseLease: () => {}, card: () => 'unexpected' });
    const op: string[] = [];
    const spot = spotWorld(root, { now, deskRows: () => [request, ...answer.rows], askOp: (_, detail) => op.push(detail) });
    const db = openTriggerRegistry(root);
    try {
      registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/guardian-spot-workers.yaml'), repo), { now, packageRoot: repo });
      await tickTriggers(db, { now: () => new Date('2026-12-15T00:57:00Z'), vars: { stateRoot: root, seatState: join(root, 'seat') }, scheduleAction: async () => {}, postCard: async () => 'sim', runGraph: async (_, __, runId) => ({ status: 'done', runId }) });
      const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      memory.setLevel('live', GUARDIAN_SUPERVISOR, 'scene fixture', now);
      const state = memory.readState(); state.sent[SINCE_KEY] = new Date(now.getTime() - 35 * 60_000).toISOString(); memory.writeState(state);
      const view: GuardianView = { now, ready: { total: 600, p0: 0 }, probes: [{ host: 'local-a', reachable: true, load1: 30, ncpu: 8 }], procs: new Map(), registry: new Map(), paidVmGate: PAID_VM_CARD_FALLBACK, hands: [{ seat: 'hand-a', host: 'local-a', state: 'working', idleMs: 0 }] };
      const deps = { memory, kill: () => { throw Error('unexpected kill'); }, writeRoute: () => {}, audit: () => {}, post: (key: string, to: string, _body: string, kind: string) => { if (to === 'OP' && kind === 'request') op.push(key); return 1; } };
      const report = runGuardian(view, deps, new Set(['scale']));
      runGuardian(view, deps, new Set(['scale']));
      await tickTriggers(db, { now: () => now, vars: { stateRoot: root, seatState: join(root, 'seat') }, scheduleAction: async () => {}, postCard: async () => 'sim', runGraph: async (decl, _, runId) => { if (decl.graphId !== graph) throw Error(decl.graphId); await spot.walk(graph); return { status: 'done', runId }; } });
      const launches = spot.calls.filter(call => call.startsWith('launch:')).length;
      const receipts = spot.events().filter(event => event.kind === 'launch' && event.market === 'spot').length;
      const edgeNow = new Date('2026-12-14T02:30:00Z');
      const unsigned = replayPaidVmDemand(join(root, 'unsigned'), edgeNow, 'unsigned');
      const expired = replayPaidVmDemand(join(root, 'expired'), edgeNow, 'expired');
      const onDemand = replayPaidVmDemand(join(root, 'on-demand'), edgeNow, 'on-demand');
      const revoked = replayPaidVmDemand(join(root, 'revoked'), edgeNow, 'revoked');
      const budgetMessages: string[] = [];
      const budgetSpot = spotWorld(join(root, 'over-budget'), { now, monthSpendUsd: 2_000_000, deskRows: () => [request, ...answer.rows], askOp: key => { budgetMessages.push(key); } });
      let budgetLaunches: number;
      let budgetEvents: unknown[];
      try {
        await budgetSpot.walk(graph);
        budgetLaunches = budgetSpot.calls.filter(call => call.startsWith('launch:')).length;
        budgetEvents = budgetSpot.events().filter(event => event.kind === 'guard' || event.kind === 'guard-deny' || event.kind === 'budget-card');
      } finally { budgetSpot.restoreEnv(); }
      ctx.recorder.event('over-budget-trace', { budgetEvents });
      const actual = { maxRatio: report.kpi.maxRatio, overloaded: report.kpi.overloaded, op: op.length, launches, receipts, refs: record.refs?.length, date: record.decidedAt, unsignedMail: unsigned.firstMail, expiredMail: expired.firstMail, onDemandMail: onDemand.firstMail, revokedMail: revoked.firstMail, budgetMessages, budgetLaunches };
      const expected = { maxRatio: 3.75, overloaded: ['local-a'], op: 0, launches: 1, receipts: 1, refs: 3, date: '2026-12-14T14:00:00.000Z', unsignedMail: 1, expiredMail: 1, onDemandMail: 1, revokedMail: 1, budgetMessages: ['guardian-spot-budget-2026-12-15'], budgetLaunches: 0 };
      // A standing decision cannot suppress OP when the spot trigger is unavailable.
      // Exercise the real guardian entry with its own ledger and no registered trigger.
      const unavailableRoot = join(root, 'trigger-unavailable');
      const unavailableLedger = new DecisionLedger({ stateDir: unavailableRoot, now: () => now, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
      unavailableLedger.recordSeatDecision({ seat: 'OP', title: 'paid_vm_standing', delegation: 'local overload and ready work',
        decidedAt: '2026-12-14T14:00:00Z', refs: ['mail:#387627'],
        decision: JSON.stringify({ decision: 'no', prefer: 'spot', until: '2026-12-20T00:00:00Z' }) });
      const unavailableMemory = fileMemory(unavailableRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      unavailableMemory.setLevel('live', GUARDIAN_SUPERVISOR, 'scene fixture', now);
      const unavailableState = unavailableMemory.readState();
      unavailableState.sent[SINCE_KEY] = new Date(now.getTime() - 35 * 60_000).toISOString();
      unavailableMemory.writeState(unavailableState);
      const unavailableMail: string[] = [];
      runGuardian(view, { memory: unavailableMemory, kill: () => { throw Error('unexpected kill'); }, writeRoute: () => {}, audit: () => {},
        post: (key, to, _body, kind) => { if (to === 'OP' && kind === 'request') unavailableMail.push(key); return 1; } }, new Set(['scale']));
      ctx.recorder.event('guardian-spot-unavailable', { opRequests: unavailableMail.length });
      if (unavailableMail.length !== 1) return { ok: false, diff: `expected 1 OP request when spot trigger unavailable; observed ${unavailableMail.length}` };
      ctx.recorder.event('guardian-decision-execution', { actual });
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify({ actual, expected }) };
    } finally { db.close(); spot.restoreEnv(); }
  },
}];
