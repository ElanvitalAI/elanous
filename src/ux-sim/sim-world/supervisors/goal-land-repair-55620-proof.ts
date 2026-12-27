import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { changeOwner, loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-55620-PROOF',
  title: 'Case owner handoff survives ledger folding',
  async run(ctx) {
    const policy = loadIncidentPolicy().policy;
    if (!policy) return simWorldFailure('incident policy unavailable', 'policy');
    const io = { stateRoot: join(ctx.universeRoot, 'case-state'), policy };
    const now = new Date('2026-12-22T00:00:00Z');
    raise(io, { key: 'test:one', owner: 'OP', coordinator: 'OP', severity: 'P1', detail: 'repair', by: 'sensor' }, now);
    const result = changeOwner(io, 'test:one', { owner: 'TC', deadlineAt: '2026-12-22T01:00:00Z', by: 'OP', why: 'repair handoff' }, now);
    const read = readIncidents(io)[0];
    if (result?.owner !== 'TC' || read?.owner !== 'TC' || read.meta.holder !== 'TC' || read.meta.deadlineAt !== '2026-12-22T01:00:00.000Z') {
      return simWorldFailure(`handoff readback: ${JSON.stringify(read)}`, 'owner handoff');
    }
    const test = spawnSync('bun', ['test', 'src/kit/case-ledger/fold-linear.test.ts'], { cwd: join(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60000 });
    if (test.status !== 0) return simWorldFailure(`fold test failed: ${test.stderr}`, 'fold agreement');
    const head = 'b'.repeat(40);
    const pr: PrInfo = { number: 55620, head, base: 'main', draft: false, state: 'OPEN', title: 'case owner repair', author: 'fixture', files: ['src/kit/case-ledger/fold-linear.test.ts'] };
    const receipt: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: ['src/kit/case-ledger/fold-linear.test.ts'], focusedExit: 0 };
    const deps: LandDeps = {
      stateRoot: join(ctx.universeRoot, 'landing'), now: () => now, mode: 'live', dry: true, slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, wanted) => number === 55620 && wanted === head ? receipt : null,
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('dry landing attempted'); }, post: () => {}, record: () => {},
    };
    const landing = await tickLand(deps);
    if (landing.error || landing.decisions.length !== 1 || landing.decisions[0]?.head !== head || landing.decisions[0]?.action !== 'land') {
      return simWorldFailure(JSON.stringify(landing), 'landing repaired head');
    }
    ctx.recorder.event('case.fold.agreement', { owner: read.owner, focusedExit: test.status });
    return { ok: true };
  },
}];
