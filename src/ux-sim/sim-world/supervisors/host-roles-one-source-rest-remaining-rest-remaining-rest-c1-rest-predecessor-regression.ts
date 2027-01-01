import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resourceFacts, readWorldActors } from '../../../kit/resource-facts/facts.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { hostGet, hostRowOf, setHostSourceAdapter, type FactLike } from '../../../kit/host-source/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-C1-REST-PREDECESSOR-REGRESSION',
  title: 'Policy role migration survives retries and removal',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'roles.jsonl');
    const policyFile = join(ctx.universeRoot, 'policy.json');
    writeFileSync(ledgerPath, '');
    writeFileSync(policyFile, JSON.stringify({ hosts: { legacy: { roles: ['gate'] }, existing: { roles: ['test'] } } }));
    const add = writeHost({ op: 'add', host: 'existing', by: 'GUARDIAN', reason: 'simulation', roles: ['hand'] }, { ledgerPath });
    if (add.result !== 'applied') return simWorldFailure('registration failed', add.why);
    const read = () => resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
    const first = read();
    const actor = readWorldActors(ledgerPath).actors?.find(a => a.host === 'legacy');
    if (JSON.stringify(actor?.meta.roles) !== '["gate"]') return simWorldFailure('migration did not persist roles', JSON.stringify(actor?.meta.roles));
    if (actor?.meta.registryHealth !== undefined) return simWorldFailure('migration invented health', String(actor?.meta.registryHealth));
    if (JSON.stringify(first.hosts.find(h => h.host === 'existing')?.roles) !== '["hand"]') return simWorldFailure('existing roles overwritten', JSON.stringify(first.hosts));
    if (first.warnings.filter(w => w === 'host roles disagree for existing: ledger=["hand"] policy=["test"]').length !== 1) return simWorldFailure('disagreement missing or repeated', JSON.stringify(first.warnings));
    const before = JSON.stringify(readResourceLedger(ledgerPath));
    read();
    if (JSON.stringify(readResourceLedger(ledgerPath)) !== before) return simWorldFailure('migration repeated', 'ledger changed on retry');
    const removal = writeHost({ op: 'tag', host: 'legacy', by: 'GUARDIAN', reason: 'simulation', removeTags: ['role:gate'] }, { ledgerPath });
    if (removal.result !== 'applied') return simWorldFailure('removal failed', removal.why);
    const after = read();
    if (JSON.stringify(after.hosts.find(h => h.host === 'legacy')?.roles) !== '[]') return simWorldFailure('removed role restored', JSON.stringify(after.hosts));
    try {
      setHostSourceAdapter({ rows: () => after.hosts.map(h => hostRowOf(h as FactLike, null)) });
      if (JSON.stringify(hostGet('legacy')?.grants) !== '[]') return simWorldFailure('host source retained removed grant', JSON.stringify(hostGet('legacy')));
    } finally { setHostSourceAdapter(null); }
    // A rejected host must not prevent the next host from being migrated.
    const failureLedger = join(ctx.universeRoot, 'failure.jsonl');
    const failurePolicy = join(ctx.universeRoot, 'failure-policy.json');
    writeFileSync(failureLedger, '');
    writeFileSync(failurePolicy, JSON.stringify({ hosts: { 'bad host': { roles: ['gate'] }, good: { roles: ['test'] } } }));
    const failure = resourceFacts({ ledgerPath: failureLedger, policyFile: failurePolicy, fresh: true, allowFallback: false });
    if (!failure.warnings.some(w => w.startsWith('host role migration bad host:'))) return simWorldFailure('refusal was hidden', JSON.stringify(failure.warnings));
    if (JSON.stringify(readWorldActors(failureLedger).actors?.find(a => a.host === 'good')?.meta.roles) !== '["test"]') return simWorldFailure('refusal stopped other hosts', JSON.stringify(failure.warnings));
    writeFileSync(failurePolicy, '{broken');
    const malformed = resourceFacts({ ledgerPath: failureLedger, policyFile: failurePolicy, fresh: true, allowFallback: false });
    if (!malformed.warnings.some(w => w.includes('policy ') && w.includes('unreadable'))) return simWorldFailure('malformed policy was hidden', JSON.stringify(malformed.warnings));
    const missingLedger = join(ctx.universeRoot, 'missing.jsonl');
    writeFileSync(failurePolicy, JSON.stringify({ hosts: { retry: { roles: ['gate'] } } }));
    const missing = resourceFacts({ ledgerPath: missingLedger, policyFile: failurePolicy, fresh: true, allowFallback: false });
    if (!missing.warnings.some(w => w.includes('world ledger missing'))) return simWorldFailure('missing ledger was hidden', JSON.stringify(missing.warnings));
    writeFileSync(missingLedger, '');
    resourceFacts({ ledgerPath: missingLedger, policyFile: failurePolicy, fresh: true, allowFallback: false });
    if (JSON.stringify(readWorldActors(missingLedger).actors?.find(a => a.host === 'retry')?.meta.roles) !== '["gate"]') return simWorldFailure('retry after missing ledger failed', 'missing migrated roles');

    // Interrupted migration: first is durable, and two independent readers race over the rest.
    const raceLedger = join(ctx.universeRoot, 'race.jsonl');
    const racePolicy = join(ctx.universeRoot, 'race-policy.json');
    writeFileSync(raceLedger, '');
    writeFileSync(racePolicy, JSON.stringify({ hosts: { first: { roles: ['gate'] }, second: { roles: ['test'] }, third: { roles: ['hand'] } } }));
    const partial = writeHost({ op: 'add', host: 'first', by: 'GUARDIAN', reason: 'interrupted migration', roles: ['gate'] }, { ledgerPath: raceLedger });
    if (partial.result !== 'applied') return simWorldFailure('partial migration setup failed', partial.why);
    const script = `import { resourceFacts } from './src/kit/resource-facts/facts.ts'; resourceFacts({ ledgerPath: process.env.TEST_LEDGER, policyFile: process.env.TEST_POLICY, fresh: true, allowFallback: false });`;
    const start = () => Bun.spawn({ cmd: [process.execPath, '-e', script], env: { ...process.env, TEST_LEDGER: raceLedger, TEST_POLICY: racePolicy }, stdout: 'pipe', stderr: 'pipe' });
    const a = start(), b = start();
    const [ac, bc, ae, be] = await Promise.all([a.exited, b.exited, new Response(a.stderr).text(), new Response(b.stderr).text()]);
    if (ac !== 0 || bc !== 0) return simWorldFailure('parallel readers failed', `${ac},${bc}: ${ae} ${be}`);
    const rows = readResourceLedger(raceLedger).filter(e => e.event === 'world-actor' && ['first', 'second', 'third'].includes(e.actor.host ?? ''));
    if (rows.length !== 3) return simWorldFailure('duplicate or missing migration rows', String(rows.length));
    const actors = readWorldActors(raceLedger).actors;
    if (JSON.stringify(actors?.find(a => a.host === 'first')?.meta.roles) !== '["gate"]' || JSON.stringify(actors?.find(a => a.host === 'second')?.meta.roles) !== '["test"]' || JSON.stringify(actors?.find(a => a.host === 'third')?.meta.roles) !== '["hand"]') return simWorldFailure('parallel migration lost roles', JSON.stringify(actors));
    const raceBefore = JSON.stringify(readResourceLedger(raceLedger));
    resourceFacts({ ledgerPath: raceLedger, policyFile: racePolicy, fresh: true, allowFallback: false });
    if (JSON.stringify(readResourceLedger(raceLedger)) !== raceBefore) return simWorldFailure('parallel migration repeated', 'ledger changed after retry');
    return { ok: true };
  },
}];
