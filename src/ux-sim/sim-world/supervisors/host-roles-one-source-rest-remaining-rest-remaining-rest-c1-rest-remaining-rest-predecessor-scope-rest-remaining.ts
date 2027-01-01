// HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-C1-REST-REMAINING-REST-PREDECESSOR-SCOPE-REST-REMAINING
// Complete predecessor-cell scope inventory and invariance verification for HOST-ROLES-ONE-SOURCE*.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { hostGet, hostRowOf, setHostSourceAdapter, type FactLike } from '../../../kit/host-source/index.js';
import { readWorldActors, resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { writeHost, writeHostConfirmed } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEventsWith, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-C1-REST-REMAINING-REST-PREDECESSOR-SCOPE-REST-REMAINING';

const PREDECESSOR_SCOPE_INVENTORY = [
  '1.policy-only-migration',
  '2.observed-host-fact-preservation',
  '3.registered-host-policy-fold-on-tag',
  '4.unreadable-policy-refuses-tag-write',
  '5.ledger-wins-over-policy-and-vm-actor',
  '6.disagreement-reported-once-with-both-values',
  '7.idempotent-migration-on-repeat-read',
  '8.tag-removal-and-cli-door-persist-fresh',
  '9.host-source-adapter-preserves-ledger-grants',
  '10.failure-isolation-and-missing-ledger-retry',
  '11.parallel-readers-safe-no-duplicates',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'Predecessor host-roles scope inventory remains unchanged',
    async run(ctx) {
      resetResourceFactsCache();
      const verified = new Set<string>();
      const recordPass = (item: string) => {
        verified.add(item);
        ctx.recorder.event('predecessor-scope-check', { item, ok: true });
      };

      const ledgerPath = join(ctx.universeRoot, 'host-roles-scope.jsonl');
      const policyFile = join(ctx.universeRoot, 'host-roles-scope.json');
      writeFileSync(ledgerPath, '');
      writeFileSync(policyFile, JSON.stringify({
        hosts: {
          box: { roles: ['test'] },
          legacy: { roles: ['gate', 'test'] },
          observed: { roles: ['test'] },
          registered: { roles: ['gate', 'test'] },
        },
      }));

      // Setup observed host (with ncpu: 8) and registered host (without roles)
      recordWorldEventsWith(ledgerPath, () => [{
        event: 'world-actor',
        at: new Date().toISOString(),
        by: 'probe',
        actor: { id: 'host:observed', kind: 'host', host: 'observed', mode: 'discover', meta: { ncpu: 8 } },
      }]);
      if (writeHost({ op: 'add', host: 'registered', by: 'GUARDIAN', reason: 'scope check' }, { ledgerPath }).result !== 'applied') {
        return simWorldFailure('registered host add failed', 'registered add');
      }

      // 3. Registered host without ledger roles folds policy roles on first role tag write.
      const direct = await writeHostConfirmed(
        { op: 'tag', host: 'registered', by: 'GUARDIAN', reason: 'scope check', removeTags: ['role:gate'] },
        { ledgerPath, policyFile },
      );
      if (direct.result !== 'applied') return simWorldFailure(`registered removal failed: ${direct.result}`, 'registered removal');
      const directRoles = readWorldActors(ledgerPath).actors?.find(a => a.host === 'registered')?.meta.roles;
      if (JSON.stringify(directRoles) !== '["test"]') {
        return simWorldFailure(`registered policy fold mismatch: ${JSON.stringify(directRoles)}`, '3.registered-host-policy-fold-on-tag');
      }
      recordPass('3.registered-host-policy-fold-on-tag');

      // 4. Unreadable policy refuses role tag write without mutating ledger.
      const badPolicy = join(ctx.universeRoot, 'bad-policy.json');
      writeFileSync(badPolicy, '{broken');
      if (writeHost({ op: 'add', host: 'bad', by: 'GUARDIAN', reason: 'scope check' }, { ledgerPath }).result !== 'applied') {
        return simWorldFailure('bad host add failed', 'bad add');
      }
      const beforeRefusal = readResourceLedger(ledgerPath).length;
      let refused = false;
      try {
        writeHost({ op: 'tag', host: 'bad', by: 'GUARDIAN', reason: 'scope check', removeTags: ['role:gate'] }, { ledgerPath, policyFile: badPolicy });
      } catch (error) {
        refused = error instanceof Error && error.message.includes('host role policy unreadable');
      }
      if (!refused || readResourceLedger(ledgerPath).length !== beforeRefusal) {
        return simWorldFailure('unreadable policy did not refuse without writing', '4.unreadable-policy-refuses-tag-write');
      }
      recordPass('4.unreadable-policy-refuses-tag-write');

      // 5 & 6. Ledger wins over policy AND over vm: actor; disagreement reported once.
      if (writeHost({ op: 'add', host: 'box', by: 'GUARDIAN', reason: 'scope check', roles: ['hand'], addTags: ['role:hand'] }, { ledgerPath }).result !== 'applied') {
        return simWorldFailure('box add failed', 'box add');
      }
      recordWorldEventsWith(ledgerPath, () => [{
        event: 'world-actor',
        at: new Date().toISOString(),
        by: 'GUARDIAN',
        actor: { id: 'vm:box', kind: 'vm', mode: 'owner', host: 'box', meta: { roles: ['gate'] } },
      }]);

      const first = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
      if (JSON.stringify(first.hosts.find(h => h.host === 'box')?.roles) !== '["hand"]') {
        return simWorldFailure(`ledger did not win for box: ${JSON.stringify(first.hosts.find(h => h.host === 'box')?.roles)}`, '5.ledger-wins-over-policy-and-vm-actor');
      }
      recordPass('5.ledger-wins-over-policy-and-vm-actor');

      const boxDiffs = first.warnings.filter(w => w.startsWith('host roles disagree for box:'));
      if (JSON.stringify(boxDiffs) !== JSON.stringify(['host roles disagree for box: ledger=["hand"] policy=["test"]'])) {
        return simWorldFailure(`disagreement not reported once: ${JSON.stringify(boxDiffs)}`, '6.disagreement-reported-once-with-both-values');
      }
      recordPass('6.disagreement-reported-once-with-both-values');

      // 1. Legacy policy-only migration persists roles without inventing registryHealth.
      const legacyActor = readWorldActors(ledgerPath).actors?.find(a => a.host === 'legacy');
      if (JSON.stringify(legacyActor?.meta.roles) !== '["gate","test"]' || legacyActor?.meta.registryHealth !== undefined) {
        return simWorldFailure(`policy-only migration mismatch: ${JSON.stringify(legacyActor)}`, '1.policy-only-migration');
      }
      recordPass('1.policy-only-migration');

      // 2. Observed host preserves ncpu=8 while receiving policy roles.
      const observedActor = readWorldActors(ledgerPath).actors?.find(a => a.id === 'host:observed');
      if (JSON.stringify([observedActor?.meta.roles, observedActor?.meta.ncpu]) !== '[["test"],8]') {
        return simWorldFailure(`observed host migration mismatch: ${JSON.stringify(observedActor)}`, '2.observed-host-fact-preservation');
      }
      recordPass('2.observed-host-fact-preservation');

      // 7. Idempotent migration on repeat read.
      const countBeforeRepeat = readResourceLedger(ledgerPath).length;
      resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
      if (readResourceLedger(ledgerPath).length !== countBeforeRepeat) {
        return simWorldFailure('migration repeated on second read', '7.idempotent-migration-on-repeat-read');
      }
      recordPass('7.idempotent-migration-on-repeat-read');

      // 9. Host-source adapter preserves single-source ledger grants before & after removal.
      try {
        setHostSourceAdapter({ rows: () => first.hosts.map(h => hostRowOf(h as FactLike, null)) });
        const rowBefore = hostGet('box');
        if (JSON.stringify(rowBefore?.grants) !== '["hand"]' || rowBefore?.source !== 'ledger') {
          return simWorldFailure(`host-source before removal mismatch: ${JSON.stringify(rowBefore)}`, '9.host-source-adapter-preserves-ledger-grants');
        }

        // 8. Role removal (including last role) & CLI door persist across fresh reads.
        if (writeHost({ op: 'tag', host: 'box', by: 'GUARDIAN', reason: 'scope check', removeTags: ['role:hand'] }, { ledgerPath }).result !== 'applied') {
          return simWorldFailure('box role removal failed', '8.tag-removal-and-cli-door-persist-fresh');
        }
        const afterBoxRemoval = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
        if (JSON.stringify(afterBoxRemoval.hosts.find(h => h.host === 'box')?.roles) !== '[]') {
          return simWorldFailure(`removed last role restored: ${JSON.stringify(afterBoxRemoval.hosts.find(h => h.host === 'box')?.roles)}`, '8.tag-removal-and-cli-door-persist-fresh');
        }
        setHostSourceAdapter({ rows: () => afterBoxRemoval.hosts.map(h => hostRowOf(h as FactLike, null)) });
        if (JSON.stringify(hostGet('box')?.grants) !== '[]') {
          return simWorldFailure(`host-source retained removed grant: ${JSON.stringify(hostGet('box')?.grants)}`, '9.host-source-adapter-preserves-ledger-grants');
        }
        recordPass('9.host-source-adapter-preserves-ledger-grants');
      } finally {
        setHostSourceAdapter(null);
      }

      // Real CLI door check
      const cliState = join(ctx.universeRoot, 'cli-state');
      const cliLedger = resourceLedgerPath(cliState);
      const cliPolicy = join(ctx.universeRoot, 'cli-policy.json');
      writeFileSync(cliPolicy, JSON.stringify({ hosts: { 'cli-box': { roles: ['gate', 'test'] } } }));
      if (writeHost({ op: 'add', host: 'cli-box', by: 'GUARDIAN', reason: 'scope check' }, { ledgerPath: cliLedger }).result !== 'applied') {
        return simWorldFailure('cli-box add failed', '8.tag-removal-and-cli-door-persist-fresh');
      }
      const env: NodeJS.ProcessEnv = { ...process.env, ELANOUS_STATE_DIR: cliState, ELANOUS_STATE_DIR_SOURCE: 'explicit', RESOURCE_FACTS_POLICY: cliPolicy, ELANOUS_SIM_UNIVERSE: '1' };
      delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
      const cli = spawnElanousSync(['world', 'host', 'tag', 'cli-box', '--remove', 'role:gate', '--by', 'GUARDIAN', '--reason', 'scope check', '--json'], { stateDir: cliState, env, encoding: 'utf8', timeout: 30_000 });
      if (cli.status !== 0) return simWorldFailure(`CLI tag failed: ${cli.error?.message ?? cli.stderr}`, '8.tag-removal-and-cli-door-persist-fresh');
      const cliFacts = resourceFacts({ ledgerPath: cliLedger, policyFile: cliPolicy, fresh: true, allowFallback: false });
      if (JSON.stringify(cliFacts.hosts.find(h => h.host === 'cli-box')?.roles) !== '["test"]') {
        return simWorldFailure(`CLI tag not reflected in fresh read: ${JSON.stringify(cliFacts.hosts)}`, '8.tag-removal-and-cli-door-persist-fresh');
      }
      recordPass('8.tag-removal-and-cli-door-persist-fresh');

      // 10. Failure isolation & missing ledger retry.
      const failLedger = join(ctx.universeRoot, 'fail.jsonl');
      const failPolicy = join(ctx.universeRoot, 'fail-policy.json');
      writeFileSync(failLedger, '');
      writeFileSync(failPolicy, JSON.stringify({ hosts: { 'bad host': { roles: ['gate'] }, good: { roles: ['test'] } } }));
      const failRes = resourceFacts({ ledgerPath: failLedger, policyFile: failPolicy, fresh: true, allowFallback: false });
      if (!failRes.warnings.some(w => w.startsWith('host role migration bad host:')) ||
          JSON.stringify(readWorldActors(failLedger).actors?.find(a => a.host === 'good')?.meta.roles) !== '["test"]') {
        return simWorldFailure(`failure isolation failed: ${JSON.stringify(failRes.warnings)}`, '10.failure-isolation-and-missing-ledger-retry');
      }
      const missingLedger = join(ctx.universeRoot, 'missing-retry.jsonl');
      writeFileSync(failPolicy, JSON.stringify({ hosts: { retry: { roles: ['gate'] } } }));
      const missingRes = resourceFacts({ ledgerPath: missingLedger, policyFile: failPolicy, fresh: true, allowFallback: false });
      if (!missingRes.warnings.some(w => w.includes('world ledger missing'))) {
        return simWorldFailure(`missing ledger warning hidden: ${JSON.stringify(missingRes.warnings)}`, '10.failure-isolation-and-missing-ledger-retry');
      }
      writeFileSync(missingLedger, '');
      resourceFacts({ ledgerPath: missingLedger, policyFile: failPolicy, fresh: true, allowFallback: false });
      if (JSON.stringify(readWorldActors(missingLedger).actors?.find(a => a.host === 'retry')?.meta.roles) !== '["gate"]') {
        return simWorldFailure('retry after missing ledger failed', '10.failure-isolation-and-missing-ledger-retry');
      }
      recordPass('10.failure-isolation-and-missing-ledger-retry');

      // 11. Parallel readers safe, no duplicates.
      const raceLedger = join(ctx.universeRoot, 'race.jsonl');
      const racePolicy = join(ctx.universeRoot, 'race-policy.json');
      writeFileSync(raceLedger, '');
      writeFileSync(racePolicy, JSON.stringify({ hosts: { first: { roles: ['gate'] }, second: { roles: ['test'] }, third: { roles: ['hand'] } } }));
      if (writeHost({ op: 'add', host: 'first', by: 'GUARDIAN', reason: 'scope check', roles: ['gate'] }, { ledgerPath: raceLedger }).result !== 'applied') {
        return simWorldFailure('race setup failed', '11.parallel-readers-safe-no-duplicates');
      }
      const script = `import { resourceFacts } from './src/kit/resource-facts/facts.ts'; resourceFacts({ ledgerPath: process.env.TEST_LEDGER, policyFile: process.env.TEST_POLICY, fresh: true, allowFallback: false });`;
      const spawnReader = () => Bun.spawn({ cmd: [process.execPath, '-e', script], env: { ...process.env, TEST_LEDGER: raceLedger, TEST_POLICY: racePolicy }, stdout: 'pipe', stderr: 'pipe' });
      const r1 = spawnReader();
      const r2 = spawnReader();
      const [c1, c2, e1, e2] = await Promise.all([r1.exited, r2.exited, new Response(r1.stderr).text(), new Response(r2.stderr).text()]);
      if (c1 !== 0 || c2 !== 0) return simWorldFailure(`parallel readers failed: ${c1},${c2}: ${e1} ${e2}`, '11.parallel-readers-safe-no-duplicates');
      const raceRows = readResourceLedger(raceLedger).filter(e => e.event === 'world-actor' && ['first', 'second', 'third'].includes(e.actor.host ?? ''));
      if (raceRows.length !== 3) return simWorldFailure(`duplicate or missing migration rows: ${raceRows.length}`, '11.parallel-readers-safe-no-duplicates');
      const raceActors = readWorldActors(raceLedger).actors;
      if (JSON.stringify(raceActors?.find(a => a.host === 'first')?.meta.roles) !== '["gate"]' ||
          JSON.stringify(raceActors?.find(a => a.host === 'second')?.meta.roles) !== '["test"]' ||
          JSON.stringify(raceActors?.find(a => a.host === 'third')?.meta.roles) !== '["hand"]') {
        return simWorldFailure('parallel migration lost roles', '11.parallel-readers-safe-no-duplicates');
      }
      recordPass('11.parallel-readers-safe-no-duplicates');

      // Ensure every item in the inventory was verified.
      const missingItems = PREDECESSOR_SCOPE_INVENTORY.filter(item => !verified.has(item));
      if (missingItems.length > 0) {
        return simWorldFailure(`unverified predecessor scope items: ${missingItems.join(', ')}`, 'inventory-completeness');
      }
      ctx.recorder.event('predecessor-scope-inventory-complete', { total: PREDECESSOR_SCOPE_INVENTORY.length, verified: verified.size });
      return { ok: true };
    },
  },
];
