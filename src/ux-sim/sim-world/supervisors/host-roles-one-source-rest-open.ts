import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-ROLES-ONE-SOURCE-REST-OPEN',
  title: 'Ledger role tags override policy roles and differences warn once',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'roles.jsonl');
    const policyFile = join(ctx.universeRoot, 'policy.json');
    writeFileSync(ledgerPath, '');
    writeFileSync(policyFile, JSON.stringify({ hosts: { tagged: { roles: ['test'] }, untagged: { roles: ['hand'] } } }));
    recordWorldEvents([
      { event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN', actor: { id: 'host:tagged', kind: 'host', mode: 'owner', host: 'tagged', meta: { tags: ['role:hand'] } } },
      { event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN', actor: { id: 'host:untagged', kind: 'host', mode: 'owner', host: 'untagged', meta: {} } },
    ], ledgerPath);
    const facts = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    if (JSON.stringify(facts.hosts.find(h => h.host === 'tagged')?.roles) !== '["hand"]') return simWorldFailure('tag roles not authoritative', JSON.stringify(facts.hosts));
    if (JSON.stringify(facts.hosts.find(h => h.host === 'untagged')?.roles) !== '["hand"]') return simWorldFailure(`file roles not retained: ${JSON.stringify(facts.hosts.find(h => h.host === 'untagged')?.roles)} warnings=${JSON.stringify(facts.warnings)}`, 'unexpected roles');
    const differences = facts.warnings.filter(w => w.includes('tagged') && w.includes('roles'));
    if (JSON.stringify(differences) !== '["host roles disagree for tagged: ledger=[\\"hand\\"] policy=[\\"test\\"]"]') return simWorldFailure('difference not warned exactly once', JSON.stringify(facts.warnings));
    ctx.recorder.event('roles', { tagged: ['hand'], untagged: ['hand'], differences: differences.length });
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-63333-PROOF',
  title: 'Role tags and policy fallback survive fresh reads',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'proof-roles.jsonl');
    const policyFile = join(ctx.universeRoot, 'proof-policy.json');
    writeFileSync(ledgerPath, '');
    writeFileSync(policyFile, JSON.stringify({ hosts: { alpha: { roles: ['test'] }, beta: { roles: ['hand'] } } }));
    recordWorldEvents([
      { event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN', actor: { id: 'host:alpha', kind: 'host', mode: 'owner', host: 'alpha', meta: { tags: ['role:hand'] } } },
      { event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN', actor: { id: 'host:beta', kind: 'host', mode: 'owner', host: 'beta', meta: {} } },
    ], ledgerPath);
    for (let read = 0; read < 2; read++) {
      const facts = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
      const actual = {
        alpha: facts.hosts.find(h => h.host === 'alpha')?.roles,
        beta: facts.hosts.find(h => h.host === 'beta')?.roles,
        warnings: facts.warnings.filter(w => w.startsWith('host roles disagree for alpha:')),
      };
      const wanted = { alpha: ['hand'], beta: ['hand'], warnings: ['host roles disagree for alpha: ledger=["hand"] policy=["test"]'] };
      if (JSON.stringify(actual) !== JSON.stringify(wanted)) return simWorldFailure(`role facts on read ${read + 1}: ${JSON.stringify(actual)}`, 'role facts differ');
      ctx.recorder.event('role-facts', { read: read + 1, ...actual });
    }
    return { ok: true };
  },
}];
