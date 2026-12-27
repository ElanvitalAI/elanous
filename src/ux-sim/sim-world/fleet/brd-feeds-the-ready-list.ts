// BRD-FEEDS-THE-READY-LIST — BRD keeps a ready list in the order of the roster (ROSTER-SUPPLY-FOLLOW-RANK):
// the first ranked cells lead candidates.json (the ready list the fleet starts from, each candidate carrying its
// roster place), a landed / running / held / overlapping cell is not in the list, a goal refused as too large comes
// back as parts (FLEET-GOAL-SPLIT-CORE-EDGE: one core goal + P2 edge cells, the whole is never started again),
// and forty unreadable board rows do not keep the list from being written.
// Real read node over the shipped fleet-conductor.yaml (roster.follow on); synthetic board, roster, hosts and cell door.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, nodeRead, nodeRoute, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadGoalSizePolicy, type EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import { liveCellLeases } from '../../../kit/cell-busy/leases-live.js';
import { acquireLease, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { contractFromDocument, type GoalContract } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const V = '9.9.30';
const NOW = new Date('2026-12-27T01:00:00.000Z');

const cell = (id: string, over: Partial<BoardItem> = {}): BoardItem =>
  ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, dispatchKind: 'code', contract: simCellContract(id), ...over } as BoardItem);

const placed = (id: string): GoalRow =>
  ({ id, title: id, done: '', version: V, kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'placed',
     at: NOW.toISOString(), attempts: 1, triedHosts: ['h-1'], host: 'h-1', batch: 'b1', goal: `Implement ${id}`, isolationTags: ['verb:make'] } as unknown as GoalRow);

function seedDir(root: string, name: string, goals: Record<string, GoalRow> = {}): string {
  const dir = join(root, name, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: Object.keys(goals).length ? { b1: { id: 'b1', goals: Object.keys(goals), host: 'h-1', state: 'placed', at: NOW.toISOString(), dir: '/synthetic' } } : {}, pregates: {} }));
  return dir;
}

function basePorts(over: { roster?: (v: string) => readonly string[]; boardList: (v: string) => BoardItem[] | { error: string }; boards?: () => string[]; cellLeases?: () => unknown }): ConductorPorts {
  return {
    boards: over.boards ?? (() => [V]),
    throughput: () => ({ lands: 9, target: 30 }),
    hosts: (purpose: string) => (purpose === 'ta-launch' ? ['h-1', 'h-2', 'h-3', 'h-4', 'h-5', 'h-6', 'h-7', 'h-8', 'h-9', 'h-10', 'h-11', 'h-12'] : []),
    preemptible: () => true,
    boardList: over.boardList,
    ...(over.roster ? { roster: over.roster } : {}),
    ...(over.cellLeases ? { cellLeases: over.cellLeases } : {}),
    readBatch: () => null, mergedOnMain: () => false,
  } as unknown as ConductorPorts;
}

async function readList(dir: string, ports: ConductorPorts, now = NOW): Promise<{ file: Record<string, any>; events: Array<Record<string, any>> }> {
  rmSync(join(dir, 'conductor.lock'), { force: true });
  await nodeRead({ dir, ports, now, runId: 'sim', policy: loadFleetConductorPolicy(), cellBusy: loadCellBusyPolicy() } as ConductorDeps);
  const file = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as Record<string, any>;
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, any>);
  return { file, events };
}

const ids = (file: Record<string, any>): string[] => (file.candidates ?? []).map((c: { id: string }) => c.id);

function bigContract(id: string): GoalContract {
  const proof = { kind: 'sim' as const, ref: `fleet/${id}`, status: 'new' as const };
  return {
    contract: 'goal-contract@1',
    sim: { device: 'fleet', status: 'exists' },
    core: [1, 2, 3, 4].map(n => ({ id: `C${n}`, claim: `${id} core behaviour ${n}`, security4: 'none' as const, proof })),
    edges: [
      { id: 'E1', case: 'input outside the done-when keeps today\'s result', expect: 'pinned' as const, proof },
      { id: 'E2', case: 'the user screen shows one line on an empty list', expect: 'fixed' as const, proof },
      { id: 'E3', case: 'the CLI prints one line when the queue is empty', expect: 'fixed' as const, proof },
      { id: 'E4', case: 'ledger rows keep their order after a rename', expect: 'pinned' as const, proof },
      { id: 'E5', case: 'a member who signs in twice sees one session', expect: 'fixed' as const, proof },
      { id: 'E6', case: 'the cache file is rewritten atomically', expect: 'pinned' as const, proof },
    ],
    universe: [{ id: 'U1', universe: 'test', event: `a synthetic event reaches ${id}'s real entry point`, proof }],
  };
}
const BIG_FILES = ['src/a/one.ts', 'src/a/two.ts', 'src/b/three.ts', 'src/b/four.ts', 'src/c/five.ts', 'src/c/six.ts', 'src/d/seven.ts', 'src/d/eight.ts'];

// FLEET-GOAL-SPLIT-CORE-EDGE trial (the door that takes or refuses the part cells) — same shape as the split scene's.
async function splitTrial(ctx: SimWorldScenarioContext, name: string, item: BoardItem, door: 'take' | 'refuse', rewrite = false) {
  const cells: EdgeCell[] = [], launches: string[][] = [];
  const ports: ConductorPorts = {
    boards: () => ['0.4.13'], throughput: () => ({ lands: 0, target: 30 }), boardList: () => [{ ...item }], boardSet: () => true,
    brain: async () => null, hosts: (purpose) => (purpose === 'ta-launch' ? ['hand-a'] : []), accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_h: string, _b: string, goals: readonly BatchGoalRow[]) => { launches.push(goals.map(g => g.id)); return { ok: true, detail: 'launched' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    cellAdd: (c: EdgeCell) => { if (door === 'refuse') return false; cells.push(c); return 'added'; },
  };
  const d: ConductorDeps = { now: NOW, dir: join(ctx.universeRoot, name), runId: name, policy: loadFleetConductorPolicy(), ports, goalSize: loadGoalSizePolicy() };
  mkdirSync(d.dir, { recursive: true });
  await nodeRead(d); nodeRoute(d); await nodeWrite(d); nodeVerify(d); nodePlace(d);
  if (rewrite) {
    const l = readLedger(d); const row = l.goals[item.id]!;
    row.status = 'routed'; delete row.goal; row.contract = item.contract as unknown as GoalContract;
    writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(l));
    await nodeWrite(d);
  }
  const g = readLedger(d).goals[item.id];
  const parsed = contractFromDocument(g?.goal ?? '');
  const c = 'value' in parsed ? parsed.value : null;
  const events = readFileSync(join(d.dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"core-edge-split"')).length;
  const out = { placed: launches.flat(), core: c?.core.map(r => r.id) ?? [], edges: c?.edges.map(r => r.id) ?? [],
    cells: cells.map(x => x.id), events };
  ctx.recorder.event('brd.core-edge-split', { trial: name, ...out });
  return out;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRD-FEEDS-THE-READY-LIST',
  title: 'BRD keeps a ready list in the order of the roster, and what the fleet could not do comes back to BRD',
  async run(ctx) {
    const root = ctx.universeRoot;
    const p = loadFleetConductorPolicy();
    assert.ok(p.board.roster?.follow, 'the shipped policy follows the roster (ROSTER-SUPPLY-FOLLOW-RANK)');

    // C1 — the first ranked cells of the roster are the first of the list, in that order, each candidate carrying its roster place.
    const c1ids = Array.from({ length: 12 }, (_, i) => `R-${String(i + 1).padStart(2, '0')}`);
    const c1dir = seedDir(root, 'c1-roster-order');
    const c1 = await readList(c1dir, basePorts({ roster: () => c1ids, boardList: () => c1ids.map(id => cell(id)) }));
    const c1list = ids(c1.file);
    assert.ok(c1list.length >= 3, `C1 the ready list is written (saw ${JSON.stringify(c1list)})`);
    assert.ok(same(c1list, c1ids.slice(0, c1list.length)), `C1 the list keeps the roster order: ${JSON.stringify(c1list)}`);
    if (c1list.length >= 10) assert.ok(same(c1list.slice(0, 10), c1ids.slice(0, 10)), 'C1 the first ten cells of the roster are the first ten of the list');
    const ranks = (c1.file.candidates ?? []).map((c: { rosterRank?: number }) => c.rosterRank).filter((r: number | undefined) => typeof r === 'number');
    assert.ok(ranks.length === c1list.length && ranks.every((r: number, i: number) => r === i), `C1 every candidate carries its roster place for the fleet to start in that order: ${JSON.stringify(ranks)}`);

    // C2 — a landed, running, held or overlapping cell is not in the list.
    const store = fileLeaseStore(join(root, 'c2', 'nexus', 'cell-writer-leases.jsonl'));
    // The writer lease is a real-clock mechanism: the conductor's lease port takes no argument (the
    // real default is `() => liveCellLeases(stateRoot)` on the wall clock), so a lease stamped at
    // the fixed sim `now` ages out the moment the wall clock passes its silence window — the scene
    // would go red at a wall-clock time, not at a contract change. A seat acquires its lease at the
    // real now; the scene does the same, so the lease is live for its silence window however late
    // the scene runs (the fleet still reads it through the port exactly as production does).
    acquireLease(store, { version: V, cell: 'R-OVER', seat: 'HAND-7', worktree: join(root, 'c2'), head: 'unknown', nowMs: Date.now() }, 45);
    const c2dir = seedDir(root, 'c2-not-in-list', { 'R-RUN': placed('R-RUN') });
    const c2 = await readList(c2dir, basePorts({
      roster: () => ['R-LAND', 'R-RUN', 'R-HELD', 'R-OVER', 'R-FREE'],
      boardList: () => [cell('R-LAND', { status: 'green' }), cell('R-RUN'), cell('R-HELD', { status: 'hold' }), cell('R-OVER'), cell('R-FREE')],
      cellLeases: () => liveCellLeases(join(root, 'c2')),
    }));
    assert.ok(same(ids(c2.file), ['R-FREE']), `C2 only the ready cell is in the list: ${JSON.stringify(ids(c2.file))}`);
    const c2skips = c2.events.find(e => e.kind === 'cell-busy-skip')?.skipped ?? {};
    assert.ok(Object.keys(c2skips).includes('R-OVER'), `C2 the overlapping cell carries its reason: ${JSON.stringify(c2skips)}`);

    // C3 — a goal refused as too large comes back as parts and the whole is not started again.
    const base = { status: 'yellow', priority: 'P0', owner: 'TC', dispatchKind: 'code' } as const;
    const big: BoardItem = { ...base, id: 'BIG-ONE', title: `BIG-ONE — eight files ${BIG_FILES.join(' ')}`, doneCriterion: 'BIG-ONE works', contract: bigContract('BIG-ONE') };
    const a = await splitTrial(ctx, 'big', big, 'take');
    assert.ok(same(a.placed, ['BIG-ONE']), `C3 the core part starts: ${JSON.stringify(a.placed)}`);
    assert.ok(same(a.core, ['C1', 'C2', 'C3', 'C4']) && same(a.edges, ['E1']), `C3 the whole contract never runs as one goal: core ${JSON.stringify(a.core)} edges ${JSON.stringify(a.edges)}`);
    assert.ok(same(a.cells, ['BIG-ONE-EDGE-E2', 'BIG-ONE-EDGE-E3', 'BIG-ONE-EDGE-E5']), `C3 the refused size comes back as part cells: ${JSON.stringify(a.cells)}`);
    const r = await splitTrial(ctx, 'rewrite', { ...big, id: 'BIG-FIVE', title: `BIG-FIVE — one file src/a/one.ts`, contract: bigContract('BIG-FIVE') }, 'take', true);
    assert.ok(same([...new Set(r.cells)], ['BIG-FIVE-EDGE-E2', 'BIG-FIVE-EDGE-E3', 'BIG-FIVE-EDGE-E5']), `C3 the whole is not started again — a rewrite asks only the same parts: ${JSON.stringify(r.cells)}`);

    // C4 — forty unreadable letters do not keep the list from being written: garbage rows with no readable cell content
    // (no contract, a forty-letter unreadable title) are named as skipped, and the list is still written.
    const garbage = Array.from({ length: 40 }, (_, i) => ({ id: `@#%${'§'.repeat(9)}${i}`, title: '§'.repeat(40), status: 'yellow', priority: 'P0', dispatchKind: 'code' } as BoardItem));
    const c4dir = seedDir(root, 'c4-forty-unreadable');
    const c4 = await readList(c4dir, basePorts({ roster: () => ['R-GOOD-1', 'R-GOOD-2'], boardList: () => [...garbage, cell('R-GOOD-1'), cell('R-GOOD-2')] }));
    assert.ok(same(ids(c4.file), ['R-GOOD-1', 'R-GOOD-2']), `C4 forty unreadable rows do not keep the list from being written: ${JSON.stringify(ids(c4.file))}`);
    assert.ok((c4.file.skipped?.['Skipped (missing contract)'] ?? 0) >= 40, `C4 the unreadable rows are named, not silent: ${JSON.stringify(c4.file.skipped)}`);

    // E1 — the roster changes in the middle of a tick run: the next list follows the new order.
    let order = ['R-A', 'R-B', 'R-C'];
    const e1dir = seedDir(root, 'e1-roster-changes');
    const e1a = await readList(e1dir, basePorts({ roster: () => order, boardList: () => order.map(id => cell(id)) }));
    assert.ok(same(ids(e1a.file), ['R-A', 'R-B', 'R-C']), `E1 the first list follows the first roster: ${JSON.stringify(ids(e1a.file))}`);
    order = ['R-C', 'R-A', 'R-B'];
    const e1b = await readList(e1dir, basePorts({ roster: () => order, boardList: () => order.map(id => cell(id)) }));
    assert.ok(same(ids(e1b.file), ['R-C', 'R-A', 'R-B']), `E1 the list follows the changed roster: ${JSON.stringify(ids(e1b.file))}`);

    // E2 — the board cannot be read (the conductor ledger behind the list is unreadable): the read fails, the last
    // good list stays on disk and says its age (its `at`) — never an invented empty list.
    const e2dir = seedDir(root, 'e2-board-unreadable');
    const e2ports = basePorts({ roster: () => ['R-A', 'R-B'], boardList: () => [cell('R-A'), cell('R-B')] });
    const e2good = await readList(e2dir, e2ports, NOW);
    assert.ok(ids(e2good.file).length === 2, `E2 the good list is written first: ${JSON.stringify(ids(e2good.file))}`);
    const before = readFileSync(join(e2dir, 'candidates.json'), 'utf8');
    rmSync(join(e2dir, 'conductor.lock'), { force: true });
    writeFileSync(join(e2dir, 'ledger.json'), '{corrupt');
    let e2threw = '';
    try { await nodeRead({ dir: e2dir, ports: e2ports, now: new Date(+NOW + 30 * 60_000), runId: 'sim2', policy: loadFleetConductorPolicy(), cellBusy: loadCellBusyPolicy() } as ConductorDeps); }
    catch (e) { e2threw = String(e); }
    assert.ok(/unreadable conductor ledger/i.test(e2threw), `E2 a board that cannot be read fails the read, it is not an empty list: ${e2threw.slice(0, 120)}`);
    const after = readFileSync(join(e2dir, 'candidates.json'), 'utf8');
    assert.ok(before === after, 'E2 the last good list stays');
    assert.ok(JSON.parse(after).at === NOW.toISOString(), `E2 the kept list says its age: ${JSON.parse(after).at}`);

    // E3 — BRD is dead (the roster cannot be read): the fleet goes on alone, by priority.
    const e3dir = seedDir(root, 'e3-brd-dead');
    const e3 = await readList(e3dir, basePorts({ roster: () => { throw new Error('BRD is dead'); }, boardList: () => [cell('R-P0'), cell('R-P2', { priority: 'P2' })] }));
    assert.ok(ids(e3.file).includes('R-P0'), `E3 the fleet goes on alone without the roster: ${JSON.stringify(ids(e3.file))}`);
    assert.ok(!ids(e3.file).includes('R-P2'), 'E3 the priority discipline holds without the roster: the P2 cell is not started');
    assert.ok(e3.file.errors?.roster, `E3 the dead roster is named, not hidden: ${JSON.stringify(e3.file.errors)}`);
    assert.ok(e3.events.some(e => e.kind === 'roster-unavailable'), 'E3 the roster-unavailable event reaches BRD');

    // E4 — one cell waits for another that is not in the version: it is not in the list, and BRD is told.
    const e4dir = seedDir(root, 'e4-waits-outside-version');
    const e4 = await readList(e4dir, basePorts({ roster: () => ['R-WAIT', 'R-GO'], boardList: () => [cell('R-WAIT', { predecessors: ['NOT-IN-VERSION'] }), cell('R-GO')] }));
    assert.ok(!ids(e4.file).includes('R-WAIT'), `E4 a cell waiting for a cell that is not in the version is not in the list: ${JSON.stringify(ids(e4.file))}`);
    assert.ok(ids(e4.file).includes('R-GO'), 'E4 the cell behind it still goes');
    const blocked = e4.events.filter(e => e.kind === 'roster-blocked');
    assert.ok(blocked.length >= 1 && JSON.stringify(blocked).includes('R-WAIT'), `E4 the wait reaches BRD as a roster-blocked row: ${JSON.stringify(blocked).slice(0, 300)}`);

    ctx.recorder.event('brd-feeds-the-ready-list', {
      c1: `the list follows the roster (${c1list.join(',')})`, c2: 'landed·running·held·overlapping are not in the list',
      c3: 'too large comes back as parts', c4: 'forty unreadable rows did not stop the list',
      e1: 'the list followed the changed roster', e2: 'the last good list stayed and said its age',
      e3: 'the fleet went on alone', e4: 'the wait outside the version reached BRD',
    });
    return { ok: true };
  },
}];
