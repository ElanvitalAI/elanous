// CLOSED-CELLS-COME-BACK: the actual read node, with only its outside world faked.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeRead, nodeRoute, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from './cell-contract.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function comebackScene(root: string, installedAt: string | null = '2026-12-23T00:00:00.000Z') {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const at = '2026-12-12T00:00:00.000Z', now = new Date('2026-12-23T01:00:00.000Z');
  const special = ['RETURN-CELL', 'FAILED-CELL', 'DONE-CELL', 'TWICE-CELL', 'DOCTOR-CELL', 'HUMAN-CELL', 'NAMED-CELL', 'MAIN-CELL', 'OPEN-CELL', 'SPLIT-CELL', 'NO-TEXT-CELL', 'REAUTHOR-CELL'];
  const ids = ['FU-MAIN-FIRST', 'BOOTH-EDIT-SAMPLE-APP', ...special, ...Array.from({ length: 25 }, (_, i) => `LIMIT-CELL-${String(i).padStart(2, '0')}`)];
  const goals: Record<string, GoalRow> = {};
  const outcomes = [] as Array<{ goal: string; class: string; cause: string; reason: string }>;
  const cells: BoardItem[] = [];
  for (const id of ids) {
    const cause = id === 'HUMAN-CELL' ? 'human-decision' : id === 'NAMED-CELL' ? 'unnamed' : id === 'SPLIT-CELL' || id === 'NO-TEXT-CELL' ? 'needs-decompose' : id === 'REAUTHOR-CELL' ? 'contract' : id === 'FAILED-CELL' ? 'green-said-not-run' : 'relay-nothing-to-ship';
    goals[id] = { id, version: 'sim', title: id, done: 'works', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: cause, status: 'carded', attempts: 3, at, progressAt: at, cls: id === 'NAMED-CELL' ? 'child-needs-decision' : cause, summary: cause, goal: `Synthetic goal ${id}\n\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify(simCellContract(id))}\n\`\`\``, contract: simCellContract(id), triedHosts: [], ...(id === 'DOCTOR-CELL' ? { doctored: [{ at: '2026-12-13T00:00:00.000Z', cause, way: 'again' }] } : {}) } as GoalRow;
    if (id === 'NO-TEXT-CELL') goals[id]!.goal = '';
    if (id === 'FAILED-CELL') goals[id]!.status = 'failed';
    if (id === 'DONE-CELL') { goals[id]!.status = 'done'; goals[id]!.pr = 234; }
    outcomes.push({ goal: id, class: 'failed', cause, reason: cause });
    if (id === 'TWICE-CELL' || id === 'DOCTOR-CELL') outcomes.push({ goal: id, class: 'failed', cause, reason: cause });
    cells.push({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'works', dispatchKind: 'code', contract: simCellContract(id) });
  }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: { old: { id: 'old', at, finishedAt: at, outcomes } }, pregates: {} }));
  writeFileSync(join(dir, 'pr-terminal.json'), JSON.stringify({ '234': { state: 'CLOSED', at: Date.parse(at) } }));
  const ports = { boards: () => ['sim'], boardList: () => cells, roster: () => ids, hosts: () => [], throughput: () => ({ lands: 0, target: 30 }),
    openPrsStrict: () => ({ prs: [], fetchedAt: +now }), mergedPrs: () => new Set<number>(),
    boardDedup: () => ({ mainLog: 'fleet: MAIN-CELL (#123)', openPrCells: new Set(['OPEN-CELL']) }), comebackInstallAt: () => installedAt } as unknown as ConductorPorts;
  const d = { dir, runId: 'comeback-scene', now, ports, policy: loadFleetConductorPolicy() } as ConductorDeps;
  await nodeRead(d);
  const ledger = readLedger(d), after = ledger.goals;
  const statuses = Object.fromEntries(ids.map(id => [id, after[id]?.status]));
  const histories = after['RETURN-CELL']?.failureHistory;
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(e => e.kind === 'closed-comeback');
  const event = events()[0];
  // Model the returned cell closing again before another installation: it must not be admitted a second time.
  after['RETURN-CELL']!.status = 'carded';
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  await nodeRead(d);
  const secondEvent = events().at(-1), said = events().length;
  // Nothing changed since: the same held cells are not written a third time.
  await nodeRead(d); await nodeRead(d);
  const repeated = events().slice(said).flatMap(e => Object.keys(e.held)).filter(id => !id.startsWith('LIMIT-CELL-'));
  // Every closed cell leaves, then one of them closes again: the leaving is said, and so is the return.
  const full = readLedger(d); writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ ...full, goals: {} })); await nodeRead(d);
  const emptied = (events().at(-1)?.gone ?? []).includes('HUMAN-CELL');
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(full)); await nodeRead(d);
  const back = events().at(-1)?.held?.['HUMAN-CELL'] !== undefined;
  return { statuses, histories, event, secondStatus: readLedger(d).goals['RETURN-CELL']?.status, secondEvent,
    repeated, emptied, back };
}

/** One round without a new install: what came back at once before still does, and a person's cell does not. */
export async function sameInstallRound(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const at = '2026-12-22T00:00:00.000Z', now = new Date('2026-12-23T01:00:00.000Z'), ids = ['CLOSED-PR-CELL', 'NAMED-NOW-CELL', 'PERSON-CELL'];
  const row = (id: string, more: Partial<GoalRow>): GoalRow => ({ id, version: 'sim', title: id, done: 'works', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: 'x', status: 'carded', attempts: 0, at, progressAt: at,
    summary: 'mission startup failed before receipt', goal: `Synthetic goal ${id}`, contract: simCellContract(id), triedHosts: [], ...more } as GoalRow);
  const goals = Object.fromEntries([row(ids[0]!, { status: 'failed', pr: 234 }), row(ids[1]!, { cls: 'unclassified' }), row(ids[2]!, { cls: 'child-needs-decision' })].map(g => [g.id, g]));
  const cells = ids.map(id => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'works', dispatchKind: 'code', contract: simCellContract(id) })) as BoardItem[];
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'pr-terminal.json'), JSON.stringify({ '234': { state: 'CLOSED', at: +now } }));
  const ports = { boards: () => ['sim'], boardList: () => cells, boardSet: () => true, roster: () => ids, hosts: () => ['sim-host'], batchHost: () => ({ hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 }), brain: async () => null, readBatch: () => null, pregatePoll: () => null, prReady: () => false, loadPerCpu: () => 0.03, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    throughput: () => ({ lands: 0, target: 30 }), openPrsStrict: () => ({ prs: [], fetchedAt: +now + 30_000 }), mergedPrs: () => new Set<number>(), prView: () => ({ state: 'CLOSED' }), mail: () => false,
    boardDedup: () => ({ mainLog: '', openPrCells: new Set<string>() }), comebackInstallAt: () => '2026-12-12T00:00:00.000Z' } as unknown as ConductorPorts;
  const d = { dir, runId: 'same-install', now, ports, policy: loadFleetConductorPolicy() } as ConductorDeps;
  await nodeRead(d); nodeRoute(d);
  return ids.map(id => readLedger(d).goals[id]?.status);
}

/** Repairs of a failure record, two installs in a row: closed record = no return and no goal written · reported again = it returns · an unread
 *  inbox changes nothing, the check before launch still ends the goal. */
export async function closedRecordRounds(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const at = '2026-12-12T00:00:00.000Z', key = (n: string): string => n.repeat(20), ids = ['A', 'B'].map(n => `FU-MAIN-${key(n)}`);
  const goals = Object.fromEntries(ids.map(id => [id, { id, version: 'sim', title: id, done: 'green', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: 'Failure record closed: test green', status: id.endsWith('A') ? 'carded' : 'done', attempts: 0, at, progressAt: at,
    cls: 'unnamed', summary: '', goal: `Synthetic goal ${id}`, contract: simCellContract(id), triedHosts: [] } as unknown as GoalRow]));
  const cells = ids.map(id => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'green', dispatchKind: 'code', contract: simCellContract(id) })) as BoardItem[];
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  const round = async (installedAt: string, status: Record<string, string>) => {
    const ports = { boards: () => ['sim'], boardList: () => cells, roster: () => ids, hosts: () => [], throughput: () => ({ lands: 0, target: 30 }), openPrsStrict: () => ({ prs: [], fetchedAt: Date.parse(installedAt) }), mergedPrs: () => new Set<number>(), boardSet: () => true, mail: () => false,
      failureFacts: () => new Map(Object.entries(status).map(([k, s]) => [key(k), { status: s, line: 'a test fails on main', proof: 'test green' }])),
      boardDedup: () => ({ mainLog: '', openPrCells: new Set<string>() }), comebackInstallAt: () => installedAt } as unknown as ConductorPorts;
    const d = { dir, runId: installedAt, now: new Date(Date.parse(installedAt) + 3_600_000), ports, policy: loadFleetConductorPolicy() } as ConductorDeps;
    await nodeRead(d); nodeRoute(d);   // the route node must not take a closed one up again either
    return ids.map(id => { const g = readLedger(d).goals[id]!; return `${g.status}:${g.reauthors ?? 0}`; });
  };
  return { closed: await round('2026-12-23T00:00:00.000Z', { A: 'closed', B: 'closed' }), again: await round('2026-12-24T00:00:00.000Z', { A: 'closed', B: 'open' }) };
}

/** GREEN-REPAIR-RESTS: main repairs whose test was green on main, and a new install. A = nobody reported it since · B = reported again after the
 *  green · C = already brought back and waiting (no time of its green on file) · D = the inbox does not say when. `unread` = no inbox at all. */
export async function greenRepairRounds(root: string) {
  const key = (n: string): string => n.repeat(20), names = ['A', 'B', 'C', 'D'], ids = names.map(n => `FU-MAIN-${key(n)}`);
  const at = '2026-12-12T00:00:00.000Z', installedAt = '2026-12-23T00:00:00.000Z', green = Date.parse('2026-12-14T00:00:00.000Z');
  const cells = ids.map(id => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: 'green', dispatchKind: 'code', contract: simCellContract(id) })) as BoardItem[];
  const round = async (name: string, reports: Record<string, { submitted?: number; lastSeen?: number }> | null) => {
    const dir = join(root, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const goals = Object.fromEntries(ids.map(id => [id, { id, version: 'sim', title: id, done: 'green', kind: 'main-red', world: 'fleet', priority: 'P0', route: 'goal', why: 'x', status: id.endsWith('C') ? 'verified' : 'done', attempts: 0, at, progressAt: at,
      cls: 'unnamed', summary: '', goal: `Synthetic goal ${id}`, contract: simCellContract(id), triedHosts: [], greenReceipt: 'test green 3 pass 0 fail', ...(id.endsWith('C') ? { inboxLaunchedAt: '2026-12-13T00:00:00.000Z' } : { greenAt: new Date(green).toISOString() }) } as unknown as GoalRow]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    const ports = { boards: () => ['sim'], boardList: () => cells, roster: () => ids, hosts: () => [], throughput: () => ({ lands: 0, target: 30 }), openPrsStrict: () => ({ prs: [], fetchedAt: Date.parse(installedAt) }), mergedPrs: () => new Set<number>(),
      failureFacts: () => { if (!reports) throw new Error('inbox away'); return new Map(Object.entries(reports).map(([k, s]) => [key(k), { status: 'routed', line: 'a test fails on main', ...s }])); },
      boardDedup: () => ({ mainLog: '', openPrCells: new Set<string>() }), comebackInstallAt: () => installedAt } as unknown as ConductorPorts;
    const d = { dir, runId: name, now: new Date(Date.parse(installedAt) + 3_600_000), ports, policy: loadFleetConductorPolicy() } as ConductorDeps;
    await nodeRead(d);
    return ids.map(id => readLedger(d).goals[id]!.status).join();
  };
  const once = Date.parse(at);
  return { read: await round('read', { A: { submitted: once }, B: { submitted: once, lastSeen: green + 1 }, C: { submitted: once }, D: {} }), unread: await round('unread', null) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOSED-CELLS-COME-BACK', title: 'Closed cells return after a new install',
  async run(ctx) {
    const r = await comebackScene(join(ctx.universeRoot, 'installed'));
    const unread = await comebackScene(join(ctx.universeRoot, 'unread'), null);
    const old = await comebackScene(join(ctx.universeRoot, 'old'), '2026-12-12T00:00:00.000Z');
    const round = await sameInstallRound(join(ctx.universeRoot, 'round'));
    const records = await closedRecordRounds(join(ctx.universeRoot, 'records'));
    const greens = await greenRepairRounds(join(ctx.universeRoot, 'greens'));
    ctx.recorder.event('closed-comeback-proof', { records, greens, returned: r.event?.returned, held: r.event?.held, unread: unread.event?.heldCounts, round });
    const s = r.statuses, returned = Object.keys(r.event?.returned ?? {}).length;
    const ok = JSON.stringify(greens) === '{"read":"done,routed,done,routed","unread":"routed,routed,routed,routed"}' && JSON.stringify(records) === '{"closed":["carded:0","done:0"],"again":["carded:0","routed:1"]}' && JSON.stringify(round) === '["routed","routed","carded"]' && s['FU-MAIN-FIRST'] === 'carded' && s['BOOTH-EDIT-SAMPLE-APP'] === 'carded' && r.event?.held?.['BOOTH-EDIT-SAMPLE-APP']?.endsWith(':skip-list')
      && s['RETURN-CELL'] === 'routed' && s['FAILED-CELL'] === 'routed' && s['DONE-CELL'] === 'done' && s['TWICE-CELL'] === 'carded' && s['DOCTOR-CELL'] === 'routed' && s['HUMAN-CELL'] === 'carded' && s['NAMED-CELL'] === 'carded' && s['MAIN-CELL'] === 'carded' && s['OPEN-CELL'] === 'carded' && s['SPLIT-CELL'] === 'verified' && s['NO-TEXT-CELL'] === 'carded' && s['REAUTHOR-CELL'] === 'routed' && returned === 20 && r.histories?.includes('relay-nothing-to-ship') && r.secondStatus === 'carded' && r.repeated.length === 0 && r.emptied && r.back && r.secondEvent?.held?.['HUMAN-CELL'] === undefined && r.secondEvent?.held?.['RETURN-CELL'] === 'relay-nothing-to-ship:already-this-install' && Object.keys(unread.event?.returned ?? {}).length === 0 && unread.event?.heldCounts?.['relay-nothing-to-ship:install-unmeasured'] > 0 && Object.keys(old.event?.returned ?? {}).length === 0 && old.event?.heldCounts?.['relay-nothing-to-ship:no-new-install'] > 0 && r.event?.heldCounts?.['relay-nothing-to-ship:doctor-needed'] === 1 && r.event?.returnedCounts?.['relay-nothing-to-ship:retry'] > 0;
    return ok ? { ok: true as const } : simWorldFailure('closed-comeback mismatch', JSON.stringify({ records, greens, round, r, unread, old }));
  },
}];
