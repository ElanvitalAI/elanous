import { simCellContract } from './cell-contract.js';
// Done-when: The conductor's capacity numbers are real — lands come from the land reading (git first-parent), so the deficit and the wanted goals follow the hourly target instead of «unmeasured».
// Done-when: «room 0» says why — the hand hosts the resource facts route to, the busy ones with their batch and age, the goals waiting.
// Done-when: No free hand host under the target → one capacity ask on the spot path (never lowering a bigger fresh ask).
// Done-when: A queue full of LAND-REPAIR goals no longer starves new board cells — new cells are read on top of the room and each batch takes its feature share first.
// Done-when: A pregate that finds the PR already merged is done (evidence line written, no ready, no requeue); a closed PR is closed.
//
// 12-04 22:0x 대표 «착지 공급이 왜 말랐나» — candidates.json on the HQ: lands null · deficit null · freeHosts 0 · queued 44 (37 LAND-REPAIR) ·
// want 0, and #42746 merged then requeued on 4 gate hosts. The scene drives the REAL node bodies (src/kit/fleet-conductor/graph-nodes.ts)
// and the shipped policy with fake ports. Every expectation is a literal.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePass, nodePlace, nodePregate, nodeRead, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-04T13:00:00.000Z');
const ago = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();
const cell = (id: string, priority = 'P0'): BoardItem => ({ id, title: `${id} title`, status: 'yellow', priority, doneCriterion: `${id} works`, owner: 'TC', dispatchKind: 'code', contract: simCellContract(id) });
const goal = (id: string, kind: string, at: string): GoalRow => ({ id, version: '0.4.5', kind, world: kind === 'land-repair' ? 'land' : 'ops', priority: 'P0', title: 't', done: 'd',
  route: 'goal', why: 'small cell', status: 'verified', attempts: 0, at, triedHosts: [], goal: `${id} goal`, brain: 'template' });

interface Seen { launches: Array<{ host: string; ids: string[] }>; asks: Array<{ extra: number }>; sets: Array<[string, string]>; readied: number[] }
function ports(o: { boards?: Record<string, BoardItem[]>; hosts: string[]; lands: number | null; ask?: { extra: number } | null;
  poll?: Record<number, { rc: number; lastLine: string }>; view?: Record<number, { state: string; isDraft: boolean; head: string }> }, seen: Seen): ConductorPorts {
  return {
    boards: () => Object.keys(o.boards ?? {}), throughput: () => ({ lands: o.lands, target: 20 }),
    boardList: (v) => (o.boards?.[v] ?? []).map(x => ({ ...x })), boardSet: (c, _v, done) => { seen.sets.push([c, done]); return true; },
    brain: async () => null, hosts: (purpose) => (purpose === 'ta-launch' ? o.hosts : purpose === 'pregate' ? ['gate-a'] : []), accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, _b: string, goals: readonly BatchGoalRow[]) => { seen.launches.push({ host, ids: goals.map(g => g.id) }); return { ok: true, detail: 'launched' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: (pr) => o.poll?.[pr] ?? null,
    // FLEET-NO-PUSH-FOREIGN-PR: a repair PR with no view in this scene is the fleet's own branch (pushed as before)
    prView: (pr) => o.view?.[pr] ?? { state: 'OPEN', isDraft: true, head: 'a'.repeat(40), branch: `fleet/land-repair-${pr}`, title: `fleet: repair ${pr}`, labels: [] }, prReady: (pr) => { seen.readied.push(pr); return true; }, mail: () => false,
    capacityAskRead: () => o.ask ?? null, capacityAskWrite: (a) => { seen.asks.push({ extra: a.extra }); return true; },
  };
}
const fresh = (): Seen => ({ launches: [], asks: [], sets: [], readied: [] });
function seed(dir: string, l: Partial<Ledger>): void { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {}, ...l })); }

export interface YieldSceneResult {
  readonly dry: { want: number; room: number; deficit: number | null; lands: number | null; featureWant: number; why: string; ask: unknown; picked: string[]; asks: number[] };
  readonly kept: { asks: number[]; written: boolean | null };
  readonly mix: { batch: string[] };
  readonly merged: { states: Record<string, string>; sets: Array<[string, string]>; readied: number[]; passOut: unknown };
}

export async function runYieldScene(root: string): Promise<YieldSceneResult> {
  const policy = loadFleetConductorPolicy();
  // ① the 12-04 evening: three hand hosts each holding a batch · 44 goals waiting (37 repairs · 7 features) · 5 lands in the last hour
  const goals: Record<string, GoalRow> = {};
  for (let i = 0; i < 37; i++) goals[`LAND-REPAIR-${41000 + i}`] = goal(`LAND-REPAIR-${41000 + i}`, 'land-repair', ago(300 - i));
  for (let i = 0; i < 7; i++) goals[`SIM-SCENE-F${i}`] = goal(`SIM-SCENE-F${i}`, 'sim-scene', ago(200 - i));
  const batches = { b615: { id: 'fc-615', host: 'hand-c', goals: [], at: ago(225), state: 'placed' as const, account: null },
    b621: { id: 'fc-621', host: 'hand-a', goals: [], at: ago(25), state: 'placed' as const, account: null },
    b622: { id: 'fc-622', host: 'hand-b', goals: [], at: ago(15), state: 'placed' as const, account: null } };
  const board = { '0.4.5': [cell('LAND-REPAIR-42001'), cell('FEAT-A'), cell('LAND-REPAIR-42002'), cell('FEAT-B'), cell('FEAT-C', 'P1')], '0.4.6': [cell('FEAT-D')] };
  const s1 = fresh();
  const d1: ConductorDeps = { now: NOW, dir: join(root, 'dry'), runId: 'r1', policy, ports: ports({ boards: board, hosts: ['hand-a', 'hand-b', 'hand-c'], lands: 5, ask: null }, s1) };
  seed(d1.dir, { goals, batches });
  await nodeRead(d1);
  const c1 = JSON.parse(readFileSync(join(d1.dir, 'candidates.json'), 'utf8')) as { capacity: Record<string, unknown>; candidates: Array<{ id: string }> };
  const dry = { want: c1.capacity.want as number, room: c1.capacity.room as number, deficit: c1.capacity.deficit as number | null, lands: c1.capacity.lands as number | null,
    featureWant: c1.capacity.featureWant as number, why: c1.capacity.why as string, ask: c1.capacity.ask ? { extra: (c1.capacity.ask as { extra: number }).extra, written: (c1.capacity.ask as { written: boolean }).written } : null,
    picked: c1.candidates.map(c => c.id), asks: s1.asks.map(a => a.extra) };

  // ② a bigger fresh ask already on file (the KPI capacity controller's 5) is never lowered
  const s2 = fresh();
  const d2: ConductorDeps = { now: NOW, dir: join(root, 'kept'), runId: 'r2', policy, ports: ports({ boards: board, hosts: ['hand-a', 'hand-b', 'hand-c'], lands: 5, ask: { extra: 5 } }, s2) };
  seed(d2.dir, { goals, batches });
  await nodeRead(d2);
  const c2 = JSON.parse(readFileSync(join(d2.dir, 'candidates.json'), 'utf8')) as { capacity: { ask: { written: boolean } | null } };
  const kept = { asks: s2.asks.map(a => a.extra), written: c2.capacity.ask?.written ?? null };

  // ③ one free host, older repairs ahead of newer features → the batch takes its feature share (3 of 6) and the newest repair PRs
  const q: Record<string, GoalRow> = {};
  for (let i = 0; i < 8; i++) q[`LAND-REPAIR-${500 + i}`] = goal(`LAND-REPAIR-${500 + i}`, 'land-repair', ago(100 - i));
  for (let i = 0; i < 4; i++) q[`FEAT-Q${i}`] = goal(`FEAT-Q${i}`, 'implement', ago(50 - i));
  const s3 = fresh();
  const d3: ConductorDeps = { now: NOW, dir: join(root, 'mix'), runId: 'r3', policy, ports: ports({ hosts: ['hand-a'], lands: 5 }, s3) };
  seed(d3.dir, { goals: q });
  nodePlace(d3);
  const mix = { batch: s3.launches[0]?.ids ?? [] };

  // ④ #42746: pregate.py says «PREGATE_PR_NOT_OPEN pr=42746 state=MERGED» (exit 3, a requeue exit) → done, evidence written · a closed one → closed
  const s4 = fresh();
  const pg = (pr: number, cellId: string) => ({ pr, cell: cellId, world: 'hands', version: '0.4.5', state: 'running' as const, tried: ['gate-a'], host: 'gate-a', startedAt: ago(5), requeues: 0, at: ago(5) });
  const d4: ConductorDeps = { now: NOW, dir: join(root, 'merged'), runId: 'r4', policy, ports: ports({
    boards: { '0.4.5': [cell('HAND-PLUGIN-SCOUT'), cell('OTHER-CELL')] }, hosts: [], lands: 5,
    poll: { 42746: { rc: 3, lastLine: 'PREGATE_PR_NOT_OPEN pr=42746 state=MERGED' }, 42747: { rc: 3, lastLine: 'PREGATE_PR_NOT_OPEN pr=42747 state=CLOSED' } },
  }, s4) };
  seed(d4.dir, { pregates: { 42746: pg(42746, 'HAND-PLUGIN-SCOUT'), 42747: pg(42747, 'OTHER-CELL') } });
  nodePregate(d4);
  const passOut = await nodePass(d4);
  const l4 = readLedger(d4);
  const merged = { states: { 42746: l4.pregates['42746']!.state, 42747: l4.pregates['42747']!.state }, sets: s4.sets, readied: s4.readied, passOut: { outcome: passOut.outcome, merged: passOut.merged } };
  return { dry, kept, mix, merged };
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-YIELD-CAPACITY-MIX',
  title: 'The fleet conductor measures lands, says why the room is 0, asks for capacity, keeps new cells flowing past repairs and treats a merged PR as done',
  async run(ctx) {
    ctx.recorder.step('yield');
    const r = await runYieldScene(ctx.universeRoot);
    const checks = [
      { ok: r.dry.lands === 5 && r.dry.deficit === 15 && r.dry.want === 0 && r.dry.room === 0, reason: 'lands/deficit did not come from the land reading' },
      { ok: r.dry.why === 'ta-launch hosts hand-a,hand-b,hand-c · free none · busy hand-c batch fc-615 225m · hand-a batch fc-621 25m · hand-b batch fc-622 15m · waiting 44 goals', reason: 'room 0 did not say why' },
      { ok: eq(r.dry.ask, { extra: 3, written: true }) && eq(r.dry.asks, [3]), reason: 'no capacity ask on the spot path with no free hand host under the target' },
      { ok: r.dry.featureWant === 2 && eq(r.dry.picked, ['FEAT-A', 'FEAT-B']), reason: 'new board cells were not read on top of a repair-filled queue' },
      { ok: eq(r.kept, { asks: [], written: false }), reason: 'a bigger fresh ask was lowered' },
      { ok: eq([...r.mix.batch].sort(), ['FEAT-Q0', 'FEAT-Q1', 'FEAT-Q2', 'LAND-REPAIR-505', 'LAND-REPAIR-506', 'LAND-REPAIR-507']), reason: 'the batch did not take its feature share first' },
      { ok: eq(r.merged.states, { 42746: 'handled', 42747: 'closed' }) && eq(r.merged.readied, []), reason: 'a merged PR was not done / a closed PR not closed' },
      { ok: eq(r.merged.sets, [['HAND-PLUGIN-SCOUT', 'HAND-PLUGIN-SCOUT works · 완료 증거 명령: eln sim run fleet/HAND-PLUGIN-SCOUT --cell HAND-PLUGIN-SCOUT (sim 장면 PR #42746 · 착지 뒤 유효)']]), reason: 'the merged PR did not write its cell evidence' },
      { ok: eq(r.merged.passOut, { outcome: 'none', merged: [42746] }), reason: 'the pass node did not report the merged PR' },
    ];
    for (const check of checks) ctx.recorder.event('conductor.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify(r).slice(0, 1200)}`, reason: failed.reason } : { ok: true };
  },
}];
