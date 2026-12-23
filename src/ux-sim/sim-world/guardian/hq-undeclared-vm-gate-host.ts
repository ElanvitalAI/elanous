import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hostsFor, hqHosts } from '../../../kit/resource-facts/route.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-UNDECLARED-VM-GATE-HOST',
  title: 'Approved paid VM gate routing follows the HQ declaration',
  async run(ctx) {
    const fixture = { hosts: { 'cloud-hq': { registryHealth: 'ready', roles: ['gate', 'test', 'hand'], paid: true, paidApproved: true } } } as const;
    const fixturePath = join(ctx.universeRoot, 'hq-gate-policy.json');
    writeFileSync(fixturePath, JSON.stringify(fixture));
    const policy = JSON.parse(readFileSync(fixturePath, 'utf8')) as typeof fixture;
    const probe = (host: string) => ({ host, reachable: true, load1: 1, ncpu: 4, diskFreeMb: 30_000 });
    const undeclared = resolveFacts({ actors: [], policy, hqHost: null });
    const declared = resolveFacts({ actors: [], policy, hqHost: 'cloud-hq' });
    const unapproved = resolveFacts({ actors: [], policy: { hosts: { 'cloud-hq': { ...policy.hosts['cloud-hq'], paidApproved: false } } }, hqHost: null });
    const observed = {
      undeclaredHq: hqHosts(undeclared), undeclaredGate: hostsFor('pregate', { facts: undeclared, probe }),
      declaredHq: hqHosts(declared), declaredGate: hostsFor('pregate', { facts: declared, probe }),
      unapprovedGate: hostsFor('pregate', { facts: unapproved, probe }),
    };
    ctx.recorder.event('hq-gate-routing', observed);
    const errors: string[] = [];
    if (JSON.stringify(observed.undeclaredHq) !== '[]') errors.push('undeclared HQ must be empty');
    if (JSON.stringify(observed.undeclaredGate) !== '["cloud-hq"]') errors.push('approved VM must be a gate host');
    if (JSON.stringify(observed.declaredHq) !== '["cloud-hq"]') errors.push('declared HQ must be identified');
    if (JSON.stringify(observed.declaredGate) !== '[]') errors.push('declared HQ must not be a gate host');
    if (JSON.stringify(observed.unapprovedGate) !== '[]') errors.push('unapproved paid VM must not be a gate host');
    return errors.length ? simWorldFailure(errors.join('\n'), 'HQ gate routing mismatch') : { ok: true };
  },
}];
