// A simulated landing receipt is evidence of the decision path, not a real PR pregate receipt.
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { decideGreenIntake } from '../../../land-graph/train/green-intake.js';
import { resourceStatusView } from '../../../resource-ledger/resource-observation.js';
import { simWorldScenarios as guardian } from './GUARDIAN-HQ-MEMORY-SWAP-ORGAN.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = new Date('2026-12-26T12:00:00.000Z');
const head = 'a'.repeat(40);
const oldHead = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58380-PROOF',
  title: 'Guardian and existing resource status survive the merge; the land tick requires a same-head receipt',
  async run(ctx) {
    const files = ['src/res-policy/patrol-run.ts', 'src/res-policy/patrol.ts', 'src/resource-ledger/resource-observation.ts'];
    for (const file of files) {
      if (/^(?:<{7} |={7}$|>{7} )/m.test(ctx.readProduct(file))) return simWorldFailure(`conflict markers in ${file}`, 'unresolved merge');
    }
    const organ = await guardian[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'guardian') });
    if (!organ.ok) return organ;
    const observations = [
      { event: 'vm-state-observed', at: '2026-12-26T11:59:00.000Z', by: 'res-script', host: 'worker-a', state: 'running' },
      { event: 'hq-memory-observed', at: '2026-12-26T11:59:00.000Z', by: 'guardian', host: 'worker-a', swapUsedPercent: 94,
        swapThresholdPercent: 80, action: 'reclaim', actionRef: 'pid=101', topRss: [], staleProcesses: [] },
    ];
    const status = resourceStatusView({ now, configuredHosts: ['worker-a'], policy: { staleAfterMin: 15 }, events: observations });
    if (status.hosts[0]?.vm.value !== 'running') return simWorldFailure('existing VM state was not retained alongside HQ memory', 'resource status regression');

    const pr: PrInfo = { number: 58380, head, base: 'main', draft: false, state: 'OPEN', title: '[GUARDIAN] HQ memory',
      author: 'HAND-11', files: ['src/res-policy/patrol-run.ts'], headRef: 'capsule/guardian' };
    const receipt = { dir: `/sim/58380-${head.slice(0, 12)}-host`, head, host: 'host', focused: ['guardian.test.ts'], rawDir: '/sim', focusedExit: 0 };
    const landCalls: number[] = [];
    const deps: LandDeps = { stateRoot: join(ctx.universeRoot, 'land'), now: () => now, mode: 'shadow', slots: 4,
      listPrs: async () => [pr], prNow: async n => n === pr.number ? pr : null,
      receipt: (n, h) => n === pr.number && h === head ? receipt : null, olderReceiptHead: () => null,
      focused: () => ({ pass: 15, fail: 0 }), security: () => [], land: async p => { landCalls.push(p.number); return { rc: 0, text: '' }; },
      post: () => {}, record: () => {},
    };
    const ready = await tickLand(deps);
    const decision = ready.decisions.find(d => d.pr === 58380);
    if (decision?.action !== 'land' || landCalls.length !== 0) return simWorldFailure(`same-head decision: ${JSON.stringify(decision)}`, 'landing decision');
    const entry = { pr: 58380, head, receipt: `58380-${head.slice(0, 12)}-host`, at: now.getTime() };
    const intakePr = { head, state: 'OPEN', draft: false, roundCap: false };
    if (decideGreenIntake(entry, intakePr, undefined, {}, 3) !== 'admit'
      || decideGreenIntake({ ...entry, head: oldHead }, intakePr, undefined, {}, 3) !== 'stale-head'
      || decideGreenIntake(entry, { ...intakePr, draft: true }, undefined, {}, 3) !== 'draft') {
      return simWorldFailure('same-head, stale-head and draft admissions differed from admit/stale-head/draft', 'train intake regression');
    }
    const missing = await tickLand({ ...deps, stateRoot: join(ctx.universeRoot, 'missing'), receipt: () => null });
    if (missing.decisions.find(d => d.pr === 58380)?.action === 'land') return simWorldFailure('missing receipt yielded land', 'receipt required');
    ctx.recorder.event('land.repair.proof', { pr: 58380, decision: decision.action, sameHead: 'admit', staleHead: 'stale-head', draft: 'draft' });
    return { ok: true };
  },
}];
