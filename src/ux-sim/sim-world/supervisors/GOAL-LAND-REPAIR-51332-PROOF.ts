import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as findingScenarios } from './repair-goal-full-findings.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51332-PROOF',
  title: 'PR 51332 retains complete findings and lands only with a same-head green receipt',
  async run(ctx) {
    const findings = findingScenarios.find(s => s.id === 'REPAIR-GOAL-FULL-FINDINGS');
    if (!findings) return simWorldFailure('missing scenario', 'Finding preservation scene is missing');
    const findingsRoot = join(ctx.universeRoot, 'findings');
    mkdirSync(findingsRoot, { recursive: true });
    const result = await findings.run({ ...ctx, universeRoot: findingsRoot });
    if (!result.ok) return result;

    const oldHead = 'ca03b11d587e323865431b5d1d8dda0c0ba66138';
    const repairedHead = '645333edf6e138f30fdc38a83dc3a49321000623';
    const pr: PrInfo = { number: 51332, head: repairedHead, base: 'main', draft: false, state: 'OPEN', title: 'repair findings', author: 'fixture', files: ['src/land-graph/review-finding-triage.ts'] };
    const green: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: repairedHead, host: 'fixture', focused: ['src/land-graph/review-finding-triage.test.ts'], focusedExit: 0 };
    const attempts: string[] = [];
    for (const [name, receipt] of [['missing', null], ['stale', { ...green, head: oldHead }], ['failed', { ...green, focusedExit: 1 }], ['green', green]] as const) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const tick = await tickLand({
        stateRoot, now: () => new Date('2026-12-26T08:00:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => null,
        focused: r => r.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [], land: async () => { attempts.push(name); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      });
      if (tick.error) return simWorldFailure(tick.error, `${name} tick failed`);
    }
    if (attempts.join(',') !== 'green') return simWorldFailure(JSON.stringify(attempts), 'Only a same-head green receipt may land');
    ctx.recorder.event('land.repair.51332.proof', { pr: 51332, attempts });
    return { ok: true };
  },
}];
