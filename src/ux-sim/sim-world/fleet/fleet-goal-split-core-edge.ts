// Done-when: A big goal-contract@1 cell (core 4 · edges 6 · 8 target files) reaches the conductor write node and comes out as ONE core
//            goal (every core row ⊕ universe ⊕ the first edge) plus one P2 edge cell per user-path edge; the internal edges are dropped.
// Done-when: A small contract cell is written exactly as before — no edge cell, no split event.
// Done-when: When the edge cell door refuses, the core goal still launches and keeps those edges (nothing is lost).
//
// FLEET-GOAL-SPLIT-CORE-EDGE (0.4.13 P0 · 대표 12-13 07:5x «골 자체가 크면 쪼개기 · 코어와 엣지 분리 했나요»). The scene drives the REAL
// conductor nodes (src/kit/fleet-conductor/graph-nodes.ts) with the shipped fleet-conductor.yaml and goal-size.yaml, fake ports only
// for the board · hosts · launch · the cell door, in ctx.universeRoot. Every expectation is a literal.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, nodeRead, nodeRoute, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadGoalSizePolicy, type EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { contractFromDocument, type GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { simCellContract } from './cell-contract.js';

const NOW = new Date('2026-12-13T00:00:00.000Z');

function bigContract(id: string): GoalContract {
  const proof = { kind: 'sim' as const, ref: `fleet/${id}`, status: 'new' as const };
  const core = (n: number) => ({ id: `C${n}`, claim: `${id} core behaviour ${n}`, security4: 'none' as const, proof });
  return {
    contract: 'goal-contract@1',
    sim: { device: 'fleet', status: 'exists' },
    core: [core(1), core(2), core(3), core(4)],
    edges: [
      { id: 'E1', case: 'input outside the done-when keeps today\'s result', expect: 'pinned', proof },
      { id: 'E2', case: '사용자 화면에서 빈 목록이면 안내 한 줄을 보인다', expect: 'fixed', proof },
      { id: 'E3', case: 'the CLI prints one line when the queue is empty', expect: 'fixed', proof },
      { id: 'E4', case: 'ledger rows keep their order after a rename', expect: 'pinned', proof },
      { id: 'E5', case: 'a member who signs in twice sees one session', expect: 'fixed', proof },
      { id: 'E6', case: 'the cache file is rewritten atomically', expect: 'pinned', proof },
    ],
    universe: [{ id: 'U1', universe: 'test', event: `a synthetic event reaches ${id}'s real entry point`, proof }],
  };
}

const FILES = ['src/a/one.ts', 'src/a/two.ts', 'src/b/three.ts', 'src/b/four.ts', 'src/c/five.ts', 'src/c/six.ts', 'src/d/seven.ts', 'src/d/eight.ts'];

interface Trial { placed: string[]; core: string[]; edges: string[]; cells: Array<{ id: string; priority: string; core: string[] }>; events: number }

async function trial(ctx: SimWorldScenarioContext, name: string, item: BoardItem, door: 'take' | 'refuse', rewrite = false): Promise<Trial> {
  const cells: EdgeCell[] = [];
  const launches: string[][] = [];
  const ports: ConductorPorts = {
    boards: () => ['0.4.13'], throughput: () => ({ lands: 0, target: 30 }), boardList: () => [{ ...item }], boardSet: () => true,
    brain: async () => null, hosts: (purpose) => (purpose === 'ta-launch' ? ['hand-a'] : []), accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_h: string, _b: string, goals: readonly BatchGoalRow[]) => { launches.push(goals.map(g => g.id)); return { ok: true, detail: 'launched' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    cellAdd: (cell) => { if (door === 'refuse') return false; cells.push(cell); return 'added'; },
  };
  const d: ConductorDeps = { now: NOW, dir: join(ctx.universeRoot, name), runId: name, policy: loadFleetConductorPolicy(), ports, goalSize: loadGoalSizePolicy() };
  mkdirSync(d.dir, { recursive: true });
  await nodeRead(d); nodeRoute(d); await nodeWrite(d); nodeVerify(d); nodePlace(d);
  if (rewrite) {
    // a re-route (retry · recard) drops the stored text and writes the goal again through the same write node — the board cell
    // still carries the full contract, so the split is planned again from the whole cell
    const { writeFileSync } = await import('node:fs');
    const l = readLedger(d); const row = l.goals[item.id]!;
    row.status = 'routed'; delete row.goal; row.contract = item.contract as GoalContract;
    writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(l));
    await nodeWrite(d);
  }
  const g = readLedger(d).goals[item.id];
  const parsed = contractFromDocument(g?.goal ?? '');
  const c = 'value' in parsed ? parsed.value : null;
  const { readFileSync } = await import('node:fs');
  const events = readFileSync(join(d.dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"core-edge-split"')).length;
  const out: Trial = { placed: launches.flat(), core: c?.core.map(r => r.id) ?? [], edges: c?.edges.map(r => r.id) ?? [],
    cells: cells.map(x => ({ id: x.id, priority: x.priority, core: x.contract.core.map(r => r.claim) })), events };
  ctx.recorder.event('fleet.core-edge-split', { trial: name, ...out });
  return out;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-GOAL-SPLIT-CORE-EDGE',
  title: 'A big contract goal launches as one core goal plus P2 user-path edge cells; a small goal is unchanged',
  async run(ctx) {
    const failures: string[] = [];
    const base = { status: 'yellow', priority: 'P0', owner: 'TC', dispatchKind: 'code' } as const;
    const big: BoardItem = { ...base, id: 'BIG-ONE', title: `BIG-ONE — eight files ${FILES.join(' ')}`, doneCriterion: 'BIG-ONE works', contract: bigContract('BIG-ONE') };
    const a = await trial(ctx, 'big', big, 'take');
    if (!same(a.placed, ['BIG-ONE'])) failures.push(`big: placed ${JSON.stringify(a.placed)} (want the one core goal BIG-ONE)`);
    if (!same(a.core, ['C1', 'C2', 'C3', 'C4'])) failures.push(`big: core rows ${JSON.stringify(a.core)}`);
    if (!same(a.edges, ['E1'])) failures.push(`big: core goal edges ${JSON.stringify(a.edges)} (want E1 only)`);
    if (!same(a.cells.map(x => x.id), ['BIG-ONE-EDGE-E2', 'BIG-ONE-EDGE-E3', 'BIG-ONE-EDGE-E5'])) failures.push(`big: edge cells ${JSON.stringify(a.cells.map(x => x.id))}`);
    if (!a.cells.every(x => x.priority === 'P2')) failures.push(`big: edge cell priorities ${JSON.stringify(a.cells.map(x => x.priority))}`);
    if (!same(a.cells[0]?.core, ['사용자 화면에서 빈 목록이면 안내 한 줄을 보인다'])) failures.push(`big: edge cell core ${JSON.stringify(a.cells[0]?.core)}`);
    if (a.events !== 1) failures.push(`big: core-edge-split events ${a.events}`);

    const small: BoardItem = { ...base, id: 'SMALL-ONE', title: 'SMALL-ONE — src/a/one.ts', doneCriterion: 'SMALL-ONE works', contract: simCellContract('SMALL-ONE') };
    const b = await trial(ctx, 'small', small, 'take');
    if (!same(b.placed, ['SMALL-ONE']) || !same(b.core, ['C1']) || !same(b.edges, ['E1']) || b.cells.length !== 0 || b.events !== 0) {
      failures.push(`small: ${JSON.stringify(b)} (want placed as is · no edge cell · no split event)`);
    }

    const c = await trial(ctx, 'refused', { ...big, id: 'BIG-TWO', title: `BIG-TWO — eight files ${FILES.join(' ')}`, contract: bigContract('BIG-TWO') }, 'refuse');
    if (!same(c.placed, ['BIG-TWO'])) failures.push(`refused: placed ${JSON.stringify(c.placed)}`);
    if (!same(c.edges, ['E1', 'E2', 'E3', 'E5'])) failures.push(`refused: core goal edges ${JSON.stringify(c.edges)} (want the refused user-path edges kept)`);
    if (c.cells.length !== 0 || c.events !== 1) failures.push(`refused: cells ${c.cells.length} · events ${c.events}`);
    // terra r1/r2: five user-path edges · the first write and a rewrite together never ask for more than edge_cells_max (3) cells
    const five: GoalContract = { ...bigContract('BIG-FIVE'), edges: [
      { id: 'E1', case: 'input outside the done-when keeps today\'s result', expect: 'pinned', proof: { kind: 'sim', ref: 'fleet/BIG-FIVE', status: 'new' } },
      ...['the user sees a', 'the user sees b', 'the user sees c', 'the user sees d', 'the user sees e'].map((c, i) => ({ id: `E${i + 2}`, case: c, expect: 'fixed' as const, proof: { kind: 'sim' as const, ref: 'fleet/BIG-FIVE', status: 'new' as const } }))] };
    const r = await trial(ctx, 'rewrite', { ...big, id: 'BIG-FIVE', title: 'BIG-FIVE — one file src/a/one.ts', contract: five }, 'take', true);
    const asked = new Set(r.cells.map(x => x.id));
    if (!same([...asked], ['BIG-FIVE-EDGE-E2', 'BIG-FIVE-EDGE-E3', 'BIG-FIVE-EDGE-E4'])) failures.push(`rewrite: distinct edge cells over two writes ${JSON.stringify([...asked])} (want the same three)`);
    if (!same(r.edges, ['E1'])) failures.push(`rewrite: core goal edges ${JSON.stringify(r.edges)}`);

    // terra r2: a goal big on its target files alone (config/ paths · no allow-listed directory)
    const cfg = Array.from({ length: 7 }, (_, i) => `config/f${i}.yaml`);
    const f = await trial(ctx, 'files', { ...big, id: 'FILES-ONE', title: `FILES-ONE — ${cfg.join(' ')}`,
      contract: { ...simCellContract('FILES-ONE'), edges: [...simCellContract('FILES-ONE').edges, { id: 'E2', case: 'the CLI shows one line', expect: 'fixed', proof: { kind: 'sim', ref: 'fleet/FILES-ONE', status: 'new' } }] } }, 'take');
    if (!same(f.cells.map(x => x.id), ['FILES-ONE-EDGE-E2']) || !same(f.edges, ['E1'])) failures.push(`files: ${JSON.stringify(f)} (want a split on 7 files)`);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
