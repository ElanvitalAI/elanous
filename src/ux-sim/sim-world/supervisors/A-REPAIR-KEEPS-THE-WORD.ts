// A-REPAIR-KEEPS-THE-WORD. S: a goal that touches permissions failed. C (12-31): the failure record made three repairs and five pieces from it, all «none», so
// they were built and could be signed as ordinary work. The real failure record, the real inbox sweep, the real captain's round, goal queue and split; only the
// brains and the state of the pull requests are made up. The record of an ordinary goal beside it stays ordinary.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainRound, type CaptainPorts } from '../../../kit/failure-inbox/captain.js';
import { failures, promoteRepeatFailures, recordFleetOutcome, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { packGoals } from '../../../kit/fleet-conductor/goal-text-store.js';
import { takeGoalQueue } from '../../../kit/fleet-conductor/goal-queue.js';
import { readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock, contractFromGoal, type GoalContract } from '../../../kit/goal-contract/index.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-31T06:00:00.000Z'), WALL = 'the closed process of a studio is missing', LIST = 'the list of a page is empty';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-REPAIR-KEEPS-THE-WORD', title: 'A repair of a failed goal about permissions is about permissions too',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, `word-${ctx.seed}`), dir = join(root, 'loop-agents', 'fleet-conductor');
      for (const d of [dir, join(root, 'land-graph'), join(root, 'loop-agents', 'judge-butler')]) mkdirSync(d, { recursive: true });
      const set = await setOpsValue({ key: 'fleet-conductor.yaml#board.cause_first.on', value: true, by: 'TC', why: 'Synthetic switch' }, { stateRoot: root });
      assert.ok(set.ok, JSON.stringify(set));
      const goals: Record<string, GoalRow> = {};
      const goal = (id: string, word?: string) => {
        const base = simCellContract(id), contract = word ? { ...base, core: base.core.map(r => ({ ...r, security4: word })) } as GoalContract : base;
        goals[id] = { id, title: id, done: 'done', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'failed', at: new Date(T0).toISOString(), attempts: 1, triedHosts: [],
          goal: `${id}\n\nTask: x\n\n${contractDocumentBlock(contract)}\n` } as unknown as GoalRow;
      };
      const fail = (line: string, id: string, i: number, fleetTotal = 10) => recordFleetOutcome(line, { kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: `fleet:${line}`, evidence: `${line}: batch ${i}`, fleetTotal },
        root, T0 + i, JSON.stringify([`b${i}`, id]), { git: () => ({ status: 1, stdout: '' }) } as never);
      for (let i = 0; i < 6; i++) { goal(`WALL-${i}`, i === 4 ? 'exec-approval' : undefined); goal(`LIST-${i}`); fail(WALL, `WALL-${i}`, i); fail(LIST, `LIST-${i}`, i); }
      // one failure each that is too rare for the captain: the inbox makes its repair itself
      fail(`${WALL} once`, 'WALL-4', 7, 1000); fail(`${LIST} once`, 'LIST-4', 7, 1000);
      // the text of a goal that ended stands in a file of its own, as at headquarters
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: packGoals(dir, goals), batches: {}, pregates: {} }));

      const cells = new Map<string, GoalContract>();
      for (let i = 1; i <= 3; i++) await sweepFailures(root, T0 + 60_000 * i, { brain: async () => 'P0 medium STRUCTURAL', register: (_v, cell) => { cells.set(cell.id, cell.contract as GoalContract); } });
      const rowOf = (line: string) => failures(root).find(r => r.line === line)!;
      const cellWord = (line: string) => cells.get(`FU-RECOVERY-${rowOf(`${line} once`).id}`)?.core[0]?.security4;
      ctx.recorder.event('repair of the record', { wall: cellWord(WALL), list: cellWord(LIST) });

      promoteRepeatFailures(root, T0 + 300_000, () => {});
      const ports: CaptainPorts = {
        async ask(who, _system, user) {
          if (who === 'captain') return JSON.stringify({ groups: user.split('\n').map(l => JSON.parse(l) as { id: string; message: string }).map(c => ({ cause: c.message, cases: [c.id] })) });
          if (who === 'checker') return '{"confirmed":true,"reason":"line 3 shows it"}';
          const wall = user.includes(WALL);
          return JSON.stringify({ verdict: 'defect', cause: wall ? 'src/wall.ts:3 opens it in the host' : 'src/list.ts:9 drops the rows', files: [wall ? 'src/wall.ts' : 'src/list.ts'], test: wall ? 'src/wall.test.ts' : 'src/list.test.ts', goal: 'It works again' });
        },
        read: () => '', onMain: () => true, landedWith: () => false, landedSince: () => false, records: () => [], prState: () => 'OPEN', addCell: () => {}, cellDone: () => false, clock: () => T0 + 600_000,
      };
      const round = await captainRound(root, ports, T0 + 600_000), l = readLedger({ dir });
      takeGoalQueue(dir, l.goals as never, 100);
      const sent = (line: string) => { const id = rowOf(line).captain?.goal; const g = id ? l.goals[id] : undefined, c = g && contractFromGoal(g as never); return c && 'value' in c ? { id: id!, contract: c.value } : undefined; };
      const wall = sent(WALL), list = sent(LIST);
      ctx.recorder.event('repair of the captain', { round, wall: wall?.contract.core[0]?.security4, list: list?.contract.core[0]?.security4 });
      assert.deepEqual([cellWord(WALL), wall?.contract.core[0]?.security4], ['exec-approval', 'exec-approval'], 'both repairs of a guarded goal carry its word');
      assert.deepEqual([cellWord(LIST), list?.contract.core[0]?.security4], ['none', 'none'], 'the repairs of ordinary goals stay ordinary');
      return { ok: true };
    } catch (e) { return { ok: false, diff: e instanceof Error ? e.message : String(e) }; }
  },
}];
