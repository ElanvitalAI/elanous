// SIM-WORLD supervisors · GATE-POOL-ELASTIC (0.4.3 P0 · GUARDIAN):
// Proves synthetic pressure event -> local-first then cloud elastic scale-up within the monthly KRW
// budget cap -> hard block on cloud scale-up when cap is reached -> queue=0 scale-down returning
// all leases with durable scale-up and scale-down receipts.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyGatePoolElastic, loadGatePoolElasticPolicy, planGatePoolElastic, readGatePoolReceipts,
  type ElasticHostCandidate,
} from '../../../res-graphs/gate-pool-elastic.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneGatePoolElastic(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const dir = join(ctx.universeRoot, `gate-pool-elastic-s${seed}`);
  mkdirSync(dir, { recursive: true });
  const policy = loadGatePoolElasticPolicy();

  const candidates: ElasticHostCandidate[] = [
    { host: `lan-a-${seed}`, kind: 'lan', provider: 'local', cpu: 18, load1: 2 + (seed % 3), freeSlots: 6, ready: true, ratePerHourUsd: 0 },
    { host: `lan-b-${seed}`, kind: 'lan', provider: 'local', cpu: 16, load1: 3, freeSlots: 4, ready: true, ratePerHourUsd: 0 },
    { host: `cloud-aws-${seed}`, kind: 'cloud', provider: 'aws', cpu: 16, load1: 0, freeSlots: 8, ready: true, ratePerHourUsd: 1.14 },
    { host: `cloud-gcp-${seed}`, kind: 'cloud', provider: 'gcp', cpu: 16, load1: 0, freeSlots: 8, ready: true, ratePerHourUsd: 1.35 },
  ];

  // Step 1: High gate queue pressure (like 14:37 snapshot: queue=76, inflight=3) -> local first, then cloud.
  const up = applyGatePoolElastic({
    root: dir,
    policy,
    monthKey: '2026-12',
    baseSpentUsd: 200 + seed * 10,
    candidates,
    event: {
      at: '2026-12-01T06:00:00Z',
      queueLength: 76,
      waitMinutes: 22,
      inflight: 3,
      activeGateHosts: [`base-gate-${seed}`],
    },
  });
  const enrolled = up.receipt.actions.filter(a => a.kind === 'lease-and-enroll');
  if (up.receipt.decision !== 'scale-up' || !up.receipt.withinBudget) {
    return fail('scale-up-failed', `seed ${seed}: decision=${up.receipt.decision} withinBudget=${up.receipt.withinBudget}`);
  }
  const expectedOrder = [`lan-a-${seed}`, `lan-b-${seed}`, `cloud-aws-${seed}`, `cloud-gcp-${seed}`];
  if (JSON.stringify(enrolled.map(a => a.host)) !== JSON.stringify(expectedOrder)) {
    return fail('local-first-order-mismatch', `seed ${seed}: got=${JSON.stringify(enrolled.map(a => a.host))}`);
  }

  // Step 2: Queue drains to 0 past grace period -> cloud returned first, then local, pool restored.
  const down = applyGatePoolElastic({
    root: dir,
    policy,
    monthKey: '2026-12',
    candidates,
    event: {
      at: '2026-12-01T06:30:00Z',
      queueLength: 0,
      waitMinutes: 0,
      inflight: 0,
      activeGateHosts: up.state.pool,
      idleSince: '2026-12-01T06:15:00Z',
    },
  });
  if (down.receipt.decision !== 'scale-down' || down.state.activeLeases.length !== 0) {
    return fail('scale-down-failed', `seed ${seed}: decision=${down.receipt.decision} active=${down.state.activeLeases.length}`);
  }
  if (JSON.stringify(down.state.pool) !== JSON.stringify([`base-gate-${seed}`])) {
    return fail('pool-not-restored', `seed ${seed}: pool=${JSON.stringify(down.state.pool)}`);
  }

  // Step 3: Monthly budget cap check (near cap -> blocks cloud burst, keeps withinBudget === true).
  const capUsd = policy.monthlyBudget.capKrw / policy.monthlyBudget.krwPerUsd;
  const capped = planGatePoolElastic({
    policy,
    candidates: candidates.filter(c => c.kind === 'cloud'),
    activeLeases: [],
    budget: { monthKey: '2026-12', spentUsd: capUsd - 0.1 },
    event: {
      at: '2026-12-01T07:00:00Z',
      queueLength: 40,
      waitMinutes: 15,
      inflight: 1,
      activeGateHosts: [`base-gate-${seed}`],
    },
  });
  if (capped.decision !== 'budget-capped' || !capped.withinBudget || capped.actions.some(a => a.kind === 'lease-and-enroll')) {
    return fail('budget-cap-breached', `seed ${seed}: ${JSON.stringify(capped)}`);
  }

  const receipts = readGatePoolReceipts(dir);
  if (receipts.length !== 2) {
    return fail('receipt-count-mismatch', `seed ${seed}: expected 2 receipts, got ${receipts.length}`);
  }

  ctx.recorder.event('sup:gate-pool-elastic', {
    seed,
    scaledUpHosts: enrolled.map(a => a.host),
    scaledDownCount: down.receipt.actions.length,
    cappedDecision: capped.decision,
    monthlyCapUsd: capped.monthlyCapUsd,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'GATE-POOL-ELASTIC',
    title: 'GATE-POOL-ELASTIC: synthetic pressure scales local-first -> cloud within monthly KRW cap, then returns leases on queue=0',
    run: sceneGatePoolElastic,
  },
];
