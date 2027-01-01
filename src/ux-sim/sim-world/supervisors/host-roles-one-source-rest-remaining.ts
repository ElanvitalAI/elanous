import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-ROLES-ONE-SOURCE-REST-REMAINING',
  title: 'Ledger role disagreements name both values',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'roles-ledger.jsonl');
    const policyFile = join(ctx.universeRoot, 'roles-policy.json');
    writeFileSync(ledgerPath, '');
    writeFileSync(policyFile, JSON.stringify({ hosts: { 'role-box': { roles: ['test'] } } }));
    const write = writeHost({ op: 'add', host: 'role-box', by: 'GUARDIAN', reason: 'simulation', roles: ['hand'], addTags: ['role:hand'] }, { ledgerPath });
    if (write.result !== 'applied') return { ok: false, diff: `registration: ${write.result}` };
    // The VM observation is not the registry owner when a host actor exists.
    recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN', actor: { id: 'vm:role-box', kind: 'vm', mode: 'owner', host: 'role-box', meta: { roles: ['gate'] } } }], ledgerPath);
    const first = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    const roles = first.hosts.find(h => h.host === 'role-box')?.roles;
    if (JSON.stringify(roles) !== '["hand"]') return { ok: false, diff: `ledger roles: ${JSON.stringify(roles)}` };
    const warning = 'host roles disagree for role-box: ledger=["hand"] policy=["test"]';
    if (first.warnings.filter(w => w === warning).length !== 1) return { ok: false, diff: `role disagreement missing or repeated: ${JSON.stringify(first.warnings)}` };
    const remove = writeHost({ op: 'tag', host: 'role-box', by: 'GUARDIAN', reason: 'simulation', removeTags: ['role:hand'] }, { ledgerPath });
    if (remove.result !== 'applied') return { ok: false, diff: `removal: ${remove.result}` };
    const next = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    const removed = next.hosts.find(h => h.host === 'role-box')?.roles;
    if (JSON.stringify(removed) !== '[]') return { ok: false, diff: `fresh roles after removal: ${JSON.stringify(removed)}` };
    return { ok: true };
  },
}];
