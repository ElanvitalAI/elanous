// LEDGER-CAP-OPENS-THE-LANE: drive the live lane reader from an isolated world ledger.
import { join } from 'node:path';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { liveLaneHosts } from '../../../kit/stage-slots/live.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-CAP-OPENS-THE-LANE',
  title: 'Ledger eligibility opens the lane',
  async run(ctx) {
    const env = { RESOURCE_FACTS_LEDGER: join(ctx.universeRoot, 'lane-world.jsonl'), RESOURCE_FACTS_POLICY: join(ctx.universeRoot, 'absent-policy'), ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    resetResourceFactsCache();
    try {
      const at = new Date().toISOString();
      recordWorldEvents([['opened', 1], ['closed', 0], ['other-purpose', 1]].map(([host, value]) => ({
        event: 'world-actor' as const, at, by: 'loop:guardian', actor: {
          id: `host:${host}`, kind: 'host' as const, host: String(host), mode: 'owner' as const, registered: true, owner: 'RES',
          meta: { roles: [], preemptible: false, health: 'healthy', registryHealth: 'ready', factsAt: at, ncpu: 8,
            readiness: { at, verdict: 'ready', passed: ['base', 'pty_spawn', 'gate_mirror'], failed: [] },
            capacity: { [host === 'other-purpose' ? 'eligible.test-run' : 'eligible.cheap-check']: value, memGb: 64 } },
        },
      })), env.RESOURCE_FACTS_LEDGER);
      const facts = resourceFacts({ fresh: true });
      const lane = liveLaneHosts('cheap-check');
      const checks = {
        noRoles: ['opened', 'closed', 'other-purpose'].every(host => facts.hosts.find(f => f.host === host)?.roles.length === 0),
        opened: lane.some(h => h.host === 'opened' && h.ok),
        closed: !lane.some(h => h.host === 'closed'),
        otherPurpose: !lane.some(h => h.host === 'other-purpose'),
      };
      ctx.recorder.event('lane-ledger-checks', { checks, lane });
      if (!Object.values(checks).every(Boolean)) return simWorldFailure('ledger lane membership mismatch', JSON.stringify(checks));
      return { ok: true };
    } finally {
      for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      resetResourceFactsCache();
    }
  },
}];
