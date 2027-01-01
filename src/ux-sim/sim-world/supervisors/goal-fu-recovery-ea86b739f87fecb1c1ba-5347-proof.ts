import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';
import { simWorldScenarios as existing } from './REPAIR-NEEDS-NO-LOGIN-SERVER.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-EA86B739F87FECB1C1BA-5347-PROOF',
  title: 'A waiting foreign-branch repair can use a login-free seat',
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(join(ctx.universeRoot, 'state-root'));
    try {
      const w = await world(join(ctx.universeRoot, 'waiting'), { 42: { branch: 'seat/feature' } });
      const ports = w.deps().ports;
      ports.githubLogin = () => false;
      ports.headTimes = heads => new Map(heads.map(head => [head, Date.parse('2026-12-20T00:00:00Z')]));
      ports.branchWork = () => null;
      const ledgerPath = join(w.deps().dir, 'ledger.json');
      const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
      ledger.goals['LAND-REPAIR-42'].wait = { code: 'repair-refused', why: 'only a server with a GitHub login may repair it: another seat owns the branch' };
      writeFileSync(ledgerPath, JSON.stringify(ledger));
      const head = w.tip('seat/feature');
      const first = w.placed(), second = w.placed();
      const observed = { first: first.length, kind: first[0]?.kind, pr: first[0]?.goals[0]?.gatewayRepair?.pr,
        branch: first[0]?.goals[0]?.gatewayRepair?.branch, idle: first[0]?.goals[0]?.gatewayRepair?.idle, second: second.length, unchanged: w.tip('seat/feature') === head };
      ctx.recorder.event('repair-refused-recovery', observed);
      if (observed.first !== 1 || observed.kind !== 'subagent' || observed.pr !== 42 ||
          observed.branch !== 'seat/feature' || observed.idle !== true ||
          observed.second !== 0 || observed.unchanged !== true)
        return simWorldFailure(`waiting foreign repair did not start once: ${JSON.stringify(observed)}`, JSON.stringify(observed));
      const regression = existing.find(scene => scene.id === 'REPAIR-NEEDS-NO-LOGIN-SERVER');
      if (!regression) return simWorldFailure('continuation regression scene missing');
      const result = await regression.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'continuation') });
      if (!result.ok) return simWorldFailure('foreign repair continuation regression', result.diff);
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
