import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { decideCapacity, parseCapacityPolicy, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { readResBudget } from '../../../res-graphs/spend.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const now = new Date('2026-12-15T01:00:00Z');
const fail = (reason: string, value: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(value) });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const cap = parse(readFileSync(join(repo, 'graphs/loop-agents/gate-desk/agent.yaml'), 'utf8')).phase.knobs.scale_slots_max.ACCEL as number;
  const budget = readResBudget()!;
  const req: RequestRow = { v: 1, id: 'desk-1', type: 'request', kind: 'scale-up', at: '2026-12-15T00:59:00Z', by: 'GATE-DESK', why: 'queue', lane: 'test-run', slots: 3, ttlMin: 10, expiresAt: '2026-12-15T01:09:00Z', reason: { queued: 30, oldestAgeMin: 5, estMin: 3, targetMin: 10, running: 0, room: 0, needSlots: cap } };
  const answer = decideCapacity({ rows: [req], nowMs: now.getTime(), planCapSlots: cap, policy: parseCapacityPolicy(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8')), candidates: [], leases: [], failures: [], spend: { estKrw: 0, capKrw: budget.monthlyCapKrw, usdKrw: budget.usdKrw } }, { requestLease: () => { throw Error('unexpected lease'); }, releaseLease: () => {}, card: () => 'unexpected' });
  const op: string[] = [];
  const w = spotWorld(ctx.universeRoot, { now, monthSpendUsd: 0, monthlyKrw: budget.monthlyCapKrw * 2, quotaAvailable: () => 100, deskRows: () => [req, ...answer.rows], askOp: (_, detail) => op.push(detail) });
  try {
    const per = w.deps().policy.demand.slotsPerWorker;
    const offer = w.deps().policy.offers.find(o => o.provider === 'aws')!;
    const at = '2026-12-15T00:50:00Z';
    const dir = join(w.deps().root, 'spot-workers');
    mkdirSync(dir, { recursive: true });
    const workers = Array.from({ length: Math.ceil(cap / per) }, (_, i) => ({ host: `sim-fixed-${i}`, provider: 'aws', offerId: offer.id, zone: `${offer.zone}-${i}`, type: offer.type, hourlyUsd: 0.2, market: 'on-demand', fixed: true, state: 'ready', stateAt: at, launchedAt: at, instanceId: `i-fixed-${i}` }));
    writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ workers }));
    const path = await w.walk('guardian-spot-workers');
    const events = w.events();
    if (events.some(e => e.kind === 'standing-deny')) return fail('fixed-servers-counted-against-spot-ceiling', events);
    if (!events.some(e => e.kind === 'launch' && e.decidedBy === 'standing' && e.market === 'spot')) return fail('standing-spot-not-launched', { path, events });
    if (op.length) return fail('unexpected-escalation', op);
    const launched = w.calls.filter(x => x.startsWith('launch:')).length;
    if (launched < 1 || launched > Math.min(Math.floor(cap / per), w.deps().policy.scaleUp.stepMax)) return fail('ceiling-or-step-exceeded', { cap, per, launched });
    ctx.recorder.event('spot-ceiling-counts-spots', { cap, per, launched });
    return { ok: true };
  } finally { w.restoreEnv(); }
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'SPOT-CEILING-COUNTS-SPOTS', title: 'Fixed servers do not consume the spot ceiling of a desk ask', run }];
