// SIM-WORLD supervisors · DSP-KPI-PICKABLE-HONEST (0.4.18 P0 · OP 12-17) — an ended conductor goal no longer holds its cell forever.
// 12-17 실측: 노랑 514 칸을 지휘자 원장 골이 막음(carded·PR 없음 249 · done·PR 열림 129 · done·PR 병합 93 · done·PR 닫힘 17 · 진행 22).
// Rule (in the read node · graph): a live goal holds · an ended goal (done · failed · carded) releases its cell only when its PR is known
// CLOSED unmerged (not open · not in the merged facts · CONFIRMED CLOSED by one cached gh view) · merged keeps it for the judge · facts unread keep it.
// Drives the REAL read ⊕ route nodes (nodeRead · nodeRoute) with recorded ports (no gh). Expectations are literals. No shadow mode.
//   C1  done goal · PR closed → released → picked → routed again (retaken keeps the old status ⊕ PR)
//   C2  carded goal · PR open → held (pr-open) · done goal · PR merged → held (merged · the judge's) · live goal → held
//   C3  not open ⊕ not in the merged facts → confirmed by one gh view (cached): CLOSED → released · MERGED (missing from the facts) →
//       held merged (never a duplicate goal) · no answer → held pr-unconfirmed
//   E1  open-PR snapshot unread → every ended goal holds (pr-unread) · nothing released
//   E2  the open snapshot is OLDER than the CLOSED check (a reopen could hide) → held pr-unconfirmed (r1b m1)
//   E3  a legacy row (retakenFrom) retaken → the archive holds BOTH ended rows whole (failureHistory · contract) · the ledger keeps a
//       light summary · the CLOSED answer is expired after its release (r1c m2)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeRoute, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-17T08:00:00Z');
const row = (id: string, status: string, pr: number | null) => ({ summary: `${id} ended`, attempts: 2, id, version: '0.4.18', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: `${id} works`, route: 'goal', why: 'sim', status, at: '2026-12-16T00:00:00.000Z', triedHosts: [], ...(pr ? { pr } : {}) });

async function tick(root: string, open: number[] | null, snapshotAt: number = NOW.getTime() + 30_000) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {
    'DONE-CLOSED': row('DONE-CLOSED', 'done', 9001), 'CARDED-OPEN': row('CARDED-OPEN', 'carded', 9002),
    'DONE-MERGED': row('DONE-MERGED', 'done', 9003), 'LIVE-PLACED': row('LIVE-PLACED', 'placed', null),
    'DONE-MERGED-UNCACHED': row('DONE-MERGED-UNCACHED', 'done', 9004), 'DONE-NO-ANSWER': row('DONE-NO-ANSWER', 'done', 9005),
  }, batches: {}, pregates: {} }));
  const board = ['DONE-CLOSED', 'CARDED-OPEN', 'DONE-MERGED', 'LIVE-PLACED', 'DONE-MERGED-UNCACHED', 'DONE-NO-ANSWER'].map(id => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, contract: simCellContract(id) }));
  const host = { hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 };
  const ports = {
    boards: () => ['0.4.18'], throughput: () => ({ lands: 5, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
    hosts: () => ['sim-host'], batchHost: () => host, loadPerCpu: () => 0.03, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    brain: async () => null, launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
    prView: (pr: number) => (pr === 9001 ? { state: 'CLOSED', isDraft: false, head: 'h' } : pr === 9004 ? { state: 'MERGED', isDraft: false, head: 'h' } : null),
    openPrsStrict: () => (open === null ? null : { prs: open.map(number => ({ number, title: `PR ${number}`, body: '' })), fetchedAt: snapshotAt }),
    mergedPrs: () => new Set([9003]),
  } as unknown as ConductorPorts;
  const d = { dir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-dsp-honest' };
  await nodeRead(d); nodeRoute(d);
  const c = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[]; taken: Record<string, number>; released: string[]; confirmed?: number[] };
  const g = readLedger(d).goals['DONE-CLOSED'] as unknown as { status: string; retaken?: { status: string; pr: number }; retakenHistory?: { summary?: string; attempts?: number; pr: number | null }[] };
  // r1 m2: a second tick — the retaken goal is live now (holds) · nothing is released again · the old row stays whole
  await nodeRead({ ...d, now: new Date(NOW.getTime() + 60_000) });
  const c2 = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { released: string[] };
  return { picked: c.candidates.map(x => x.id).sort(), released: c.released, taken: c.taken, confirmed: c.confirmed ?? [], retaken: `${g.status} ← ${g.retaken ? `${g.retaken.status} #${g.retaken.pr}` : '-'}`,
    kept: (g.retakenHistory ?? []).map(h => `${h.summary} · attempts ${h.attempts} · #${h.pr}`).join(' | ') || '-', secondTickReleased: c2.released };
}

/** r1b m1: the CLOSED check happened AFTER the open snapshot was taken (a reopen could hide in that window) → held · unconfirmed */
async function staleSnapshot(root: string) {
  const r = await tick(root, [9002], NOW.getTime() - 60_000);
  return { picked: r.picked, released: r.released, unconfirmed: r.taken['pr-unconfirmed'] ?? 0 };
}
/** r1b m2: the same cell retaken twice keeps BOTH ended rows (newest first) */
async function twice(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const first = { ...row('DONE-CLOSED', 'done', 9001), summary: 'first ended', attempts: 1, at: '2026-12-15T00:00:00.000Z' };
  // a legacy ledger row (r1b shape): it carries the first ended row whole as retakenFrom — the retake archives it as it is
  const secondRow = { ...row('DONE-CLOSED', 'done', 9006), summary: 'second ended', attempts: 3, failureHistory: [{ cls: 'pregate-red' }], contract: simCellContract('DONE-CLOSED'),
    retakenFrom: { ...first, failureHistory: [{ cls: 'infra' }], contract: simCellContract('DONE-CLOSED') } };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'DONE-CLOSED': secondRow }, batches: {}, pregates: {} }));
  const board = [{ id: 'DONE-CLOSED', title: 'DONE-CLOSED', status: 'yellow', priority: 'P0', doneCriterion: 'works', contract: simCellContract('DONE-CLOSED') }];
  const host = { hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 };
  const ports = {
    boards: () => ['0.4.18'], throughput: () => ({ lands: 5, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
    hosts: () => ['sim-host'], batchHost: () => host, loadPerCpu: () => 0.03, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    brain: async () => null, launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
    prView: (pr: number) => (pr === 9006 ? { state: 'CLOSED', isDraft: false, head: 'h' } : null),
    openPrsStrict: () => ({ prs: [], fetchedAt: NOW.getTime() + 30_000 }), mergedPrs: () => new Set<number>(),
  } as unknown as ConductorPorts;
  const d = { dir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-dsp-twice' };
  await nodeRead(d); nodeRoute(d);
  const g = readLedger(d).goals['DONE-CLOSED'] as unknown as { status: string; retakenHistory?: { summary?: string; pr: number | null }[] };
  const terminal = JSON.parse(readFileSync(join(dir, 'pr-terminal.json'), 'utf8')) as Record<string, unknown>;
  const archivePath = join(dir, 'retaken-rows.jsonl');
  const archive = (existsSync(archivePath) ? readFileSync(archivePath, 'utf8').trim().split('\n') : []).map(l => JSON.parse(l) as { id: string; row: { summary?: string; failureHistory?: { cls: string }[]; contract?: unknown } });
  return { status: g.status, history: (g.retakenHistory ?? []).map(h => `${h.summary} #${h.pr}`), closedExpired: !('9006' in terminal),
    archived: archive.map(a => `${a.id} ${a.row.summary} · ${a.row.failureHistory?.map(f => f.cls).join(',')} · contract ${!!a.row.contract}`) };
}

/** r1d: an archive write that fails keeps the old ledger row untouched (no retake · one event row) */
async function archiveFails(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, 'retaken-rows.jsonl'), { recursive: true });   // a directory where the archive file goes → the append fails
  const r = await tick(root, [9002]);
  const ev = readFileSync(join(dir, 'events.jsonl'), 'utf8').includes('"kind":"retake-archive-failed"');
  return { status: r.retaken, archiveFailedEvent: ev };
}

/** r1 m3 (47158#3): read released DONE-CLOSED, then PR 9001 reopened before route → route re-judges and keeps prior row */
async function routeRejudges(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'DONE-CLOSED': row('DONE-CLOSED', 'done', 9001) }, batches: {}, pregates: {} }));
  const board = [{ id: 'DONE-CLOSED', title: 'DONE-CLOSED', status: 'yellow', priority: 'P0', doneCriterion: 'DONE-CLOSED works', contract: simCellContract('DONE-CLOSED') }];
  const host = { hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 };
  let openNow: number[] = [];
  let openAt = NOW.getTime() + 30_000;
  const ports = {
    boards: () => ['0.4.18'], throughput: () => ({ lands: 5, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
    hosts: () => ['sim-host'], batchHost: () => host, loadPerCpu: () => 0.03, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    brain: async () => null, launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
    prView: (pr: number) => (pr === 9001 ? { state: 'CLOSED', isDraft: false, head: 'h' } : null),
    openPrsStrict: () => ({ prs: openNow.map(number => ({ number, title: `PR ${number}`, body: '' })), fetchedAt: openAt }),
    mergedPrs: () => new Set<number>(),
  } as unknown as ConductorPorts;
  const d = { dir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-dsp-rejudge' };
  await nodeRead(d);
  const c = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { released: string[] };
  openNow = [9001];
  openAt = NOW.getTime() + 45_000;
  const routed = nodeRoute({ ...d, now: new Date(NOW.getTime() + 45_000) });
  const g = readLedger(d).goals['DONE-CLOSED']!;
  return { readReleased: c.released, routeOutcome: routed.outcome, status: g.status };
}

export async function runDspHonest(root: string) {
  const known = await tick(join(root, 'known'), [9002]);
  const unread = await tick(join(root, 'unread'), null);
  const stale = await staleSnapshot(join(root, 'stale'));
  const second = await twice(join(root, 'twice'));
  const failed = await archiveFails(join(root, 'archive-fails'));
  const rejudged = await routeRejudges(join(root, 'rejudged'));
  return { known, unread, stale, second, failed, rejudged };
}

const EXPECTED = {
  known: { picked: ['DONE-CLOSED'], released: ['DONE-CLOSED'], taken: { 'pr-open': 1, merged: 2, 'live:placed': 1, 'pr-unconfirmed': 1 }, confirmed: [9001, 9004], retaken: 'routed ← done #9001', kept: 'DONE-CLOSED ended · attempts 2 · #9001', secondTickReleased: [] as string[] },
  unread: { picked: [] as string[], released: [] as string[], taken: { 'pr-unread': 5, 'live:placed': 1 }, confirmed: [] as number[], retaken: 'done ← -', kept: '-', secondTickReleased: [] as string[] },
  stale: { picked: [] as string[], released: [] as string[], unconfirmed: 2 },
  second: { status: 'routed', history: ['second ended #9006'], closedExpired: true,
    archived: ['DONE-CLOSED first ended · infra · contract true', 'DONE-CLOSED second ended · pregate-red · contract true'] },
  failed: { status: 'done ← -', archiveFailedEvent: true },
  rejudged: { readReleased: ['DONE-CLOSED'], routeOutcome: 'none', status: 'done' },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-KPI-PICKABLE-HONEST',
  title: 'An ended conductor goal releases its cell only when its PR is known closed unmerged · merged / open / unread keep it · the released cell is picked again',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = await runDspHonest(mkdtempSync(join(ctx.universeRoot, 'dsp-honest-')));
    ctx.recorder.event('dsp-kpi-pickable-honest', got);
    return JSON.stringify(got) === JSON.stringify(EXPECTED) ? { ok: true } : { ok: false, reason: 'dsp honest taken', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
