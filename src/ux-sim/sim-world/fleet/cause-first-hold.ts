// CAUSE-FIRST-HOLD. S: goals that name only a repeated failure took half of the fleet's implement hours on 12-22 and almost none landed.
// Q: how does the fleet stop taking them without losing the ones already running? A: one ledger switch, read at the board and at placement.
// Observation: the `cause-first` hold with its count. Decision: fleet-conductor.yaml board.cause_first. Recovery: the switch, or a repair cell.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { boardCellWhy, type BoardItem } from '../../../kit/fleet-conductor/index.js';
import { batchGoalFromRow, nodeHarvest, nodePlace, nodeRead, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { withoutCause } from '../../../kit/fleet-conductor/known-failure.js';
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

/** Records that name something go out a few at a time and newest first; the body's end is read for the line that says what broke. */
export async function knownFailureScene(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const set = await setOpsValue({ key: 'fleet-conductor.yaml#board.cause_first.on', value: true, by: 'TC', why: 'Synthetic switch' }, { stateRoot: root });
  if (!set.ok) throw Error(JSON.stringify(set));
  const p = loadFleetConductorPolicy(undefined, root), now = new Date('2026-12-30T01:00:00.000Z');
  const lines: Record<string, string> = { MUTE: 'Body capsule: refused', OLD: 'Error: no such place', TEST: 'src/part.test.ts > the part works', FILE: 'src/part.ts throws at line 3', MONEY: 'Error: the invoice was charged twice', KEY: 'src/vault/open.ts failed',
    AGAIN: 'Error: gave up at src/again.ts', SENT: 'src/sent.test.ts > it is sent', BARE: 'Error: gave up at src/bare.ts', LANDED: 'Error: gave up with work left: C1: it is there — scene fleet/PART-LANDED is missing' };
  // The goals that four of them are about: one is tried again, three delivered since, and one of those has not landed.
  const about: Record<string, object> = { AGAIN: { status: 'verified' }, SENT: { status: 'done', pr: 11 }, BARE: { status: 'done', pr: 12 }, LANDED: { status: 'done', pr: 12 } };
  const goals = Object.fromEntries(Object.keys(lines).map((n, i) => [`FU-RECOVERY-${n}`, { id: `FU-RECOVERY-${n}`, title: n, done: 'The failure is repaired', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0',
    route: 'goal', why: '', status: 'verified', at: `2026-12-30T00:0${i}:00.000Z`, attempts: 0, triedHosts: [], goal: `${n}\n\nTask: Repair it. Tests that name them: src/guessed.test.ts.\n` } as unknown as GoalRow]));
  for (const [n, end] of Object.entries(about)) goals[`WORK-${n}`] = { ...goals['FU-RECOVERY-MUTE']!, id: `WORK-${n}`, ...end } as GoalRow;
  // A repair that delivered without its cause, and the next round on its pull request.
  goals['FU-RECOVERY-ROUND'] = { ...goals['FU-RECOVERY-MUTE']!, id: 'FU-RECOVERY-ROUND', status: 'done', pr: 8, turn: { at: now.toISOString() } };
  goals['LAND-REPAIR-8'] = { ...goals['FU-RECOVERY-MUTE']!, id: 'LAND-REPAIR-8', kind: 'land-repair' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  const facts = new Map(Object.entries(lines).map(([n, line]) => [`FU-RECOVERY-${n}`, { status: 'routed', line, goalId: `FU-RECOVERY-${n}`, ...(about[n] ? { fleetSources: [JSON.stringify(['b0', `WORK-${n}`])] } : {}) }]));
  const merged = new Set([12]);
  const ports = { hosts: () => ['host-1'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'synthetic' }), failureFacts: () => facts, mergedPrs: () => merged,
    launch: () => ({ ok: true, detail: 'synthetic' }), prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [] } as unknown as ConductorPorts;
  const d = { dir, runId: 'known-failure', now, ports, policy: { ...p, board: { ...p.board, causeFirstAtOnce: 3 }, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 } } } as ConductorDeps;
  const out = () => Object.values(readLedger(d).goals).filter(g => g.turn && g.status !== 'done').map(g => g.id.slice(12)).sort().join();
  nodePlace(d); const first = out();
  nodePlace({ ...d, now: new Date(+now + 60_000) }); const again = out(), l = readLedger(d), test = l.goals['FU-RECOVERY-TEST']!;
  const asked = batchGoalFromRow(test, test.goal!, null);
  const why = Object.fromEntries(['MUTE', 'OLD', 'MONEY', 'KEY', 'AGAIN', 'SENT', 'BARE'].map(n => [n, /neither|its turn|it is about|tried again first|has not landed|names no test/.exec(l.goals[`FU-RECOVERY-${n}`]!.wait?.why ?? '')?.[0]]));
  // Two bodies come back with a pull request, one of them says what broke.
  const cause = 'CAUSE: src/part.ts:3 — the part was read before it was written';
  const ends = [['FU-RECOVERY-TEST', cause], ['FU-RECOVERY-FILE', 'Repaired.']] as const, envelopes = ends.map(([id, said]) => ({ id, goal: id, state: 'done', summary: `${said}\nCHILD_RESULT ${id} pr=7 head=${'a'.repeat(40)}` }));
  for (const [id] of ends) Object.assign(l.goals[id]!, { status: 'placed', batch: 'b' });
  l.batches = { b: { id: 'b', host: 'host-1', goals: ends.map(([id]) => id), at: now.toISOString(), state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: {} } } as unknown as typeof l.batches;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  nodeHarvest({ ...d, now: new Date(+now + 600_000), ports: { ...ports, readBatch: () => JSON.stringify({ envelopes }) } as unknown as ConductorPorts });
  const after = readLedger(d).goals, open = ends.map(([id]) => withoutCause(after[id]));
  // The repair lands without the line: one body is asked for it, and only for it. Its answer closes the gap.
  merged.add(7); const later = (min: number, more: object = {}) => ({ ...d, now: new Date(+now + min * 60_000), ports: { ...ports, ...more } as unknown as ConductorPorts });
  nodePlace(later(11)); nodePlace(later(12));
  const l2 = readLedger(d), ask = l2.goals['FU-RECOVERY-FILE-CAUSE'], questions = Object.keys(l2.goals).filter(id => id.endsWith('-CAUSE')).join();
  if (ask) {
    Object.assign(ask, { status: 'placed', batch: 'c' }); l2.batches['c'] = { ...l.batches['b']!, id: 'c', goals: [ask.id], state: 'placed' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l2));
    nodeHarvest(later(20, { readBatch: () => JSON.stringify({ envelopes: [{ id: ask.id, goal: ask.id, state: 'blocked', summary: 'CAUSE: src/part.ts — nobody closed the file\nnothing to ship' }] }) }));
  }
  const end = readLedger(d).goals, answer = [ask && batchGoalFromRow(ask, ask.goal!, null).goal.match(/CAUSE: <file>/g)?.length, end['FU-RECOVERY-FILE-CAUSE']?.status, end['FU-RECOVERY-FILE']!.cause, withoutCause(end['FU-RECOVERY-FILE'])];
  return { questions, answer, round: l.goals['LAND-REPAIR-8']!.causeOf, first, again, why, redTest: asked.redTest, scene: batchGoalFromRow(l.goals['FU-RECOVERY-LANDED']!, '', null).redTest, asksCause: asked.goal.includes('CAUSE: <file>'), guessed: asked.goal.includes('before you start: src/guessed.test.ts'), cause: after['FU-RECOVERY-TEST']!.cause, open };
}
const known: SimWorldScenario = { id: 'A-KNOWN-FAILURE-GETS-ITS-TURN', title: 'A repeated failure that names its file or error goes out and says what broke',
  async run(ctx: Parameters<SimWorldScenario['run']>[0]) {
    const r = await knownFailureScene(ctx.universeRoot); ctx.recorder.event('known-failure', r);
    assert.deepEqual(r, { questions: 'FU-RECOVERY-FILE-CAUSE', answer: [1, 'done', 'src/part.ts — nobody closed the file', false], round: 'FU-RECOVERY-ROUND',
      first: 'FILE,LANDED,TEST', again: 'FILE,LANDED,TEST', why: { AGAIN: 'tried again first', SENT: 'has not landed', BARE: 'names no test', MUTE: 'neither', OLD: 'its turn', MONEY: 'it is about', KEY: 'it is about' }, redTest: 'src/part.test.ts', scene: 'scene:fleet/PART-LANDED', asksCause: true, guessed: false,
      cause: 'src/part.ts:3 — the part was read before it was written', open: [false, true] });
    return { ok: true as const };
  } };
export const simWorldScenarios: readonly SimWorldScenario[] = [...causeFirstCases.map(([on, paused, id, title]) => ({
  id, title,
  async run(ctx: Parameters<SimWorldScenario['run']>[0]) {
    const r = await causeFirstScene(ctx.universeRoot, on, paused); ctx.recorder.event('cause-first', r);
    return causeFirstOk(r, on, paused) ? { ok: true as const } : { ok: false as const, reason: 'cause-first hold mismatch', diff: JSON.stringify(r) };
  },
})), known];
