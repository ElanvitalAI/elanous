// CAUSE-FIRST-HOLD. S: goals that name only a repeated failure took half of the fleet's implement hours on 12-22 and almost none landed.
// Q: how does the fleet stop taking them without losing the ones already running? A: one ledger switch, read at the board and at placement.
// Observation: the `cause-first` hold with its count. Decision: fleet-conductor.yaml board.cause_first. Recovery: the switch, or a repair cell.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { boardCellWhy, type BoardItem } from '../../../kit/fleet-conductor/index.js';
import { nodePlace, nodeRead, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export async function causeFirstScene(root: string, on: boolean, paused = false) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  if (on) {
    const set = await setOpsValue({ key: 'fleet-conductor.yaml#board.cause_first.on', value: true, by: 'TC', why: 'Synthetic switch' }, { stateRoot: root });
    if (!set.ok) throw Error(JSON.stringify(set));
  }
  const p = loadFleetConductorPolicy(undefined, root), at = '2026-12-22T00:00:00.000Z', now = new Date(at), launched: string[] = [];
  const ids = ['FU-RECOVERY-1', 'FAIL-STRUCT-1', 'FU-MAIN-1', 'PRODUCT-CELL-1'];
  const goals = Object.fromEntries([...ids, 'FU-RECOVERY-RUNNING'].map(id => [id, { id, title: id, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0',
    route: 'goal', why: '', status: id.endsWith('RUNNING') ? 'placed' : 'verified', at, attempts: 0, triedHosts: [], goal: `Synthetic ${id}` } as unknown as GoalRow]));
  // Two of three goals that ended this hour failed: the wave is paused.
  if (paused) for (const [id, status] of [['END-1', 'failed'], ['END-2', 'failed'], ['END-3', 'done']] as const) goals[id] = { ...goals['PRODUCT-CELL-1']!, id, title: id, status };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  // The stale list names every goal that waited two hours, so it must not let a held goal out.
  const stale = join(root, 'loop-agents', 'fed-auditor', 'catch'); mkdirSync(stale, { recursive: true });
  writeFileSync(join(stale, 'numbers.json'), JSON.stringify({ at: +now, numbers: {}, waited_long: ['FAIL-STRUCT-1'], fired: {} }));
  const ports = { hosts: () => ['host-1'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'synthetic' }),
    launch: (_h: string, _b: string, rows: readonly { id: string }[]) => { launched.push(...rows.map(r => r.id)); return { ok: true, detail: 'synthetic' }; } } as unknown as ConductorPorts;
  const d = { dir, runId: 'cause-first', now, ports, policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 } } } as ConductorDeps;
  const holds: string[] = [];
  for (let i = 0; i < 4; i++) { const out = nodePlace({ ...d, now: new Date(+now + i * 60_000) }) as unknown; const m = /"code":"cause-first"[^}]*?"goals":(\d+)/.exec(JSON.stringify(out)); if (m) holds.push(m[1]!); }
  // The real read node over a board where every cell carries its own contract: what it would take is in candidates.json.
  const readDir = join(root, 'read', 'loop-agents', 'fleet-conductor'); mkdirSync(readDir, { recursive: true });
  writeFileSync(join(readDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const cells = ids.map((id): BoardItem => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, dispatchKind: 'code', contract: simCellContract(id) }));
  const readPorts = { ...ports, boards: () => ['sim'], boardList: () => cells, throughput: () => ({ lands: 0, target: 30 }) } as unknown as ConductorPorts;
  await nodeRead({ ...d, dir: readDir, ports: readPorts });
  const board = (JSON.parse(readFileSync(join(readDir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[] }).candidates.map(c => c.id).sort();
  const why = boardCellWhy(cells[1]!, {}, p, +now);
  return { launched: launched.sort(), board, why, held: holds[0] ?? null, running: readLedger(d).goals['FU-RECOVERY-RUNNING']!.status };
}
type Result = Awaited<ReturnType<typeof causeFirstScene>>;
const others = 'FU-MAIN-1,PRODUCT-CELL-1';
export const causeFirstOk = (r: Result, on: boolean, paused = false): boolean => (on
  ? r.board.join() === others && r.why === 'skip-id' && r.held === '2' && r.running === 'placed'
  : r.board.length === 4 && !Number(r.held)) && r.launched.join() === (paused ? '' : on ? others : 'FAIL-STRUCT-1,FU-MAIN-1,FU-RECOVERY-1,PRODUCT-CELL-1');
export const causeFirstCases = [[true, false, 'CAUSE-FIRST-HOLD-ON', 'Repeated failures wait for their cause while other work goes out'], [false, false, 'CAUSE-FIRST-HOLD-OFF', 'With the switch off every goal goes out'],
  [true, true, 'CAUSE-FIRST-HOLD-PAUSED', 'A paused wave still says how many goals wait for a cause']] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = causeFirstCases.map(([on, paused, id, title]) => ({
  id, title,
  async run(ctx) {
    const r = await causeFirstScene(ctx.universeRoot, on, paused); ctx.recorder.event('cause-first', r);
    return causeFirstOk(r, on, paused) ? { ok: true as const } : { ok: false as const, reason: 'cause-first hold mismatch', diff: JSON.stringify(r) };
  },
}));
