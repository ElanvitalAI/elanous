// Contract proof is the shared scene reference for goal generation and post-merge evidence.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evidenceDone, writeGoal } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SCENE-REF-FROM-CONTRACT',
  title: 'Contract scene names govern goal and evidence',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'board');
    mkdirSync(dir, { recursive: true });
    const contract = simCellContract('SIDETAB-READ-VISIBLE-ROWS');
    contract.core[0]!.proof.ref = 'desktop/SIDETAB-READ-VISIBLE-ROWS';
    writeFileSync(join(dir, 'contract.json'), JSON.stringify(contract));
    const boardContract = JSON.parse(readFileSync(join(dir, 'contract.json'), 'utf8')) as typeof contract;
    const policy = loadFleetConductorPolicy();
    const candidate = { id: 'SIDETAB-READ-VISIBLE-ROWS', version: '0.4.25', priority: 'P2', title: 'Visible rows', done: 'Rows are visible', kind: 'implement', world: 'ops', contract: boardContract };
    const goal = writeGoal(candidate, 'Make rows visible.', policy);
    const evidence = evidenceDone('Rows are visible', candidate.id, candidate.world, 17, policy, boardContract);
    const fallback = writeGoal({ ...candidate, contract: undefined }, 'Make rows visible.', policy);
    const invalid = structuredClone(boardContract);
    invalid.core[0]!.proof.ref = '../invalid';
    const nonSim = structuredClone(boardContract);
    nonSim.core[0]!.proof.kind = 'test';
    const checks = [
      { ok: goal.includes('sim new desktop/SIDETAB-READ-VISIBLE-ROWS --title') && goal.includes('sim run desktop/SIDETAB-READ-VISIBLE-ROWS --cell SIDETAB-READ-VISIBLE-ROWS'), reason: 'goal does not use contract scene' },
      { ok: evidence === 'Rows are visible · 완료 증거 명령: eln sim run desktop/SIDETAB-READ-VISIBLE-ROWS --cell SIDETAB-READ-VISIBLE-ROWS (sim 장면 PR #17 · 착지 뒤 유효)', reason: 'evidence does not use contract scene' },
      { ok: fallback.includes('sim new ops/SIDETAB-READ-VISIBLE-ROWS --title') && evidenceDone('Rows are visible', candidate.id, candidate.world, 17, policy) === 'Rows are visible · 완료 증거 명령: eln sim run ops/SIDETAB-READ-VISIBLE-ROWS --cell SIDETAB-READ-VISIBLE-ROWS (sim 장면 PR #17 · 착지 뒤 유효)', reason: 'missing contract fallback changed' },
      { ok: writeGoal({ ...candidate, contract: invalid }, 'Make rows visible.', policy).includes('sim new ops/SIDETAB-READ-VISIBLE-ROWS --title') && evidenceDone('Rows are visible', candidate.id, candidate.world, 17, policy, invalid) === 'Rows are visible · 완료 증거 명령: eln sim run ops/SIDETAB-READ-VISIBLE-ROWS --cell SIDETAB-READ-VISIBLE-ROWS (sim 장면 PR #17 · 착지 뒤 유효)', reason: 'invalid scene reference did not fall back' },
      { ok: writeGoal({ ...candidate, contract: nonSim }, 'Make rows visible.', policy).includes('sim new ops/SIDETAB-READ-VISIBLE-ROWS --title') && evidenceDone('Rows are visible', candidate.id, candidate.world, 17, policy, nonSim) === 'Rows are visible · 완료 증거 명령: eln sim run ops/SIDETAB-READ-VISIBLE-ROWS --cell SIDETAB-READ-VISIBLE-ROWS (sim 장면 PR #17 · 착지 뒤 유효)', reason: 'non-sim proof did not fall back' },
    ];
    for (const check of checks) ctx.recorder.event('conductor.check', check);
    const failed = checks.filter(c => !c.ok);
    return failed.length ? { ok: false, reason: failed.map(c => c.reason).join('; '), diff: `goal and evidence: ${JSON.stringify({ goal, evidence })}` } : { ok: true };
  },
}];
