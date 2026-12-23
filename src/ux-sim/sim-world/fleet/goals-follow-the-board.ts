// GOALS-FOLLOW-THE-BOARD. S: at 04:00 the cut moves the unfinished cells to the next board. C: a goal kept the board it was written for, so 260
// waiting goals would have stood behind every new one, with their evidence sent to a board without the cell. A: a goal takes the board its
// cell is on, in the round that reads it.
// Observation: the `goals-follow-board` event. Decision: the first board that lists the cell. Recovery: read again every round.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy, nodeRead, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOALS-FOLLOW-THE-BOARD', title: 'After the cut a waiting goal stands on the board of its cell, and other goals are left alone',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T19:05:00.000Z');
    const goal = (id: string, version: string, status = 'verified', more = {}): GoalRow => ({ id, title: id, done: '', version, kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status,
      at: '2026-12-23T10:00:00.000Z', attempts: 1, triedHosts: ['host-1'], goal: `Implement ${id}\n\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify(simCellContract(id))}\n\`\`\``, isolationTags: ['verb:make'], ...more }) as unknown as GoalRow;
    const rows = [goal('WAITS', '0.4.25'), goal('RUNS', '0.4.25', 'placed', { host: 'host-1', batch: 'b1' }), goal('BOTH-BOARDS', '0.4.25'), goal('ASKED-BY-A-PERSON', 'elan'), goal('NO-CELL', '0.4.25')];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(rows.map(g => [g.id, g])), pregates: {},
      batches: { b1: { id: 'b1', goals: ['RUNS'], host: 'host-1', state: 'placed', at: now.toISOString(), dir: '/synthetic' } } }));
    const cell = (id: string): BoardItem => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, dispatchKind: 'code', contract: simCellContract(id) });
    const boards: Record<string, BoardItem[]> = { '0.4.26': ['WAITS', 'RUNS', 'BOTH-BOARDS', 'ASKED-BY-A-PERSON'].map(cell), '0.4.27': [cell('BOTH-BOARDS')] };
    const ports = { hosts: () => [], boards: () => Object.keys(boards), boardList: (v: string) => boards[v]!, roster: () => ['WAITS'], throughput: () => ({ lands: 0, target: 30 }),
      readBatch: () => null, mergedOnMain: () => false } as unknown as ConductorPorts;
    await nodeRead({ dir, runId: 'after-the-cut', now, ports, policy: loadFleetConductorPolicy(undefined, ctx.universeRoot) } as ConductorDeps);
    const l = readLedger({ dir }), seen = rows.map(g => `${g.id}:${l.goals[g.id]?.version}:${l.goals[g.id]?.status}:${l.goals[g.id]?.attempts}`);
    ctx.recorder.event('goals.boards', { seen });
    const want = ['WAITS:0.4.26:verified:1', 'RUNS:0.4.26:placed:1', 'BOTH-BOARDS:0.4.26:verified:1', 'ASKED-BY-A-PERSON:elan:verified:1', 'NO-CELL:0.4.25:verified:1'];
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a goal is not on the board of its cell', diff: JSON.stringify({ seen, want }) };
  },
}];
