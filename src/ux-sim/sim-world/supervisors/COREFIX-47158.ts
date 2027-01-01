import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeRoute, readLedger, releaseLock, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

async function runCase(root: string, state: 'MERGED' | 'CLOSED' | 'UNKNOWN' | 'REOPENED') {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T01:00:00Z');
  const id = 'SIM-STALE-CLOSED';
  const goal = { id, version: 'sim', title: id, done: 'works', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'done', attempts: 1, at: '2026-12-01T00:00:00Z', triedHosts: [], pr: 234 } as GoalRow;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'pr-terminal.json'), JSON.stringify({ 234: { state: 'CLOSED', at: Date.parse('2026-12-01T00:00:00Z') } }));
  let calls = 0;
  const ports = {
    boards: () => ['sim'], boardList: () => [{ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'works', dispatchKind: 'code', contract: simCellContract(id) }], roster: () => [id],
    hosts: () => ['sim-host'], throughput: () => ({ lands: 0, target: 2 }),
    openPrsStrict: () => ({ prs: [], fetchedAt: +now + 100 }), mergedPrs: () => new Set<number>(),
    prView: () => { calls++; return state === 'UNKNOWN' ? null : { state: state === 'REOPENED' ? (calls === 1 ? 'CLOSED' : 'MERGED') : state }; },
  } as unknown as ConductorPorts;
  const policy = loadFleetConductorPolicy();
  const d = { dir, now, runId: 'corefix-47158', ports, policy } as ConductorDeps;
  await nodeRead(d);
  const snapshot = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
  nodeRoute(d);
  const result = { status: readLedger(d).goals[id]?.status, candidate: snapshot.candidates.some((c: { id: string }) => c.id === id), calls };
  return result;
}

/** Two reads of one goal that stays done. The clock moves forward. Each open snapshot is taken
 *  before that read — the order a conductor tick actually has. The first read has no cached
 *  answer, asks once, and records CLOSED; the cell is a candidate and the route takes it.
 *  The second read sees the same done row. Its snapshot is older than a check stamped at the
 *  read's own clock, so that stamp holds the cell forever. The closed check must stay older
 *  than the snapshot: the cell is a candidate again and the route takes it again. */
async function twoTicks(root: string, listAge = 10_000, apart = 60_000) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const t0 = Date.parse('2026-12-23T02:00:00Z');
  const id = 'SIM-TWO-TICKS';
  const ended = () => ({ id, version: 'sim', title: id, done: 'works', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'done', attempts: 1, at: '2026-12-01T00:00:00Z', triedHosts: [], pr: 55273 } as GoalRow);
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: ended() }, batches: {}, pregates: {} }));
  let fetchedAt = t0 - 30_000;
  const ports = {
    boards: () => ['sim'], boardList: () => [{ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'works', dispatchKind: 'code', contract: simCellContract(id) }], roster: () => [id],
    hosts: () => ['sim-host'], throughput: () => ({ lands: 0, target: 2 }),
    openPrsStrict: () => ({ prs: [], fetchedAt }), mergedPrs: () => new Set<number>(),
    prView: () => ({ state: 'CLOSED' }),
  } as unknown as ConductorPorts;
  const policy = loadFleetConductorPolicy();
  const once = async (at: number) => {
    const before = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, GoalRow> };
    before.goals[id] = ended();
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(before));
    fetchedAt = at - listAge;
    const d = { dir, now: new Date(at), runId: `corefix-47158-${at}`, ports, policy } as ConductorDeps;
    await nodeRead(d);
    const snapshot = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates?: { id: string }[]; released?: string[] };
    const routed = nodeRoute(d);
    releaseLock(d);   // the round is over
    return {
      candidate: (snapshot.candidates ?? []).some(c => c.id === id) && (snapshot.released ?? []).includes(id),
      status: routed.routed && typeof routed.routed === 'object' && id in routed.routed && Reflect.get(routed.routed, id) ? readLedger(d).goals[id]?.status ?? 'missing' : 'held',
    };
  };
  const first = await once(t0);
  const second = await once(t0 + apart);
  return { tick1Candidate: first.candidate, tick1Status: first.status, tick2Candidate: second.candidate, tick2Status: second.status };
}

/** More closed pull requests than one round may ask: the cells of the present board are asked first, whatever their number. */
async function presentBoardFirst(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T02:00:00Z'), policy = loadFleetConductorPolicy(), n = policy.board.confirmClosedPerTick, asked: number[] = [];
  const goal = (id: string, version: string, pr: number) => [id, { id, version, title: id, done: 'works', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'done', attempts: 1, at: '2026-12-01T00:00:00Z', triedHosts: [], pr }];
  const goals = Object.fromEntries([...Array.from({ length: n }, (_, i) => goal(`OLDER-${i}`, 'older', 100 + i)), goal('PRESENT', 'sim', 900)]);
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  const ports = { boards: () => ['sim'], boardList: () => [], roster: () => [], hosts: () => ['sim-host'], throughput: () => ({ lands: 0, target: 2 }),
    openPrsStrict: () => ({ prs: [], fetchedAt: +now - 300_000 }), mergedPrs: () => new Set<number>(), prView: (pr: number) => { asked.push(pr); return { state: 'CLOSED' }; } } as unknown as ConductorPorts;
  await nodeRead({ dir, now, runId: 'corefix-47158-order', ports, policy } as ConductorDeps);
  return { asked: asked.length, limit: n, first: asked[0] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47158', title: 'An old CLOSED answer cannot reopen a merged goal',
  async run(ctx) {
    const merged = await runCase(join(ctx.universeRoot, 'merged'), 'MERGED');
    const closed = await runCase(join(ctx.universeRoot, 'closed'), 'CLOSED');
    const unknown = await runCase(join(ctx.universeRoot, 'unknown'), 'UNKNOWN');
    const reopened = await runCase(join(ctx.universeRoot, 'reopened'), 'REOPENED');
    const errors: string[] = [];
    for (const part of ['C1', 'U1']) if (merged.status !== 'done' || merged.candidate || merged.calls < 1) errors.push(`${part}: merged goal must stay done and be checked, expected done/false/checked, observed ${merged.status}/${merged.candidate}/${merged.calls}`);
    if (closed.status !== 'routed' || !closed.candidate || closed.calls < 1 || unknown.status !== 'done' || unknown.candidate || unknown.calls < 1) errors.push(`E1: current closed must route and unknown must stay done, expected routed/true/checked and done/false/checked, observed ${closed.status}/${closed.candidate}/${closed.calls} and ${unknown.status}/${unknown.candidate}/${unknown.calls}`);
    if (reopened.status !== 'done' || reopened.calls !== 2) errors.push(`U1-route: PR merged after read must stay done with two checks, expected done/2, observed ${reopened.status}/${reopened.calls}`);
    const held = await twoTicks(join(ctx.universeRoot, 'two-ticks'));
    if (!held.tick1Candidate || held.tick1Status !== 'routed' || !held.tick2Candidate || held.tick2Status !== 'routed') errors.push(`C1-ticks: a closed goal confirmed on tick 1 must be a candidate and routed again on tick 2, expected true/routed and true/routed, observed ${held.tick1Candidate}/${held.tick1Status} and ${held.tick2Candidate}/${held.tick2Status}`);
    // The list of open PRs is five minutes old at every read, as on 1 January: the next list, read after the check, lets the cell go.
    const oldList = await twoTicks(join(ctx.universeRoot, 'old-list'), 300_000, 600_000);
    if (oldList.tick1Candidate || oldList.tick1Status !== 'held' || !oldList.tick2Candidate || oldList.tick2Status !== 'routed') errors.push(`C1-old-list: held on the first read and routed on the second, observed ${JSON.stringify(oldList)}`);
    const order = await presentBoardFirst(join(ctx.universeRoot, 'order'));
    if (order.first !== 900 || order.asked !== order.limit) errors.push(`C1-order: the present board's pull request first and no more than the limit, observed ${JSON.stringify(order)}`);
    ctx.recorder.event('corefix-47158', { merged, closed, unknown, reopened, held, oldList, order });
    return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
  },
}];
