// HOST-ROLES-ONE-SOURCE — Host roles live only in the world ledger.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { readWorldActors, resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-22T12:00:00.000Z');
const literal = (value: unknown): string => JSON.stringify(value);

// The repair retains the older warning while main emits the JSON form. Require
// exactly one warning with both values in either format, not one of each.
export function oneRoleDisagreement(warnings: readonly string[], host: string, ledger: readonly string[], policy: readonly string[]): boolean {
  const relevant = warnings.filter(w => w.startsWith(`host roles disagree for ${host}:`) || w.startsWith(`host roles differ: ${host} ·`));
  const modern = `host roles disagree for ${host}: ledger=${JSON.stringify(ledger)} policy=${JSON.stringify(policy)}`;
  const legacy = `host roles differ: ${host} · ledger=[${ledger.join(',')}] · policy=[${policy.join(',')}]`;
  return relevant.length === 1 && (relevant[0] === modern || relevant[0] === legacy);
}

const prScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-ROLES-ONE-SOURCE',
    title: 'Host roles live only in the world ledger',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'host-roles');
      mkdirSync(root, { recursive: true });
      const ledgerPath = join(root, 'events.jsonl');
      const policyFile = join(root, 'policy.json');
      writeFileSync(ledgerPath, '');
      writeFileSync(policyFile, JSON.stringify({ hosts: { legacy: { roles: ['gate', 'test'], health: 'healthy' } } }));
      const schema = loadHostTagSchema();
      const facts = () => {
        resetResourceFactsCache();
        return resourceFacts({ ledgerPath, policyFile, now: NOW, fresh: true, tagSchema: schema });
      };
      const check = (name: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('host-role-check', { name, actual, expected });
        if (literal(actual) !== literal(expected)) return simWorldFailure(`${name}: expected ${literal(expected)}, got ${literal(actual)}`, name);
        return null;
      };

      let failure = check('C1 migration preserves legacy roles', facts().hosts.find(h => h.host === 'legacy')?.roles, ['gate', 'test', 'test-shard']);
      if (failure) return failure;
      const migratedActor = JSON.parse(readFileSync(ledgerPath, 'utf8').trim().split('\n')[0]!) as { actor?: { meta?: { roles?: string[] } } };
      failure = check('C1 migration writes roles to the ledger', migratedActor.actor?.meta?.roles, ['gate', 'test']);
      if (failure) return failure;

      writeFileSync(policyFile, JSON.stringify({ hosts: { vmx: { roles: ['test'] } } }));
      const write = writeHost({ op: 'add', host: 'vmx', by: 'GUARDIAN', reason: 'scene ledger authority', roles: ['gate', 'review'] }, { ledgerPath, now: NOW, schema });
      if (write.result !== 'applied') return simWorldFailure(`ledger setup failed: ${write.why}`, 'ledger setup failed');
      const disagreed = facts();
      failure = check('C1 ledger wins', disagreed.hosts.find(h => h.host === 'vmx')?.roles, ['gate', 'review', 'test-shard']);
      if (failure) return failure;
      failure = check('C1 disagreement is reported once with both values', oneRoleDisagreement(disagreed.warnings, 'vmx', ['gate', 'review'], ['test']), true);
      if (failure) return failure;

      const removal = writeHost({ op: 'tag', host: 'vmx', by: 'GUARDIAN', reason: 'scene remove gate', removeTags: ['role:gate'] }, { ledgerPath, now: NOW, schema });
      if (removal.result !== 'applied') return simWorldFailure(`role removal failed: ${removal.why}`, 'role removal failed');
      failure = check('C1 role removal appears on next fresh read', facts().hosts.find(h => h.host === 'vmx')?.roles, ['review']);
      if (failure) return failure;

      writeFileSync(policyFile, JSON.stringify({ hosts: { legacy: { roles: ['review'] }, vmx: { roles: ['test'] } } }));
      failure = check('C1 policy roles are no longer authoritative', facts().hosts.find(h => h.host === 'legacy')?.roles, ['gate', 'test', 'test-shard']);
      if (failure) return failure;
      failure = check('E1 invalid role input is refused at the real door', writeHost({ op: 'tag', host: 'vmx', by: 'GUARDIAN', reason: 'scene invalid role', addTags: ['role:not-a-role'] }, { ledgerPath, now: NOW, schema }).result, 'refused');
      if (failure) return failure;
      return { ok: true };
    },
  },
];
// Preserve main's scenario checks alongside the PR scenario.
import { readResourceLedger, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-ROLES-ONE-SOURCE',
  title: 'Host role disagreements identify both sources',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'roles');
    mkdirSync(root, { recursive: true });
    const ledgerPath = join(root, 'ledger.jsonl');
    const policyFile = join(root, 'policy.json');
    writeFileSync(ledgerPath, '');
    writeFileSync(policyFile, JSON.stringify({ hosts: { box: { roles: ['gate', 'test'] }, legacy: { roles: ['gate', 'test'] }, observed: { roles: ['test'] }, removed: { roles: ['gate'] } } }));
    recordWorldEventsWith(ledgerPath, () => [{ event: 'world-actor', at: new Date().toISOString(), by: 'probe', actor: { id: 'host:observed', kind: 'host', host: 'observed', mode: 'discover', meta: { ncpu: 8 } } }]);
    const created = writeHost({ op: 'add', host: 'removed', by: 'GUARDIAN', reason: 'synthetic removal' }, { ledgerPath });
    if (created.result !== 'applied') return simWorldFailure('registry add failed', created.why);
    const emptyRemoval = writeHost({ op: 'tag', host: 'removed', by: 'GUARDIAN', reason: 'remove policy role', removeTags: ['role:gate'] }, { ledgerPath });
    if (emptyRemoval.result !== 'applied') return simWorldFailure('empty role removal was not recorded', emptyRemoval.why);
    const written = writeHost({ op: 'add', host: 'box', by: 'GUARDIAN', reason: 'synthetic role discrepancy', addTags: ['role:gate'] }, { ledgerPath });
    if (written.result !== 'applied') return simWorldFailure('registry write failed', written.why);
    const facts = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    const actual = facts.warnings;
    ctx.recorder.event('role-disagreement', { actual });
    if (!oneRoleDisagreement(actual, 'box', ['gate'], ['gate', 'test'])) return simWorldFailure('role disagreement not reported once with both values', JSON.stringify(actual));
    const migrated = readWorldActors(ledgerPath).actors?.find(a => a.host === 'legacy');
    if (JSON.stringify(migrated?.meta.roles) !== JSON.stringify(['gate', 'test'])) return simWorldFailure('policy-only roles not migrated', JSON.stringify(migrated?.meta.roles));
    const observed = readWorldActors(ledgerPath).actors?.find(a => a.host === 'observed');
    if (JSON.stringify(observed?.meta.roles) !== JSON.stringify(['test']) || observed?.meta.ncpu !== 8) return simWorldFailure('observed host not migrated without losing facts', JSON.stringify(observed?.meta));
    if (facts.hosts.find(h => h.host === 'removed')?.roles.includes('gate')) return simWorldFailure('empty role removal was restored', 'gate remained');
    const count = readResourceLedger(ledgerPath).length;
    resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    if (readResourceLedger(ledgerPath).length !== count) return simWorldFailure('migration repeated', 'ledger changed on fresh read');
    const removed = writeHost({ op: 'tag', host: 'legacy', by: 'GUARDIAN', reason: 'remove migrated role', removeTags: ['role:gate'] }, { ledgerPath });
    if (removed.result !== 'applied') return simWorldFailure('remove failed', removed.why);
    const after = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    if (after.hosts.find(h => h.host === 'legacy')?.roles.includes('gate')) return simWorldFailure('removed migrated role returned', 'gate remained');
    return { ok: true };
  },
}];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...prScenarios[0]!,
  async run(ctx) {
    const result = await prScenarios[0]!.run(ctx);
    if (!result.ok) return result;
    return mainScenarios[0]!.run(ctx);
  },
}];
