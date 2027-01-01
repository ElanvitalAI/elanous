// SPLIT-PIECE-GETS-ITS-TEST (12-30). S: a goal that is too big is split, and each piece names the files it changes and a scene.
// C: the launch check wants a test file and did not count a scene, so 27 of 99 pieces were stopped before any server had them. Nobody was told, and
//    the pieces that needed them waited for ever. Q: how does a piece go out, and who hears of one that does not?
// A: scenes only is enough (the gate runs the scene itself); product files get a test named in the goal; a stopped piece opens one record.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { batchGoalFromRow, loadFleetConductorPolicy, nodeCards, nodeRead, nodeRoute, nodeVerify, nodeWrite, readLedger, reviveCardedGoal, tellStoppedPieces, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { cellContractOf, type BoardItem } from '../../../kit/fleet-conductor/index.js';
import { subcellContractFor } from '../../../worker/fleet-decompose-plan.js';
import { preflightBatchGoal } from '../../../worker/fleet-batch-preflight.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { simCellContract } from './cell-contract.js';

const NOW = new Date('2026-12-30T09:00:00.000Z');
const SCENE = ['src/ux-sim/sim-world/fleet/part-scene.ts', 'src/ux-sim/worlds/packs/fleet/part-scene.yaml', 'src/ux-sim/worlds/expect/fleet/part-scene.json'];
/** The two lines that every goal of ours ends with. */
const ends = (id: string) => `Trailer: Co-authored-by: fleet-batch <fleet-batch@elanous.local>\nLast line: CHILD_RESULT ${id} pr=<number> head=<sha>`;
/** A piece as the splitter leaves it on the board. */
const piece = (id: string, files: readonly string[], said = `${id} does its part`, predecessors: readonly string[] = []): BoardItem => ({ id, title: said, status: 'yellow', priority: 'P0', owner: 'TC', dispatchKind: 'code',
  doneCriterion: said, contract: simCellContract(id), source: 'parent:BIG (FLEET-GOAL-AUTO-DECOMPOSE)', body: `Split files: ${JSON.stringify(files)}\n${id}: ${said}\nFiles: ${files.join(', ')}\n${ends(id)}`, predecessors: [...predecessors] } as BoardItem);

function world(ctx: SimWorldScenarioContext, name: string, board: BoardItem[]) {
  const mails: string[] = [];
  const ports = { boards: () => ['0.5.1'], throughput: () => ({ lands: 0, target: 30 }), boardList: () => board, boardSet: () => true, brain: async () => null, hosts: (purpose: string) => (purpose === 'ta-launch' ? ['hand-a'] : []), accountPin: () => ({ account: null, why: 'sim' }),
    mail: (key: string) => { mails.push(key); return true; } } as unknown as ConductorPorts;
  const d: ConductorDeps = { now: NOW, dir: join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor'), runId: name, policy: loadFleetConductorPolicy(), ports };
  mkdirSync(d.dir, { recursive: true });
  const row = (id: string) => readLedger(d).goals[id];
  return { d, mails, row, events: () => readFileSync(join(d.dir, 'events.jsonl'), 'utf8'),
    write: async () => { await nodeWrite(d); nodeVerify(d); },
    /** What the launch check says to the goal as it is sent, or null. */
    check: (id: string) => { const g = row(id); return g?.goal ? preflightBatchGoal(batchGoalFromRow(g, g.goal, null), process.cwd(), NOW).error : `not written: ${g?.status} ${g?.why}`; } };
}

const goesOut: SimWorldScenario = {
  id: 'SPLIT-PIECE-GETS-ITS-TEST',
  title: 'A piece of scenes only goes out as it is; a piece with product files is given a test file and is asked to write it',
  async run(ctx) {
    const w = world(ctx, 'out', [piece('BIG-1', SCENE), piece('BIG-2', ['src/land-graph/part.ts', ...SCENE]), piece('BIG-3', ['apps/pwa/src/lib/part.tsx', ...SCENE], 'scenes only, it says'),
      piece('BIG-4', ['src/ux-sim/simkit/part.ts', ...SCENE]), piece('BIG-5', ['src/land-graph/part.ts', 'src/land-graph/part.test.ts'])]);
    await nodeRead(w.d); nodeRoute(w.d); await w.write();
    const got = Object.fromEntries([1, 2, 3, 4, 5].map(n => {
      const g = w.row(`BIG-${n}`);
      return [n, [w.check(`BIG-${n}`), (g?.files ?? []).filter(f => /\.test\./u.test(f)).join(), /^Write a real test in that file: it imports (\S+),/mu.exec(g?.goal ?? '')?.[1] ?? '']];
    }));
    const want = { 1: [null, '', ''], 2: [null, 'src/land-graph/part.test.ts', 'src/land-graph/part.ts'], 3: [null, 'apps/pwa/src/lib/part.test.tsx', 'apps/pwa/src/lib/part.tsx'],
      4: [null, 'src/ux-sim/simkit/part.test.ts', 'src/ux-sim/simkit/part.ts'], 5: [null, 'src/land-graph/part.test.ts', ''] };
    ctx.recorder.event('split.pieces', { got, events: w.events().slice(0, 1200) });
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a piece is stopped, or is not asked for its test', diff: JSON.stringify({ got, want }) };
  },
};

const LINT = 'goal lint (test-file): code goal declares no *.test.* file — the land train refuses it «no-focused-stage»; add the test file(s) to newFiles/files (code: src/land-graph/part.ts)';
const told: SimWorldScenario = {
  id: 'STOPPED-PIECE-IS-TOLD',
  title: 'A piece that is stopped before any server had it opens one record with its parent, the reason and the pieces that wait; revived, it goes out',
  async run(ctx) {
    const files = ['src/land-graph/part.ts', ...SCENE], board = [piece('BIG-1', files), piece('BIG-2', SCENE, 'two', ['BIG-1']), piece('BIG-3', SCENE, 'three', ['BIG-2']), piece('BIG-4', SCENE, 'four')];
    const w = world(ctx, 'told', board), root = join(ctx.universeRoot, 'told');
    const goal = (id: string, more: Partial<GoalRow>): GoalRow => ({ id, version: '0.5.1', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: id, route: 'goal', why: LINT, summary: LINT, cls: 'goal-lint', status: 'card', attempts: 0,
      at: NOW.toISOString(), progressAt: NOW.toISOString(), triedHosts: [], reauthors: 1, files, goal: 'Task', contract: simCellContract(id), split: { parent: 'BIG', files, text: `${id} does its part\n${ends(id)}` }, ...more });
    const seed = (goals: GoalRow[]) => writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
    const cards = async () => { nodeCards(w.d); await tellStoppedPieces(w.d); };
    const plain = goal('PLAIN', {}); delete (plain as { split?: unknown }).split;
    seed([goal('BIG-1', {}), plain]);
    await cards();
    const rows = () => failures(root).filter(r => r.closed === undefined);
    const first = rows();
    // Stopped again in the same words, and once more after its ledger mark is gone (a cut before the save).
    await cards();
    seed([goal('BIG-1', {}), plain]); await cards();
    const again = rows();
    // It goes out again, with the test it lacked, although its one rewriting is spent.
    reviveCardedGoal(w.d, 'BIG-1', 'OP', () => { throw new Error('GitHub was asked'); });
    await w.write();
    const back = w.row('BIG-1'), events = w.events().split('\n').filter(l => l.includes('"piece-stopped"')).length;
    const got = { records: first.map(r => [r.ref, r.count]), again: again.map(r => [r.ref, r.count]), line: first[0]?.line === `A piece of BIG was stopped before any server had it: ${LINT}`,
      waits: /these pieces need it and wait: (.+)$/u.exec(first[0]?.evidence ?? '')?.[1] ?? '', events, status: back?.status, check: w.check('BIG-1'), test: back?.files?.includes('src/land-graph/part.test.ts'), reauthors: back?.reauthors };
    const want = { records: [['BIG-1', 1]], again: [['BIG-1', 1]], line: true, waits: 'BIG-2, BIG-3', events: 2, status: 'verified', check: null, test: true, reauthors: 1 };
    ctx.recorder.event('split.stopped', { got, why: back?.why });
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a stopped piece is not told once, or does not go out again', diff: JSON.stringify({ got, want }) };
  },
};

const noEdge: SimWorldScenario = {
  id: 'PIECE-OF-A-GOAL-WITHOUT-EDGE',
  title: 'The pieces of a goal that says why it has no edge have a whole contract, so the board takes them; a piece that skips the edges of its goal has none',
  async run(ctx) {
    const { edges: _edges, ...rest } = simCellContract('BIG'), why = 'The record is one failing test and names no boundary';
    const sub = { id: 'BIG-1', title: 'one', files: ['src/land-graph/part.ts'], doneWhen: 'it does one part', dependsOn: [], sim: 'eln sim new fleet/BIG-ONE-PART --cell BIG-1 --title "one"', coreId: 'C1' };
    const of = (contract: unknown) => subcellContractFor({ goal: 'BIG', contract }, sub as never);
    const got = { without: cellContractOf({ contract: of({ ...rest, edges: [], fault_without_edge: why }) } as never)?.fault_without_edge ?? null, skips: of(simCellContract('BIG')) ?? null };
    ctx.recorder.event('split.no-edge', got);
    return got.without === why && got.skips === null ? { ok: true } : { ok: false, reason: 'the contract of a piece is not whole', diff: JSON.stringify(got) };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [goesOut, told, noEdge];
