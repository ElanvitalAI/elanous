// RELAY-LAST-ANSWER-IN-REASON (P0 · 12-22).
// S: «no-commit-after-2-nudges» was the fleet's top failure (4 of 16 in an hour) and said nothing: the brain's last answer was dropped.
// Q: does the answer reach the fleet ledger with its secrets removed, does «split it / its prerequisite is not on main» become
//    needs-decompose, and does an answer that only MENTIONS a failure word still leave the class alone?
// REAL path: the mission worker ⊕ the relay loop ⊕ the mission store ⊕ nodeHarvest ⊕ nodeAutopsy. Fake: the relay's brain.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { runMission } from './fleet-relay-mission-yield.js';

const id = 'RELAY-LAST-ANSWER-IN-REASON';
const token = `sk-ant-api03-${'q'.repeat(40)}`;
const cases = [
  { name: 'split', answer: `This needs to be split: the ledger and the view.\nI used ${token} to check. ${'detail '.repeat(120)}`, cls: 'child-needs-decompose', status: 'verified', says: 'needs to be split' },
  { name: 'dash', answer: 'needs-decompose — the lease contract and the worktree owner are two changes.', cls: 'child-needs-decompose', status: 'verified', says: 'the lease contract' },
  { name: 'prerequisite', answer: '선행 칸 OFFICE-FANOUT-JOB 이 main 에 아직 없습니다. 변경하지 않았습니다.', cls: 'child-needs-decompose', status: 'verified', says: 'OFFICE-FANOUT-JOB' },
  { name: 'decision', answer: 'The policy names no limit, so I changed nothing.\nCHILD_RESULT CELL-A pr=none needs-decision how long may a held cap live? · owner TC', cls: 'child-needs-decision', status: 'card', says: 'names no limit' },
  // failure words of other classes (in progress · blocked · ENOSPC · tests failed) inside the quoted answer
  { name: 'words', answer: 'Work is in progress. The old test failed and I am blocked by ENOSPC in a log I read.', cls: 'relay-nothing-to-ship', status: 'verified', says: 'in progress' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A relay mission that ends without a commit leaves the brain’s reason in the fleet ledger',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    for (const c of cases) {
      const mission = await runMission(join(ctx.universeRoot, c.name), 'stuck', c.answer);
      const dir = join(ctx.universeRoot, c.name, 'conductor');
      mkdirSync(dir, { recursive: true });
      const at = '2026-12-22T01:00:00Z';
      const goal = { id: 'CELL-A', version: '0.4.24', priority: 'P0', kind: 'implement', world: 'fleet', title: 'Cell A', done: 'It works.', route: 'goal', why: '',
        at, status: 'placed', attempts: 0, triedHosts: [], goal: 'goal text', batch: 'b1', host: 'sim-spot' };
      const batch = { id: 'b1', host: 'sim-spot', at, goals: ['CELL-A'], state: 'placed', executionPath: 'mission', missionId: mission.missionId };
      writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals: { 'CELL-A': goal }, batches: { b1: batch }, pregates: {} }));
      const ports = { hosts: () => ['sim-spot'], readMission: () => ({ status: 'failed', id: mission.missionId, summary: mission.error ?? '' }) };
      const deps: ConductorDeps = { dir, policy, ports: ports as unknown as ConductorPorts, now: new Date('2026-12-22T01:05:00Z'), runId: 'sim' };
      await nodeHarvest(deps);
      nodeAutopsy(deps);
      const ledger: Ledger = readLedger(deps);
      const row = ledger.batches.b1?.outcomes?.[0];
      const after = ledger.goals['CELL-A'];
      const answer = row?.reason.split('[last-answer] ')[1] ?? '';
      const seen = { name: c.name, row, cls: after?.cls, status: after?.status, splitTried: !!after?.splitTried };
      ctx.recorder.event('fleet.relay-last-answer', seen);
      if (!row?.reason.includes('no-commit-after-') || !answer.includes(c.says)) return simWorldFailure(JSON.stringify(seen), 'the reason keeps the failure and the answer');
      if ([...answer].length > 500 || JSON.stringify(ledger).includes('qqqqqqqq')) return simWorldFailure(JSON.stringify(seen), 'at most 500 characters and no secret');
      if (!after?.summary?.includes('no-commit-after-')) return simWorldFailure(JSON.stringify(after?.summary), 'the goal row keeps the failure word beside the answer');
      if (row.failureClass !== c.cls || after.cls !== c.cls || after.status !== c.status || !!after.splitTried !== (c.cls === 'child-needs-decompose'))
        return simWorldFailure(JSON.stringify(seen), `class ${c.cls}`);
    }
    return { ok: true };
  },
}];
