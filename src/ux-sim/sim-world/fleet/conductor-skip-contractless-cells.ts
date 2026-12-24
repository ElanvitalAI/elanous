import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeRoute, nodeVerify, nodeWrite, readLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONDUCTOR-SKIP-CONTRACTLESS-CELLS',
  title: '계약 없는 칸은 건너뛰고 계약이 있는 칸과 수리 칸을 검증한다',
  async run(ctx) {
    const live = loadFleetConductorPolicy();
    // room for two goals only: a skipped cell that spent a slot would push the ready one out
    const policy = { ...live, placement: { ...live.placement, batchGoalsUnmeasured: 2 } };
    const version = '0.4.13';
    const repair = 'LAND-REPAIR-123';
    const ready = 'CODE-READY';
    const contract = simCellContract(ready);
    const cell = (id: string, candidateContract?: unknown) => ({
      id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'The cell works', dispatchKind: 'code', contract: candidateContract,
    });
    const board = [cell('CODE-MISSING'), cell('CODE-INCOMPLETE', { contract: contract.contract, core: contract.core }),
      cell(repair), cell(ready, contract)];
    const d: ConductorDeps = {
      dir: join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'),
      now: new Date('2026-12-12T05:00:00Z'), policy, runId: 'sim-skip-contractless-cells',
      ports: {
        boards: () => [version], boardList: () => board, boardSet: () => true,
        throughput: () => ({ lands: 0, target: 2 }), hosts: () => ['sim-host'], brain: async () => null,
        accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: true, detail: 'sim' }), readBatch: () => null,
        pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
        prView: () => null, prReady: () => false, mail: () => false,
      },
    };
    mkdirSync(d.dir, { recursive: true });
    await nodeRead(d);
    const snapshot = JSON.parse(readFileSync(join(d.dir, 'candidates.json'), 'utf8'));
    nodeRoute(d);
    await nodeWrite(d);
    nodeVerify(d);
    const goals = readLedger(d).goals;
    const parsed = contractFromDocument(goals[repair]?.goal ?? '');
    const got = {
      want: snapshot.capacity.want,
      candidates: snapshot.candidates.map((c: { id: string }) => c.id),
      skipped: snapshot.skipped?.['Skipped (missing contract)'] ?? 0,
      ledger: Object.entries(goals).map(([id, goal]) => [id, goal.status]),
      repairProof: 'value' in parsed ? parsed.value.core[0]?.proof.ref : null,
      rejected: readFileSync(join(d.dir, 'events.jsonl'), 'utf8').split('\n').filter(line => line.includes('"kind":"goal-rejected"')).length,
    };
    const expected = {
      want: 2, candidates: [repair, ready], skipped: 2, ledger: [[repair, 'verified'], [ready, 'verified']],
      repairProof: 'supervisors/GOAL-LAND-REPAIR-123-PROOF', rejected: 0,
    };
    ctx.recorder.event('conductor.skip-contractless-cells', got);
    return JSON.stringify(got) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, reason: 'candidate admission or repair template differed', diff: `expected ${JSON.stringify(expected)} got ${JSON.stringify(got)}` };
  },
}];
