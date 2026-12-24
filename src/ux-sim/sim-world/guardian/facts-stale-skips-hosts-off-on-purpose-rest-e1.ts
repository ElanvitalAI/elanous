import type { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FACTS-STALE-SKIPS-HOSTS-OFF-ON-PURPOSE-REST-E1',
  title: 'Standby hosts do not trigger stale facts repair',
  async run(ctx) {
    const base: HostFact = { host: 'sim-on', hq: false, state: 'active', roles: [], source: 'ledger', health: 'healthy', paid: false, paidApproved: false, priority: 1, ncpu: null, note: null, factsAt: '2026-12-20T01:00:00.000Z', registryHealth: 'ready' };
    const asked: string[] = [];
    const stale: Record<string, unknown>[] = [];
    const ssh = ((_cmd: string, args: string[]) => {
      asked.push(args[4]!);
      return { status: 0, stdout: Buffer.from('8\n1.2\n8388608\n104857600\n') };
    }) as unknown as typeof spawnSync;
    const written = runHostAvailabilityPulse([], new Date('2026-12-20T02:00:00Z'), ctx.universeRoot, {
      hosts: [base, { ...base, host: 'sim-off', registryHealth: 'standby', tags: ['os:windows'] }],
      probeDeps: { ssh, tailnetPresence: () => 'online' }, checkHq: () => null, poolSize: () => 0,
      publish: (kind, row) => { if (kind === 'facts-stale') stale.push(row); }, card: () => 1,
    }, join(ctx.universeRoot, 'events.jsonl'));
    ctx.recorder.event('guardian.facts', { stale, asked, written });
    if (!isDeepStrictEqual({ stale, asked, written }, {
      stale: [{ kind: 'facts-stale', host: 'sim-on', ageMin: 60, lastFactsAt: '2026-12-20T01:00:00.000Z' }],
      asked: ['sim-on'], written: 1,
    })) return simWorldFailure('Expected only the active host to be flagged and probed, got ' + JSON.stringify({ stale, asked, written }));
    return { ok: true };
  },
}];
