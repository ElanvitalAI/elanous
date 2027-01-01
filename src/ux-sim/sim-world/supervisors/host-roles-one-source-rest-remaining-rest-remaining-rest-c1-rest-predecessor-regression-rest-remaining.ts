import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readWorldActors, resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { writeHost, migratePolicyHostRoles } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { handleHostRegistryGet } from '../../../nexus/world/hosts-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-C1-REST-PREDECESSOR-REGRESSION-REST-REMAINING',
  title: 'Migration marker and host registry HTTP cutover',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'roles.jsonl');
    const policy = join(ctx.universeRoot, 'policy.json');
    const oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    const oldPolicy = process.env.RESOURCE_FACTS_POLICY;
    try {
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      process.env.RESOURCE_FACTS_POLICY = policy;
      writeFileSync(ledger, '');
      writeFileSync(policy, JSON.stringify({ hosts: { 'role-box': { roles: ['test'] } } }));
      resetResourceFactsCache();
      const first = resourceFacts({ fresh: true, allowFallback: false });
      if (JSON.stringify(first.hosts.find(h => h.host === 'role-box')?.roles) !== '["test"]') return simWorldFailure('migration roles missing', JSON.stringify(first.warnings));
      const count = readResourceLedger(ledger).length;
      if (count !== 1) return simWorldFailure('migration marker count', String(count));
      resourceFacts({ fresh: true, allowFallback: false });
      if (readResourceLedger(ledger).length !== 1) return simWorldFailure('migration repeated', 'more than one ledger event');
      if (migratePolicyHostRoles('role-box', ['test'], { ledgerPath: ledger }).result !== 'noop') return simWorldFailure('marker did not guard migration', 'expected noop');
      const tagging = writeHost({ op: 'tag', host: 'role-box', by: 'GUARDIAN', reason: 'tag migrated role', addTags: ['role:test'] }, { ledgerPath: ledger });
      if (tagging.result !== 'applied') return simWorldFailure('role tag failed', tagging.why);
      const initial = handleHostRegistryGet(new URL('http://localhost/v1/ops/world/hosts?all=1'));
      if (initial.status !== 200) return simWorldFailure('initial HTTP status', String(initial.status));
      const update = writeHost({ op: 'tag', host: 'role-box', by: 'GUARDIAN', reason: 'cutover', removeTags: ['role:test'] }, { ledgerPath: ledger });
      if (update.result !== 'applied') return simWorldFailure('role removal failed', update.why);
      const response = handleHostRegistryGet(new URL('http://localhost/v1/ops/world/hosts?all=1'));
      const body = await response.json() as { hosts: Array<{ host: string; tags: string[] }> };
      const host = body.hosts.find(h => h.host === 'role-box');
      if (response.status !== 200 || !host || host.tags.includes('role:test')) return simWorldFailure('HTTP retained removed role', JSON.stringify({ status: response.status, host }));
      const after = resourceFacts({ fresh: true, allowFallback: false });
      if (JSON.stringify(after.hosts.find(h => h.host === 'role-box')?.roles) !== '[]') return simWorldFailure('policy role resurrected', JSON.stringify(after.hosts.find(h => h.host === 'role-box')?.roles));
      // A real write failure after a successful ledger read must be reported, not marked migrated.
      const blockedDir = join(ctx.universeRoot, 'unwritable');
      mkdirSync(blockedDir);
      const blockedLedger = join(blockedDir, 'events.jsonl');
      const blockedPolicy = join(ctx.universeRoot, 'failure-policy.json');
      writeFileSync(blockedLedger, '');
      writeFileSync(blockedPolicy, JSON.stringify({ hosts: { failed: { roles: ['test'] } } }));
      chmodSync(blockedDir, 0o555);
      let failureWarnings: readonly string[];
      try {
        failureWarnings = resourceFacts({ ledgerPath: blockedLedger, policyFile: blockedPolicy, fresh: true, allowFallback: false }).warnings;
      } finally { chmodSync(blockedDir, 0o755); }
      if (!failureWarnings.some(w => w.startsWith('host role migration failed failed:'))) return simWorldFailure('migration failure not reported', JSON.stringify(failureWarnings));
      if (readResourceLedger(blockedLedger).length !== 0) return simWorldFailure('failed migration wrote a marker', 'expected zero events');
      const recovered = resourceFacts({ ledgerPath: blockedLedger, policyFile: blockedPolicy, fresh: true, allowFallback: false });
      if (JSON.stringify(recovered.hosts.find(h => h.host === 'failed')?.roles) !== '["test"]' || readResourceLedger(blockedLedger).length !== 1) return simWorldFailure('migration retry failed', JSON.stringify(recovered.warnings));

      // Resume a partially completed per-host migration with two independent readers.
      const concurrentLedger = join(ctx.universeRoot, 'concurrent.jsonl');
      const concurrentPolicy = join(ctx.universeRoot, 'concurrent-policy.json');
      writeFileSync(concurrentLedger, '');
      writeFileSync(concurrentPolicy, JSON.stringify({ hosts: { first: { roles: ['gate'] }, second: { roles: ['test'] }, third: { roles: ['hand'] } } }));
      const partial = migratePolicyHostRoles('first', ['gate'], { ledgerPath: concurrentLedger });
      if (partial.result !== 'applied' || readResourceLedger(concurrentLedger).length !== 1) return simWorldFailure('interrupted migration setup failed', partial.why);
      const factsModule = fileURLToPath(new URL('../../../kit/resource-facts/facts.ts', import.meta.url));
      const script = `import { resourceFacts } from ${JSON.stringify(factsModule)}; const f = resourceFacts({ ledgerPath: process.env.SCENE_LEDGER, policyFile: process.env.SCENE_POLICY, fresh: true, allowFallback: false }); if (f.warnings.some(w => w.startsWith('host role migration'))) { console.error(JSON.stringify(f.warnings)); process.exit(1); }`;
      const start = () => Bun.spawn({ cmd: [process.execPath, '-e', script], env: { ...process.env, SCENE_LEDGER: concurrentLedger, SCENE_POLICY: concurrentPolicy }, stdout: 'ignore', stderr: 'pipe' });
      const a = start(); const b = start();
      const timer = setTimeout(() => { a.kill(); b.kill(); }, 20_000);
      let exits: [number, number, string, string];
      try { exits = await Promise.all([a.exited, b.exited, new Response(a.stderr).text(), new Response(b.stderr).text()]); }
      finally { clearTimeout(timer); }
      if (exits[0] !== 0 || exits[1] !== 0) return simWorldFailure('concurrent migration readers failed', JSON.stringify(exits));
      const rows = readResourceLedger(concurrentLedger).filter(e => e.event === 'world-actor' && ['first', 'second', 'third'].includes(e.actor.host ?? ''));
      if (rows.length !== 3) return simWorldFailure('concurrent migration lost or duplicated events', String(rows.length));
      const final = readWorldActors(concurrentLedger);
      for (const [id, expected] of [['first', '["gate"]'], ['second', '["test"]'], ['third', '["hand"]']] as const) {
        const actual = final.actors?.find(h => h.host === id)?.meta.roles;
        if (JSON.stringify(actual) !== expected) return simWorldFailure('concurrent migration role mismatch', JSON.stringify({ id, actual }));
      }
      if (readResourceLedger(concurrentLedger).length !== 3) return simWorldFailure('resumed migration repeated', 'expected three events');
      ctx.recorder.event('migration-and-cutover', { count, tags: host.tags, failureReported: true, retryEvents: 1, concurrentEvents: 3, exits: exits.slice(0, 2) });
      return { ok: true };
    } finally {
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
      if (oldPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = oldPolicy;
      resetResourceFactsCache();
    }
  },
}];
