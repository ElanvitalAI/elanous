// HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-U1 — Ledger roles win once and disappear after tagged role removal
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-U1';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'Ledger roles win once and disappear after tagged role removal',
    async run(ctx) {
      const ledgerPath = join(ctx.universeRoot, 'host-roles-ledger.jsonl');
      const policyFile = join(ctx.universeRoot, 'host-roles-policy.json');
      writeFileSync(ledgerPath, '');
      writeFileSync(policyFile, JSON.stringify({ hosts: { 'role-box': { roles: ['test'] } } }));
      resetResourceFactsCache();

      const registration = writeHost({
        op: 'add', host: 'role-box', by: 'GUARDIAN', reason: 'synthetic role source check',
        roles: ['hand'], addTags: ['role:hand'],
      }, { ledgerPath });
      if (registration.result !== 'applied') return simWorldFailure('ledger registration failed', registration.why);

      const first = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
      const ledgerRoles = first.hosts.find(host => host.host === 'role-box')?.roles;
      const expectedRoles = ['hand'];
      const ledgerWins = JSON.stringify(ledgerRoles) === JSON.stringify(expectedRoles);
      const expectedWarning = 'host roles differ: role-box · ledger=[hand] · policy=[test]';
      const disagreement = first.warnings.filter(warning => warning === expectedWarning);
      const reportedOnceWithBothValues = disagreement.length === 1 && disagreement[0] === expectedWarning;
      ctx.recorder.event('done-when.ledger-wins', { ledgerWins, expectedRoles, actualRoles: ledgerRoles });
      ctx.recorder.event('done-when.disagreement-once', { reportedOnceWithBothValues, warning: disagreement[0] ?? null });
      if (!ledgerWins) return simWorldFailure('ledger roles did not win', JSON.stringify(ledgerRoles));
      if (!reportedOnceWithBothValues) return simWorldFailure('role disagreement was not reported once with both values', JSON.stringify(first.warnings));

      const removal = writeHost({
        op: 'tag', host: 'role-box', by: 'GUARDIAN', reason: 'synthetic role removal', removeTags: ['role:hand'],
      }, { ledgerPath });
      if (removal.result !== 'applied') return simWorldFailure('role removal failed', removal.why);
      resetResourceFactsCache();
      const next = resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false });
      const nextRoles = next.hosts.find(host => host.host === 'role-box')?.roles;
      const freshReadSeesRemoval = JSON.stringify(nextRoles) === JSON.stringify([]);
      ctx.recorder.event('done-when.fresh-removal', { freshReadSeesRemoval, actualRoles: nextRoles });
      if (!freshReadSeesRemoval) return simWorldFailure('fresh read retained the removed role', JSON.stringify(nextRoles));
      return { ok: true };
    },
  },
];
