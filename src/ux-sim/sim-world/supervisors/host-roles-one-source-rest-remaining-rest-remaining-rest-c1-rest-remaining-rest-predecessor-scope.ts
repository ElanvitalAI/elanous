// Predecessor scope inventory (predecessor scene and delivered changes):
// Explicit ledger roles and host-over-VM authority: `roles` literal check.
// Role-tag authority: `tagged` literal check; no policy override.
// Exactly one disagreement with both sources: `warnings` literal check.
// Policy-only migration: `migrated` and `legacy` fact checks.
// Registered retired host migration and lifecycle: `retiredActor` checks.
// Repeat read does not migrate again: ledger count check.
// Real world-host tag CLI removes a role: exit/result and fresh-read checks.
// After CLI the other predecessor guarantees remain: `c1Observed` literal check.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { readWorldActors, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-C1-REST-REMAINING-REST-PREDECESSOR-SCOPE',
  title: 'Pin predecessor host role authority',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'resource-ledger', 'events.jsonl');
    const policyFile = join(ctx.universeRoot, 'roles-policy.json');
    mkdirSync(join(ctx.universeRoot, 'resource-ledger'), { recursive: true });
    writeFileSync(ledgerPath, '');
    writeFileSync(policyFile, JSON.stringify({ hosts: { 'role-box': { roles: ['test'] }, legacy: { roles: ['gate', 'test'] }, retired: { roles: ['gate'] }, tagged: { roles: ['test'] } } }));
    const tagged = writeHost({ op: 'add', host: 'tagged', by: 'GUARDIAN', reason: 'simulation', addTags: ['role:gate'] }, { ledgerPath });
    if (tagged.result !== 'applied') return { ok: false, diff: 'tagged host setup failed' };
    const addedRetired = writeHost({ op: 'add', host: 'retired', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath });
    const retired = writeHost({ op: 'retire', host: 'retired', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath });
    if (addedRetired.result !== 'applied' || retired.result !== 'applied') return { ok: false, diff: 'retired host setup failed' };
    const write = writeHost({ op: 'add', host: 'role-box', by: 'GUARDIAN', reason: 'simulation', roles: ['hand'], addTags: ['role:hand'] }, { ledgerPath });
    if (write.result !== 'applied') return { ok: false, diff: `registration: ${write.result}` };
    // The VM observation is not the registry owner when a host actor exists.
    recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'GUARDIAN', actor: { id: 'vm:role-box', kind: 'vm', mode: 'owner', host: 'role-box', meta: { roles: ['gate'] } } }], ledgerPath);
    const first = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    if (JSON.stringify(first.hosts.find(h => h.host === 'tagged')?.roles) !== '["gate","test-shard"]') return { ok: false, diff: `ledger tag roles lost authority: ${JSON.stringify(first.hosts.find(h => h.host === 'tagged')?.roles)}` };
    const roles = first.hosts.find(h => h.host === 'role-box')?.roles;
    if (JSON.stringify(roles) !== '["hand"]') return { ok: false, diff: `ledger roles: ${JSON.stringify(roles)}` };
    const warnings = first.warnings.filter(w => w.startsWith('host roles differ: role-box') || w.startsWith('host roles disagree for role-box:'));
    if (JSON.stringify(warnings) !== JSON.stringify(['host roles differ: role-box · ledger=[hand] · policy=[test]'])) return { ok: false, diff: `role disagreement missing or repeated: ${JSON.stringify(warnings)}` };
    const retiredActor = readWorldActors(ledgerPath).actors?.find(a => a.host === 'retired');
    if (JSON.stringify(retiredActor?.meta.roles) !== '["gate"]' || retiredActor?.meta.registryState !== 'retired') return { ok: false, diff: `registered role migration lost roles or retirement: ${JSON.stringify(retiredActor?.meta)}` };
    const migrated = readWorldActors(ledgerPath).actors?.find(a => a.host === 'legacy');
    if (JSON.stringify(migrated?.meta.roles) !== '["gate","test"]') return { ok: false, diff: `policy roles not migrated: ${JSON.stringify(migrated?.meta.roles)}` };
    if (JSON.stringify(first.hosts.find(h => h.host === 'legacy')?.roles) !== '["gate","test","test-shard"]') return { ok: false, diff: 'migrated roles not preserved in facts' };
    const count = readResourceLedger(ledgerPath).length;
    resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    if (readResourceLedger(ledgerPath).length !== count) return { ok: false, diff: 'migration repeated' };
    const cli = spawnElanousSync(['world', 'host', 'tag', 'role-box', '--remove', 'role:hand', '--reason', 'simulation', '--by', 'GUARDIAN', '--json'], {
      cwd: ctx.universeRoot, stateDir: ctx.universeRoot,
      env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined, HOME: ctx.universeRoot, ELANOUS_CONFIG_DIR: ctx.universeRoot, RESOURCE_FACTS_LEDGER: ledgerPath, RESOURCE_FACTS_POLICY: policyFile },
      encoding: 'utf8', timeout: 20_000,
    });
    const output = cli.stdout?.toString().trim() ?? '';
    let result: unknown;
    try { result = JSON.parse(output)?.result; } catch { result = undefined; }
    if (cli.status !== 0 || result !== 'applied') return { ok: false, diff: `world host tag failed: exit=${cli.status} stdout=${output} stderr=${cli.stderr?.toString() ?? String(cli.error ?? '')}` };
    const next = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    const removed = next.hosts.find(h => h.host === 'role-box')?.roles;
    if (JSON.stringify(removed) !== '[]') return { ok: false, diff: `fresh roles after removal: ${JSON.stringify(removed)}` };
    const actorsAfterCli = readWorldActors(ledgerPath).actors;
    const c1Observed = {
      ledgerRoles: roles, warnings, cliStatus: cli.status, cliResult: result, removed,
      migratedRoles: actorsAfterCli?.find(a => a.host === 'legacy')?.meta.roles,
      retiredRoles: actorsAfterCli?.find(a => a.host === 'retired')?.meta.roles,
      retiredState: actorsAfterCli?.find(a => a.host === 'retired')?.meta.registryState,
      migratedFreshRoles: next.hosts.find(h => h.host === 'legacy')?.roles,
    };
    const c1Expected = {
      ledgerRoles: ['hand'], warnings: ['host roles differ: role-box · ledger=[hand] · policy=[test]'], cliStatus: 0, cliResult: 'applied', removed: [],
      migratedRoles: ['gate', 'test'], retiredRoles: ['gate'], retiredState: 'retired', migratedFreshRoles: ['gate', 'test', 'test-shard'],
    };
    if (JSON.stringify(c1Observed) !== JSON.stringify(c1Expected)) return { ok: false, diff: `C1 after CLI: ${JSON.stringify(c1Observed)}` };
    return { ok: true };
  },
}];
