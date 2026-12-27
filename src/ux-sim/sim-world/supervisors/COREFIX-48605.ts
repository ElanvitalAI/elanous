import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, readLedger, type LandDeps } from '../../../land-graph/land-graph.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function runCase(ctx: SimWorldScenarioContext, kind: 'mixed' | 'untagged' | 'own') {
  const stateRoot = join(ctx.universeRoot, `corefix-${ctx.seed}-${kind}`);
  mkdirSync(stateRoot, { recursive: true });
  const org = join(stateRoot, 'org.yaml');
  writeFileSync(org, 'org:\n  duties:\n    landing: OP\n');
  const incident = loadIncidentPolicy();
  const policy = loadRepairPolicy();
  if (!policy || !incident) return 'policies unavailable';
  const pr = { number: 48605, head: 'a'.repeat(40), base: 'main', headRef: 'change/test', draft: false,
    state: 'OPEN' as const, title: 'Update expectations', author: '', files: ['a.ts', 'b.ts'], body: '' };
  const now = new Date('2026-12-19T02:30:00Z');
  let command = 0, freshChecks = 0, repaired = 0;
  const why = kind === 'own' ? 'a.ts←123456789a (own)' : kind === 'mixed'
    ? 'a.ts←123456789a (own), b.ts←123456789b (not own)' : 'a.ts←123456789a, b.ts←123456789b';
  const deps: LandDeps = {
    stateRoot, now: () => now, mode: 'live', slots: 1, incident, org: { path: org },
    listPrs: async () => [{ ...pr }], prNow: async () => ({ ...pr }),
    receipt: () => ({ dir: stateRoot, rawDir: stateRoot, head: pr.head, host: 'sim', focused: ['a.ts'] }),
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    smartMerge: { mergedHeads: () => [], mergedBaseHead: () => null },
    finisher: { alive: () => false, launchPregate: () => { throw new Error('unexpected pregate'); }, refresh: () => ({ result: 'merged', newHead: 'b'.repeat(40) }) },
    staleRevert: (_p, fresh) => {
      if (!command) return { ok: true };
      if (fresh && ++freshChecks === 1) throw new Error('guard unavailable');
      return { ok: false, why };
    },
    post: () => {}, record: () => {},
    land: async () => { command++; return { rc: 11, text: `REFUSE stale-base-revert: landing would remove recent main content\n  - a.ts: 2 lines from 123456789a policy\n  - b.ts: 2 lines from 123456789b policy\nSTOP stale-base-revert rc=1` }; },
  };
  await tickLand(deps);
  const stored = readLedger(stateRoot).some(r => r.cls === 'stale-base-revert' && r.why?.includes('ownership unmeasured'));
  const repair = () => repairRun({ stateRoot, now, policy, incident, prs: [pr], behind: () => policy.staleBehind,
    repair: t => { repaired++; return { pr: t.pr, head: t.head, result: 'up-to-date', why: 'fixture' }; }, post: () => {} });
  await repair();
  const beforeRemeasure = repaired;
  await tickLand(deps);
  await repair();
  const expected = kind === 'own' ? 0 : 1;
  const failures = [];
  if (command !== 1 || !stored || beforeRemeasure !== 0) failures.push(`expected command=1 uncertainty=true repairs before remeasurement=0, observed command=${command} uncertainty=${stored} repairs=${beforeRemeasure}`);
  if (freshChecks < 2 || repaired !== expected) failures.push(`expected fresh checks>=2 and repairs=${expected}, observed fresh checks=${freshChecks} repairs=${repaired}`);
  return failures.join('; ');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48605', title: 'Retry uncertain ownership before deciding repair',
  async run(ctx) {
    const results = await Promise.all((['mixed', 'untagged', 'own'] as const).map(kind => runCase(ctx, kind)));
    const failures = results.flatMap((result, i) => result ? [`${['mixed', 'untagged', 'own'][i]}: ${result}`] : []);
    const errors = failures.length ? ['C1', 'E1', 'U1'].map(part => `${part}: ${failures.join('; ')}`) : [];
    return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
  },
}];
