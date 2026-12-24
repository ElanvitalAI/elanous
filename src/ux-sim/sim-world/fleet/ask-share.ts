// ASKS-KEEP-TO-SHARE. S: a goal asked for through `eln harness ask --substrate fleet` stands in front of the line. C: with every hand launch on
// that door the roster got no place (12-24: 11 of 25 running new goals were asks). Q: how do asks go first without starving the rest, and
// without an empty seat? A: a share that counts only while other new work can use the place. Observation: the `ask-share` event.
// Decision: fleet-conductor.yaml board.ask_share. Recovery: the operating value; a waiting ask keeps its goal and its number.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { nodePlace, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from './cell-contract.js';
import type { AskTerms } from '../../../kit/fleet-conductor/ask-terms.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-24T02:00:00.000Z');
export interface Case { /** what the asks measure (measures.ts) */ readonly terms?: AskTerms; /** this many of them measure nothing */ readonly plain?: number; readonly title: string; readonly asks: number; readonly cells: number; readonly hosts: number; readonly running?: readonly [asks: number, cells: number];
  /** every ask is for a cell the CEO's list names */ readonly listed?: true; /** the cells push to a pull request and no host here has a login for it */ readonly unfit?: true; readonly want: readonly [asks: number, cells: number] }
const CASES: Readonly<Record<string, Case>> = {
  'ROSTER-WAITS': { title: 'While roster goals wait, asks take three places of ten', asks: 10, cells: 10, hosts: 10, want: [3, 7] },
  'NOBODY-ELSE': { title: 'With no roster goal waiting, asks take every place', asks: 6, cells: 0, hosts: 6, running: [4, 0], want: [6, 0] },
  'ROOM-LEFT': { title: 'With places left after the roster goals, asks past their share take them', asks: 5, cells: 2, hosts: 6, running: [4, 2], want: [4, 2] },
  'ROSTER-CANNOT-RUN': { title: 'A roster goal that may not run on the server leaves the place to an ask', asks: 3, cells: 3, hosts: 2, running: [4, 2], unfit: true, want: [2, 0] },
  'FIRST-GOES': { title: 'Of two places one still goes to an ask', asks: 3, cells: 3, hosts: 2, want: [1, 1] },
  'OVER-NOW': { title: 'Asks over their share keep running and the next places go to the roster', asks: 5, cells: 5, hosts: 4, running: [11, 14], want: [0, 4] },
  'CEO-NAMED': { title: 'An ask for a cell on the CEO list goes first and counts as the roster', asks: 4, cells: 4, hosts: 4, listed: true, want: [4, 0] },
};

const FRESH = JSON.parse('{"attempts":0}') as { attempts: number };
export function place(root: string, c: Case): { asks: number; cells: number; kept: number; event: unknown } {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const row = (id: string, ask: boolean, status: string): GoalRow => ({ id, title: id, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status, at: now.toISOString(),
    triedHosts: [], ...FRESH, isolationTags: ['verb:make'], isolationLevel: 'L3', goal: `Implement ${id} in src/example/${id}.ts and verify src/example/${id}.test.ts\n\n${contractDocumentBlock({ ...simCellContract(id), goal: id })}`,
    ...(ask ? { askRunId: `run-${id}`, ...(c.terms && Number(id.split('-').at(-1)) >= (c.plain ?? 0) ? { terms: c.terms } : {}) } : c.unfit ? { triage: { pr: 7, head: 'a'.repeat(40), cause: 'conflict' } } : {}) }) as unknown as GoalRow;
  const many = (n: number, name: string): string[] => Array.from({ length: n }, (_, i) => `${name}-${i}`);
  const [runAsks, runCells] = c.running ?? [0, 0], busy = [...many(runAsks, 'OUT-ASK').map(id => row(id, true, 'placed')), ...many(runCells, 'OUT-CELL').map(id => row(id, false, 'placed'))];
  const goals = Object.fromEntries([...busy, ...many(c.asks, 'ASK').map(id => row(id, true, 'verified')), ...many(c.cells, 'CELL').map(id => row(id, false, 'verified'))].map(g => [g.id, g]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  let n = 0;
  const p = loadFleetConductorPolicy(undefined, root), hosts = many(c.hosts, 'host');
  const ports = { hosts: () => hosts, githubLogin: () => !c.unfit, batchHost: (hostname: string) => ({ hostname, totalRamMb: 262144, freeRamMb: 262144, cpus: 64 }), resourceRoom: (_h: string, held: number) => ({ cap: 1, left: Math.max(0, 1 - held), slots: 1 }),
    accountPin: () => ({ account: null, why: 'synthetic', brain: { route: `synthetic-${++n}`, payer: `payer-${n}` } }), launch: () => ({ ok: true, detail: 'synthetic' }), mergedOnMain: () => false } as unknown as ConductorPorts;
  nodePlace({ dir, runId: 'asks', now, ports, policy: { ...p, board: { ...p.board, ...(c.listed ? { first: { cells: ['ASK-*'], share: 0.5 } } : {}) }, placement: { ...p.placement, hostBatchesMax: 1, hostCoresPerBatch: 1 },
    yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } } } as ConductorDeps);
  const l = readLedger({ dir, now, runId: 'asks', ports, policy: p } as ConductorDeps), placed = Object.values(l.batches).flatMap(b => b.goals);
  return { asks: placed.filter(id => id.startsWith('ASK')).length, cells: placed.filter(id => id.startsWith('CELL')).length, kept: Object.values(l.goals).filter(g => g.id.startsWith('OUT') && g.status === 'placed').length,
    event: readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string }).filter(e => ['ask-share', 'measure-share'].includes(e.kind)).at(-1) ?? null };
}

export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]): SimWorldScenario => ({ id: `ASKS-KEEP-TO-SHARE-${name}`, title: c.title,
  async run(ctx) {
    const r = place(ctx.universeRoot, c), running = (c.running?.[0] ?? 0) + (c.running?.[1] ?? 0); ctx.recorder.event('ask-share', r);
    return r.asks === c.want[0] && r.cells === c.want[1] && r.kept === running && (c.listed ? true : !!r.event) ? { ok: true as const }
      : { ok: false as const, reason: 'the places did not go to the goals that should have them', diff: JSON.stringify({ r, want: c.want }) };
  } }));
