// GOAL-KEEPS-ITS-OPEN-PR — a goal whose own pull request is still open is not started again.
// On 12-29 one finding opened 12 pull requests in a day: the title says the goal in words, so no reader of titles knew the cell was busy.
// Drives the shipped read and route nodes of the fleet conductor with recorded ports.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import { loadFleetConductorPolicy, nodeRead, nodeRoute, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-29T14:00:00Z');
const HOUR = 3_600_000;
const row = (id: string, status: GoalRow['status'], pr: number | null, more: Partial<GoalRow> = {}): GoalRow => ({
  id, version: '0.4.32', kind: 'implement', world: 'ops', priority: 'P0', title: `Repair what the review found (${id.toLowerCase()})`, done: `${id} works`, route: 'goal',
  why: 'sim', status, attempts: 0, at: '2026-12-29T09:00:00.000Z', triedHosts: [], goal: '', ...(pr !== null ? { pr } : {}), ...more,
});
const replaced = (pr: number) => ({ status: 'done' as const, pr, at: '2026-12-29T08:00:00.000Z' });

async function round(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const goals: Record<string, GoalRow> = {
    'OPEN-FRESH': row('OPEN-FRESH', 'done', 9201),
    'OPEN-IN-REPAIR': row('OPEN-IN-REPAIR', 'done', 9202),
    'LAND-REPAIR-9202': row('LAND-REPAIR-9202', 'verified', null, { kind: 'repair' }),
    'OPEN-LEFT-ALONE': row('OPEN-LEFT-ALONE', 'done', 9203),
    'CLOSED-ONE': row('CLOSED-ONE', 'done', 9204),
    'WAITS-AGAIN': row('WAITS-AGAIN', 'routed', null, { retaken: replaced(9205) }),
    'WORKS-ON-ITS-PR': row('WORKS-ON-ITS-PR', 'routed', 9206, { retaken: replaced(9201) }),
    'OLDER-ONE-OPEN': row('OLDER-ONE-OPEN', 'done', 9207, { retakenHistory: [{ ...replaced(9208), attempts: 0, archivedAt: '2026-12-29T08:30:00.000Z' }] }),
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  const board = Object.keys(goals).filter(id => !id.startsWith('LAND-REPAIR-')).map(id => ({ id, title: goals[id]!.title, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, contract: simCellContract(id) }));
  const touched = (hours: number) => new Date(NOW.getTime() - hours * HOUR).toISOString();
  // Titles in words, as they are written since 12-28: none of them names its cell.
  const prs = ([[9201, 2], [9202, 60], [9203, 60], [9205, 2], [9206, 2], [9208, 2]] as const).map(([number, hours]) =>
    ({ number, title: 'Repair what the review of a landed change found', branch: `capsule/${number}`, body: '', state: 'OPEN', updatedAt: touched(hours) }));
  const host = { hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 };
  const ports = {
    boards: () => ['0.4.32'], throughput: () => ({ lands: 5, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
    hosts: () => ['sim-host'], batchHost: () => host, loadPerCpu: () => 0.03, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    brain: async () => null, launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
    prView: (pr: number) => (pr === 9204 || pr === 9207 ? { state: 'CLOSED', isDraft: false, head: 'h' } : null),
    openPrs: () => prs, openPrsStrict: () => ({ prs, fetchedAt: NOW.getTime() + 30_000 }), mergedPrs: () => new Set<number>(),
  } as unknown as ConductorPorts;
  const d = { dir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-open-pr', cellBusy: loadCellBusyPolicy() };
  await nodeRead(d); nodeRoute(d);
  const picked = (JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[] }).candidates.map(x => x.id).sort();
  const after = readLedger(d).goals;
  const said = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string; skipped?: Record<string, string>; dropped?: Record<string, string> }).filter(x => x.kind === 'cell-busy-skip');
  const why = Object.assign({}, ...said.map(x => ({ ...x.skipped, ...x.dropped }))) as Record<string, string>;
  return { picked, why, rows: Object.fromEntries(Object.entries(after).filter(([id]) => !id.startsWith('LAND-REPAIR-')).map(([id, g]) => [id, `${g.status} #${g.pr ?? '-'}`])) };
}

const EXPECTED = {
  picked: ['CLOSED-ONE', 'OPEN-LEFT-ALONE'],
  why: { 'OPEN-FRESH': 'open PR #9201', 'OPEN-IN-REPAIR': 'open PR #9202', 'WAITS-AGAIN': 'open PR #9205', 'OLDER-ONE-OPEN': 'open PR #9208' },
  rows: {
    'OPEN-FRESH': 'done #9201', 'OPEN-IN-REPAIR': 'done #9202', 'OPEN-LEFT-ALONE': 'routed #-', 'CLOSED-ONE': 'routed #-',
    'WAITS-AGAIN': 'done #9205', 'WORKS-ON-ITS-PR': 'routed #9206', 'OLDER-ONE-OPEN': 'done #9207',
  },
};
const sorted = (x: unknown): string => JSON.stringify(x, (_k, v: unknown) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-KEEPS-ITS-OPEN-PR',
  title: 'A goal whose own pull request is open waits for it; it starts again when that is closed, or left alone with no repair on its way',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = await round(mkdtempSync(join(ctx.universeRoot, 'open-pr-')));
    ctx.recorder.event('goal-keeps-its-open-pr', got);
    return sorted(got) === sorted(EXPECTED) ? { ok: true } : { ok: false, reason: 'a goal with an open pull request was started again', diff: `expected ${sorted(EXPECTED)} got ${sorted(got)}` };
  },
}];
