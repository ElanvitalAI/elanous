import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readWorldActors, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { readResourceLedger, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61604-PROOF',
  title: 'Unregistered discovery roles migrate once without losing facts',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'repair-61604');
    mkdirSync(root, { recursive: true });
    const ledgerPath = join(root, 'ledger.jsonl');
    const policyFile = join(root, 'policy.json');
    writeFileSync(ledgerPath, '');
    writeFileSync(policyFile, JSON.stringify({ hosts: { observed: { roles: ['gate'] } } }));
    recordWorldEventsWith(ledgerPath, () => [{ event: 'world-actor', at: '2026-12-23T00:00:00.000Z', by: 'probe', actor: {
      id: 'host:observed', kind: 'host', host: 'observed', mode: 'discover', meta: { ncpu: 8 },
    } }]);
    const first = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    const observed = first.hosts.find(host => host.host === 'observed');
    if (JSON.stringify(observed?.roles) !== JSON.stringify(['gate', 'test-shard'])) return simWorldFailure('discovered host roles did not migrate', JSON.stringify(observed?.roles));
    const actor = readWorldActors(ledgerPath).actors?.find(host => host.host === 'observed');
    if (actor?.meta.ncpu !== 8) return simWorldFailure('discovered host facts were lost', 'ncpu');
    if (JSON.stringify(actor.meta.roles) !== JSON.stringify(['gate'])) return simWorldFailure('roles were not saved in the registry', JSON.stringify(actor.meta.roles));
    if (actor.meta.registryHealth !== undefined) return simWorldFailure('role migration invented a health state', String(actor.meta.registryHealth));
    const count = readResourceLedger(ledgerPath).length;
    resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    if (readResourceLedger(ledgerPath).length !== count) return simWorldFailure('role migration repeated', 'ledger changed on second read');
    ctx.recorder.event('repair-61604', { migrated: true, repeated: false });
    return { ok: true };
  },
}];
