import type { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { sanitizeHosts } from '../../../kit/resource-facts/sweep-hosts.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FACTS-STALE-SKIPS-HOSTS-OFF-ON-PURPOSE-REST-C1',
  title: 'Standby hosts do not raise stale facts alerts',
  async run(ctx) {
    const host = (name: string): HostFact => ({ host: name, state: 'active', roles: [], hq: true,
      source: 'ledger', health: 'healthy', paid: false, paidApproved: false, priority: 1, ncpu: null, note: null,
      factsAt: '2026-12-20T01:30:00.000Z' });
    const hosts: HostFact[] = [
      { ...host('sim-hq-cloud-1'), registryHealth: 'standby' },
      { ...host('sim-hq-cloud-2'), registryHealth: 'standby', factsAt: undefined },
      host('sim-running'), { ...host('sim-windows'), tags: ['os:windows'], factsAt: undefined },
      { ...host('sim-fresh'), factsAt: '2026-12-20T02:00:00.000Z' },
    ];
    const rows: Record<string, unknown>[] = [], probes: string[] = [];
    const ssh = ((_cmd: string, args: string[]) => {
      probes.push(args[4]!);
      return { status: 0, stdout: Buffer.from('8\n1.2\n8388608\n104857600\n') };
    }) as unknown as typeof spawnSync;
    runHostAvailabilityPulse([], new Date('2026-12-20T02:00:00Z'), ctx.universeRoot, {
      hosts, probeDeps: { ssh, tailnetPresence: () => 'online' }, checkHq: () => null, poolSize: () => 5,
      publish: (kind, row) => { if (kind === 'facts-stale') rows.push(row); }, card: () => null,
    }, join(ctx.universeRoot, 'events.jsonl'));
    ctx.recorder.event('guardian.pulse', { rows, probes });
    if (!isDeepStrictEqual(rows, [
      { kind: 'facts-stale', host: 'sim-running', ageMin: 30, lastFactsAt: '2026-12-20T01:30:00.000Z' },
      { kind: 'facts-stale', host: 'sim-windows', ageMin: 'Infinity', lastFactsAt: null },
    ])) return simWorldFailure('Unexpected stale alerts: ' + JSON.stringify(rows));
    if (!isDeepStrictEqual(probes, ['sim-running', 'sim-windows'])) return simWorldFailure('Unexpected probes: ' + JSON.stringify(probes));
    if (!isDeepStrictEqual(sanitizeHosts(hosts), ['sim-running', 'sim-windows', 'sim-fresh']))
      return simWorldFailure('Standby sanitize exclusion regressed');
    return { ok: true };
  },
}];
