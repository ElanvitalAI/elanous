import { bootPushBlocks, pulseProbeHosts, reachableForSweep, sanitizeHosts } from '../../../kit/resource-facts/route.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const facts = [
    { host: 'synthetic-worker', paid: false, paidApproved: false, health: 'unhealthy' as const, hq: false },
    { host: 'synthetic-vm', paid: true, paidApproved: true, health: 'healthy' as const, hq: false },
  ];
  const observed = {
    probe: pulseProbeHosts(facts), sanitize: sanitizeHosts(facts),
    sweep: reachableForSweep(facts.map(f => f.host), [{ host: facts[0].host, reachable: false }]),
    blocked: bootPushBlocks({ host: 'spot-synthetic', preemptible: true, bootPush: 'missing' }),
    permanent: bootPushBlocks({ host: facts[0].host, preemptible: false, bootPush: 'missing' }),
  };
  const expected = { probe: ['synthetic-worker', 'synthetic-vm'], sanitize: ['synthetic-worker', 'synthetic-vm'],
    sweep: { hosts: ['synthetic-vm'], skipped: ['synthetic-worker'] }, blocked: 'repository does not exist', permanent: null };
  ctx.recorder.event('sup:hot-file-split-route-bf6dcd', { observed, expected });
  return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'routing parity', diff: JSON.stringify(observed) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'HOT-FILE-SPLIT-ROUTE-BF6DCD', title: 'Split route responsibilities retain routing behavior', run },
];
