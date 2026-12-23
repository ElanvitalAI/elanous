// BOARD-FIRST. S: the CEO names cells to build tonight, and 412 goals already wait. Q: how do they go first without stopping repairs or the
// rest? A: three operating values (names, share, end time), read when cells are taken from the board, worded and placed.
// Observation: the `board-first` event with its counts. Decision: fleet-conductor.yaml board.first. Recovery: the end time, or an empty list.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { firstInLine } from '../../../kit/fleet-conductor/stage-share.js';
import { nodePlace, nodeRead, nodeRoute, nodeWrite, nodeVerify, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

type Edge = 'half' | 'others-use-it' | 'ended';
const at = Date.parse('2026-12-22T00:00:00.000Z');

export async function firstScene(root: string, edge: Edge) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const set = async (key: string, value: string | number, untilMs?: number): Promise<void> => {
    const r = await setOpsValue({ key, value, by: 'TC', why: 'Synthetic order', ...(untilMs ? { untilMs } : {}) }, { stateRoot: root }); if (!r.ok) throw Error(JSON.stringify(r));
  };
  await set('capsule-isolation.yaml#capsule.isolation.max_subagent_level', 3);
  const until = Date.now() + (edge === 'ended' ? 1_500 : 600_000);
  await set('fleet-conductor.yaml#board.first.cells', 'NIGHT-*,ONE-CELL', until);
  await set('fleet-conductor.yaml#board.first.share', 0.5, until);
  if (edge === 'ended') await new Promise(r => setTimeout(r, Math.max(0, until - Date.now()) + 50));
  const p = loadFleetConductorPolicy(undefined, root);
  const goal = (id: string): GoalRow => ({ id, title: id, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified',
    at: new Date(at - (id.startsWith('OLD') ? 3_600_000 : 0)).toISOString(), attempts: 0, triedHosts: [], goal: `Implement ${id} in src/example/${id}.ts and verify src/example/${id}.test.ts`, isolationTags: ['verb:make'] }) as unknown as GoalRow;
  const night = edge === 'others-use-it' ? ['NIGHT-1'] : ['NIGHT-1', 'ONE-CELL', 'NIGHT-2', 'NIGHT-3'];
  const goals = Object.fromEntries([...['OLD-1', 'OLD-2', 'OLD-3', 'OLD-4'].map(id => goal(id)), ...night.map(id => goal(id))].map(g => [g.id, g]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  let n = 0;
  const ports = { hosts: () => ['host-1', 'host-2'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 262144, freeRamMb: 262144, cpus: 64 }),
    accountPin: () => ({ account: null, why: 'synthetic', brain: { route: `synthetic-${++n}`, payer: `payer-${n}` } }), launch: () => ({ ok: true, detail: 'synthetic' }), mergedOnMain: () => false } as unknown as ConductorPorts;
  const base = { dir, runId: 'first', now: new Date(at), ports, policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 } } } as ConductorDeps;
  // One place opens at a time and nothing finishes: the running goals decide whose turn it is.
  const order: string[] = [];
  for (let i = 0; i < 6; i++) {
    const out = Object.values(readLedger(base).batches).filter(b => b.state === 'placed').length;
    nodePlace({ ...base, now: new Date(at + i * 60_000), policy: { ...base.policy, yield: { ...base.policy.yield, explorationShare: 0, subagentShare: 1, subagentBatchMax: 1, subagentHostMax: 9, subagentBrainMax: 9, subagentHardEvery: 0, subagentCodeMax: 1 + out } } });
    for (const b of Object.values(readLedger(base).batches)) for (const id of b.goals) if (!order.includes(id)) order.push(id);
  }
  // The real read node: which cells it takes from the board first, and the roster place each goal keeps. ONE-CELL is P2: read only because it is named.
  const readDir = join(root, 'read', 'loop-agents', 'fleet-conductor'); mkdirSync(readDir, { recursive: true });
  writeFileSync(join(readDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const ids = ['OLD-1', 'OLD-2', 'NIGHT-1', 'ONE-CELL'];
  const cells = ids.map((id): BoardItem => ({ id, title: id, status: 'yellow', priority: id === 'ONE-CELL' ? 'P2' : 'P0', doneCriterion: `${id} works`, dispatchKind: 'code', contract: simCellContract(id) }));
  const readBoard = async (lands: number, more: string[] = []): Promise<string[]> => {
    await nodeRead({ ...base, dir: readDir, ports: { ...ports, boards: () => ['sim'], boardList: () => [...cells, ...more.map(id => ({ ...cells[2]!, id, contract: simCellContract(id) }))], roster: () => ids, throughput: () => ({ lands, target: 30 }) } as unknown as ConductorPorts });
    return (JSON.parse(readFileSync(join(readDir, 'candidates.json'), 'utf8')) as { candidates: { id: string; rosterRank?: number }[] }).candidates.map(c => `${c.id}:${c.rosterRank}`);
  };
  const board = await readBoard(0);
  // A queue longer than the free room, and the hourly target met: 12-23 22:48 — 335 goals waited, and no named cell came in. NIGHT-9 has its goal already.
  writeFileSync(join(readDir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries([...Array.from({ length: 200 }, (_, i) => goal(`WAIT-${i}`)), { ...goal('NIGHT-9'), status: 'done' as const }].map(g => [g.id, g])), batches: {}, pregates: {} }));
  const full = await readBoard(100, ['NIGHT-9']);
  return { order, board, full };
}
export const firstWant: Record<Edge, { order: string[]; board: string[]; full: string[] }> = {
  half: { order: ['NIGHT-1', 'OLD-1', 'ONE-CELL', 'OLD-2', 'NIGHT-2', 'OLD-3', 'NIGHT-3', 'OLD-4'], board: ['NIGHT-1:2', 'ONE-CELL:3', 'OLD-1:0', 'OLD-2:1'], full: ['NIGHT-1:2', 'ONE-CELL:3'] },
  'others-use-it': { order: ['NIGHT-1', 'OLD-1', 'OLD-2', 'OLD-3', 'OLD-4'], board: ['NIGHT-1:2', 'ONE-CELL:3', 'OLD-1:0', 'OLD-2:1'], full: ['NIGHT-1:2', 'ONE-CELL:3'] },
  ended: { order: ['OLD-1', 'OLD-2', 'OLD-3', 'OLD-4', 'NIGHT-1', 'ONE-CELL', 'NIGHT-2', 'NIGHT-3'], board: ['OLD-1:0', 'OLD-2:1', 'NIGHT-1:2'], full: [] },
};
const TITLES: Record<Edge, string> = {
  half: 'Named cells take the first new-work place and then every second one',
  'others-use-it': 'With no named cell waiting the others take every place',
  ended: 'After the end time the old order is back and no goal keeps a place in front',
};
const line = (s: string, share: number, named = 0, all = 0): string => firstInLine([...s], share, { named, all }, c => c !== 'R', c => c === 'n').join('');
const LINES: readonly (readonly [string, string])[] = [
  [line('RooRnnRo', 0.5), 'RnoRnoRo'],        // R = a repair or a red main: it keeps its place
  [line('oonn', 0.5, 2, 4), 'nono'], [line('oonn', 0.5, 3, 4), 'oonn'],   // running goals count
  [line('oon', 0), 'oon'], [line('nnn', 0.5, 5, 5), 'nnn'],               // no share · nobody else waits
];
export async function namedReadScene(root: string, unread = false) {
  const dir = join(root, unread ? 'unread' : 'normal', 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const p = loadFleetConductorPolicy(undefined, root), launched: string[] = [];
  const cell = (id: string): BoardItem => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, owner: 'TC', dispatchKind: 'code', contract: simCellContract(id) });
  const ports = { boards: () => ['working'], nextBoards: () => ['next'], boardList: (v: string) => v === 'working' ? [] : unread ? { error: 'board offline' } : [cell('FIRST'), cell('OPEN'), cell('OTHER')],
    boardDedup: () => ({ mainLog: '', openPrCells: new Set(['OPEN']) }), throughput: () => ({ lands: 0, target: 30 }), boardSet: () => true,
    brain: async () => null, hosts: () => ['host'], accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_h: string, _b: string, rows: readonly { id: string }[]) => { launched.push(...rows.map(r => r.id)); return { ok: true, detail: 'sim' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
  } as unknown as ConductorPorts;
  const d = { dir, runId: 'named-read', now: new Date(at), ports, policy: { ...p, board: { ...p.board, lookahead: 1, first: { cells: ['FIRST', 'OPEN', 'MISSING'], share: 1 } } } } as ConductorDeps;
  await nodeRead(d);
  const snapshot = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
  nodeRoute(d); await nodeWrite(d); nodeVerify(d); nodePlace(d);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { launched, candidates: snapshot.candidates.map((x: { id: string }) => x.id), notReady: snapshot.notReady,
    event: events.filter((e: { kind: string }) => e.kind === 'board-first').at(-1)?.notReady ?? null };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'NAMED-CELLS-ARE-READ', title: 'Named cells are read on unscheduled next boards', async run(ctx) {
    const normal = await namedReadScene(ctx.universeRoot), unread = await namedReadScene(ctx.universeRoot, true);
    ctx.recorder.event('named-cells', { normal, unread });
    const ok = normal.launched.includes('FIRST') && !normal.launched.includes('OTHER') && !normal.launched.includes('OPEN')
      && normal.notReady.OPEN === 'open-pr' && normal.notReady.MISSING === 'off-board'
      && normal.event?.OPEN === 'open-pr' && normal.event?.MISSING === 'off-board'
      && unread.notReady.MISSING === 'unread' && unread.event?.MISSING === 'unread';
    return ok ? { ok: true as const } : { ok: false as const, reason: 'named board read or reason mismatch', diff: JSON.stringify({ normal, unread }) };
  } },
  ...(Object.keys(firstWant) as Edge[]).map((edge): SimWorldScenario => ({ id: `BOARD-FIRST-${edge.toUpperCase()}`, title: TITLES[edge],
    async run(ctx) {
      const r = await firstScene(ctx.universeRoot, edge); ctx.recorder.event('board-first', r);
      return JSON.stringify(r) === JSON.stringify(firstWant[edge]) ? { ok: true as const } : { ok: false as const, reason: 'the named cells did not get their part', diff: JSON.stringify({ r, want: firstWant[edge] }) };
    } })),
  { id: 'BOARD-FIRST-REPAIRS-KEEP-THEIR-PLACE', title: 'Repairs keep their places in the line, and running goals count toward the share',
    async run() { return LINES.every(([got, want]) => got === want) ? { ok: true as const } : { ok: false as const, reason: 'the line is not in the asked order', diff: JSON.stringify(LINES) }; } },
];
