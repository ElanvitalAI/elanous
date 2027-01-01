// HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-E1 — Host-source and resource-facts preserve single-source ledger roles
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostGet, hostRowOf, setHostSourceAdapter, type FactLike } from '../../../kit/host-source/index.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-E1',
    title: 'Host-source and resource-facts preserve single-source ledger roles',
    async run(ctx) {
      const ledgerPath = join(ctx.universeRoot, 'roles-ledger.jsonl');
      const policyFile = join(ctx.universeRoot, 'roles-policy.json');
      writeFileSync(ledgerPath, '');
      writeFileSync(policyFile, JSON.stringify({ hosts: { 'role-box': { roles: ['test'] } } }));
      const write = writeHost(
        { op: 'add', host: 'role-box', by: 'GUARDIAN', reason: 'simulation', roles: ['hand'], addTags: ['role:hand'] },
        { ledgerPath },
      );
      if (write.result !== 'applied') return simWorldFailure('registration failed', write.result);
      recordWorldEvents(
        [{ event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN', actor: { id: 'vm:role-box', kind: 'vm', mode: 'owner', host: 'role-box', meta: { roles: ['gate'] } } }],
        ledgerPath,
      );
      const first = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
      const factBefore = first.hosts.find(h => h.host === 'role-box');
      if (JSON.stringify(factBefore?.roles) !== '["hand"]') {
        return simWorldFailure('ledger roles mismatch', JSON.stringify(factBefore?.roles));
      }
      const warning = 'host roles differ: role-box · ledger=[hand] · policy=[test]';
      if (first.warnings.filter(w => w === warning).length !== 1) {
        return simWorldFailure('role disagreement missing or repeated', JSON.stringify(first.warnings));
      }
      try {
        setHostSourceAdapter({ rows: () => first.hosts.map(f => hostRowOf(f as FactLike, null)) });
        const rowBefore = hostGet('role-box');
        if (JSON.stringify(rowBefore?.grants) !== '["hand"]' || rowBefore?.source !== 'ledger') {
          return simWorldFailure('host-source grants mismatch', JSON.stringify({ grants: rowBefore?.grants, source: rowBefore?.source }));
        }
        const remove = writeHost({ op: 'tag', host: 'role-box', by: 'GUARDIAN', reason: 'simulation', removeTags: ['role:hand'] }, { ledgerPath });
        if (remove.result !== 'applied') return simWorldFailure('removal failed', remove.result);
        const next = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
        const factAfter = next.hosts.find(h => h.host === 'role-box');
        if (JSON.stringify(factAfter?.roles) !== '[]') {
          return simWorldFailure('fresh roles after removal mismatch', JSON.stringify(factAfter?.roles));
        }
        setHostSourceAdapter({ rows: () => next.hosts.map(f => hostRowOf(f as FactLike, null)) });
        const rowAfter = hostGet('role-box');
        if (JSON.stringify(rowAfter?.grants) !== '[]') {
          return simWorldFailure('host-source grants after removal mismatch', JSON.stringify(rowAfter?.grants));
        }
        ctx.recorder.event('host-roles-e1', {
          beforeRoles: factBefore?.roles,
          beforeGrants: rowBefore?.grants,
          afterRoles: factAfter?.roles,
          afterGrants: rowAfter?.grants,
        });
        return { ok: true };
      } finally {
        setHostSourceAdapter(null);
      }
    },
  },
];
