import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hostsFor, hqHosts } from '../../../kit/resource-facts/route.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-UNDECLARED-VM-GATE-HOST',
  title: 'Approved paid VM gate routing follows the HQ declaration',
  async run(ctx) {
    const host = { registryHealth: 'ready', roles: ['gate', 'test', 'hand'], paid: true, paidApproved: true } as const;
    const fixture = { hosts: { 'cloud-hq': host } } as const;
    const fixturePath = join(ctx.universeRoot, 'hq-gate-policy.json');
    writeFileSync(fixturePath, JSON.stringify(fixture));
    const policy = JSON.parse(readFileSync(fixturePath, 'utf8')) as typeof fixture;
    const probe = (name: string) => ({ host: name, reachable: true, load1: 1, ncpu: 4, diskFreeMb: 30_000 });
    const gates = (p: typeof policy, hqHost: string | null) => hostsFor('pregate', { facts: resolveFacts({ actors: [], policy: p, hqHost }), probe });
    const undeclared = resolveFacts({ actors: [], policy, hqHost: null });
    const declared = resolveFacts({ actors: [], policy, hqHost: 'cloud-hq' });
    const unapproved = resolveFacts({ actors: [], policy: { hosts: { 'cloud-hq': { ...policy.hosts['cloud-hq'], paidApproved: false } } }, hqHost: null });
    const observed = {
      undeclaredHq: hqHosts(undeclared), undeclaredGate: hostsFor('pregate', { facts: undeclared, probe }),
      declaredHq: hqHosts(declared), declaredGate: hostsFor('pregate', { facts: declared, probe }),
      unapprovedGate: hostsFor('pregate', { facts: unapproved, probe }),
    };
    ctx.recorder.event('hq-gate-routing', observed);
    const pair = { hosts: { 'cloud-hq': host, 'cloud-worker': host } };
    const cases: { part: string; event: () => unknown; expect: unknown }[] = [
      { part: 'C1.1 declared cloud-hq must be excluded', event: () => gates(pair, 'cloud-hq').includes('cloud-hq'), expect: false },
      { part: 'C1.1 declared cloud-worker must be excluded', event: () => gates(pair, 'cloud-worker').includes('cloud-worker'), expect: false },
      { part: 'E1.1 declared HQ must be excluded', event: () => gates(pair, 'cloud-hq').includes('cloud-hq'), expect: false },
      { part: 'E1.2 other approved VM must remain', event: () => gates(pair, 'cloud-hq').includes('cloud-worker'), expect: true },
      { part: 'U1.1 approved VM without HQ must remain', event: () => gates(policy, null), expect: ['cloud-hq'] },
      { part: 'existing undeclared HQ', event: () => observed.undeclaredHq, expect: [] },
      { part: 'existing undeclared gate', event: () => observed.undeclaredGate, expect: ['cloud-hq'] },
      { part: 'existing declared HQ', event: () => observed.declaredHq, expect: ['cloud-hq'] },
      { part: 'existing declared gate', event: () => observed.declaredGate, expect: [] },
      { part: 'existing unapproved gate', event: () => observed.unapprovedGate, expect: [] },
    ];
    const errors: string[] = [];
    for (const row of cases) {
      try {
        const actual = row.event();
        if (JSON.stringify(actual) !== JSON.stringify(row.expect)) errors.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(actual)}`);
      } catch (error) {
        errors.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed error ${String(error)}`);
      }
    }
    return errors.length ? simWorldFailure(errors.join('\u2028'), errors.join('\u2028')) : { ok: true };
  },
}];
