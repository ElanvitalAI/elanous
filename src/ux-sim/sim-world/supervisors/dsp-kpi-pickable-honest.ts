// SIM-WORLD supervisors · DSP-KPI-PICKABLE-HONEST (0.4.18 P0 · OP 12-17) — an ended conductor goal no longer holds its cell forever.
// 12-17 실측: 노랑 514 칸을 지휘자 원장 골이 막음(carded·PR 없음 249 · done·PR 열림 129 · done·PR 병합 93 · done·PR 닫힘 17 · 진행 22).
// Rule (in the read node · graph): only live, in-progress goals count as taken · ended/failed/card/carded goals release when their PR is
// open or confirmed CLOSED unmerged (not in the merged facts) · merged keeps it for the judge · facts unread keep it.
// Drives the REAL read ⊕ route nodes (nodeRead · nodeRoute) with recorded ports (no gh). Expectations are literals. No shadow mode.
//   C1  done goal · PR closed → released → picked → routed again (retaken keeps the old status ⊕ PR)
//   C2  carded/done/failed/card goal · PR open → released → picked · done goal · PR merged → held (merged · the judge's) · live goal → held · supply.why taken:* counts only live in-progress goals
//   C3  not open ⊕ not in the merged facts → confirmed by one gh view (cached): CLOSED → released · MERGED (missing from the facts) →
//       held merged (never a duplicate goal) · no answer → held pr-unconfirmed
//   E1  open-PR snapshot unread → every ended goal holds (pr-unread) · nothing released
//   E2  the open snapshot is OLDER than the CLOSED check (a reopen could hide) → held pr-unconfirmed (r1b m1)
//   E3  a legacy row (retakenFrom) retaken → the archive holds BOTH ended rows whole (failureHistory · contract) · the ledger keeps a
//       light summary · the CLOSED answer is expired after its release (r1c m2)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, nodeRoute, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { bindDsp } from '../../elan-sim/bind-dsp.js';
import type { Recorder } from '../../elan-sim/binder.js';
import { liveSupplyPickable } from '../../../kit/supply-pickable/live.js';
import { liveActive } from '../../../kit/op-phase/live.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-17T08:00:00Z');
const phaseLedger = (root: string, landsPerHour: number | null) => {
  const dir = join(root, 'op-phase'); mkdirSync(dir, { recursive: true });
  if (landsPerHour === null) return;
  writeFileSync(join(dir, 'ledger.jsonl'), `${JSON.stringify({ v: 1, type: 'desired', id: 'sim-phase', at: new Date(NOW.getTime() - 60_000).toISOString(), until: null, expiresAt: null, phase: 'SURGE', targets: { landsPerHour, greensPerHour: landsPerHour }, budgets: {}, by: 'OP', why: 'DSP KPI scene', decision: 'approved' })}\n`);
};

export async function dspKpi(root: string, phaseTarget: number | null, unread = false) {
  const worldRoot = join(root, 'world'); mkdirSync(worldRoot, { recursive: true });
  if (!unread) phaseLedger(worldRoot, phaseTarget);
  const card = loadCard('dsp');
  const rec: Recorder = { tick: 1, events: [], trace: [] };
  const board = [0, 1, 2].map(i => ({ id: `PICK-${i}`, title: `Pick ${i}`, status: 'yellow', priority: 'P0', paths: [`src/${i}.ts`] }));
  const bound = bindDsp(card, worldRoot, {
    hands: [
      { seat: 'HAND-A', state: 'idle', since: NOW.getTime() - 60 * 60_000 },
      { seat: 'HAND-B', state: 'idle', since: NOW.getTime() - 60 * 60_000 },
    ], cells: board, mainPaths: [],
  }, rec);
  const conductorDir = join(worldRoot, 'loop-agents', 'fleet-conductor'); mkdirSync(conductorDir, { recursive: true });
  const goals = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`DONE-${i}`, row(`DONE-${i}`, 'done', null)]));
  writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  if (unread) writeFileSync(join(conductorDir, 'ledger.json'), '{unread');
  else {
    const board = [0, 1, 2].map(i => ({ id: `PICK-${i}`, title: `Pick ${i}`, status: 'yellow', priority: 'P0', doneCriterion: `Pick ${i}`, contract: simCellContract(`PICK-${i}`) }));
    const host = { hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 };
    const ports = {
      boards: () => ['0.4.18'], throughput: () => ({ lands: 5, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
      hosts: () => [], batchHost: () => host, loadPerCpu: () => 0.03, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      brain: async () => null, launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
      prView: () => null, openPrsStrict: () => ({ prs: [], fetchedAt: NOW.getTime() + 30_000 }), mergedPrs: () => new Set<number>(),
    } as unknown as ConductorPorts;
    // The DSP tick reads the shipped conductor result; nodeRead is the producer, never a shadow answer.
    await nodeRead({ dir: conductorDir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-dsp-kpi' });
  }
  mkdirSync(join(worldRoot, 'idle-hands'), { recursive: true });
  writeFileSync(join(worldRoot, 'idle-hands', 'last.json'), JSON.stringify({ at: NOW.toISOString(), measures: { idleHands: 2 } }));
  const report = await tickAgent(card, bound.body, {
    memory: fileAgentMemory(worldRoot, card.id, card.supervisor), post: () => 1, beat: () => {}, llm: null,
  }, NOW, { nodeRunners: bound.nodeRunners });
  const saved = unread ? null : liveSupplyPickable(worldRoot, NOW.getTime(), { floor: 1, freshMin: 60 });
  const target = unread ? null : liveActive(worldRoot, NOW.getTime(), { write: false }).active.targets.landsPerHour;
  const placementSuccess = saved?.pickablePerIdle ?? null;
  const verdict = /placement_success_per_idle (UNMEASURED|green|red)\b/u.exec(report.kpiLine)?.[1] ?? 'missing';
  return { report: { kpi: report.kpi, kpiOk: report.kpiOk, kpiLine: report.kpiLine }, observed: { pickable: saved?.pickableGoals ?? null, idleHands: saved?.idleBodies?.idle ?? null, placementSuccess, phaseTarget: target, verdict }, events: rec.events };
}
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
  const c = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[]; taken: Record<string, number>; released: string[]; confirmed?: number[]; supply?: { pickable: number | null; why: Record<string, number> } };
  const supplyTaken = Object.entries(c.supply?.why ?? {}).filter(([k]) => k.startsWith('taken:')).reduce((sum, [, n]) => sum + n, 0);
  const g = readLedger(d).goals['DONE-CLOSED'] as unknown as { status: string; retaken?: { status: string; pr: number }; retakenHistory?: { summary?: string; attempts?: number; pr: number | null }[] };
  // r1 m2: a second tick — the retaken goal is live now (holds) · nothing is released again · the old row stays whole
  await nodeRead({ ...d, now: new Date(NOW.getTime() + 60_000) });
  const c2 = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { released: string[] };
  const supplyTakenByStatus = Object.fromEntries(Object.entries(c.supply?.why ?? {}).filter(([k]) => k.startsWith('taken:')));
  return { picked: c.candidates.map(x => x.id).sort(), released: c.released, taken: c.taken, supplyTaken, supplyTakenByStatus, confirmed: c.confirmed ?? [], retaken: `${g.status} ← ${g.retaken ? `${g.retaken.status} #${g.retaken.pr}` : '-'}`,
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

/** r1 m3 (47158#3): read released DONE-CLOSED, then PR 9001 state changes before route → route re-judges against live facts */
async function routeRejudges(root: string, mergedAfter = false) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'DONE-CLOSED': row('DONE-CLOSED', 'done', 9001) }, batches: {}, pregates: {} }));
  const board = [{ id: 'DONE-CLOSED', title: 'DONE-CLOSED', status: 'yellow', priority: 'P0', doneCriterion: 'DONE-CLOSED works', contract: simCellContract('DONE-CLOSED') }];
  const host = { hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 };
  let openNow: number[] = [];
  let mergedNow = new Set<number>();
  let openAt = NOW.getTime() + 30_000;
  const ports = {
    boards: () => ['0.4.18'], throughput: () => ({ lands: 5, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
    hosts: () => ['sim-host'], batchHost: () => host, loadPerCpu: () => 0.03, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    brain: async () => null, launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
    prView: (pr: number) => (pr === 9001 ? { state: 'CLOSED', isDraft: false, head: 'h' } : null),
    openPrsStrict: () => ({ prs: openNow.map(number => ({ number, title: `PR ${number}`, body: '' })), fetchedAt: openAt }),
    mergedPrs: () => mergedNow,
  } as unknown as ConductorPorts;
  const d = { dir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-dsp-rejudge' };
  await nodeRead(d);
  const c = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { released: string[] };
  if (mergedAfter) mergedNow = new Set([9001]);
  else openNow = [9001];
  openAt = NOW.getTime() + 45_000;
  const routed = nodeRoute({ ...d, now: new Date(NOW.getTime() + 45_000) });
  const g = readLedger(d).goals['DONE-CLOSED']!;
  return { readReleased: c.released, routeOutcome: routed.outcome, status: g.status };
}

/** PROMISE-KEPT-DSP-KPI-PICKABLE-HONEST: done / failed / card goals release even with open PRs; supply.why taken:* counts only live goals. */
async function openPrEndedRelease(root: string) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {
    'DONE-OPEN': row('DONE-OPEN', 'done', 9101), 'FAILED-OPEN': row('FAILED-OPEN', 'failed', 9102),
    'CARD-OPEN': row('CARD-OPEN', 'card', 9103), 'LIVE-VERIFIED': row('LIVE-VERIFIED', 'verified', null),
  }, batches: {}, pregates: {} }));
  const board = ['DONE-OPEN', 'FAILED-OPEN', 'CARD-OPEN', 'LIVE-VERIFIED'].map(id => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, contract: simCellContract(id) }));
  const host = { hostname: 'sim-host', cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 120000 };
  const ports = {
    boards: () => ['0.4.18'], throughput: () => ({ lands: 5, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
    hosts: () => ['sim-host'], batchHost: () => host, loadPerCpu: () => 0.03, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
    brain: async () => null, launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => false,
    prView: () => null,
    openPrsStrict: () => ({ prs: [9101, 9102, 9103].map(number => ({ number, title: `PR ${number}`, body: '' })), fetchedAt: NOW.getTime() + 30_000 }),
    mergedPrs: () => new Set<number>(),
  } as unknown as ConductorPorts;
  const d = { dir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-dsp-open-release' };
  await nodeRead(d);
  const c = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[]; taken: Record<string, number>; released: string[]; supply?: { pickable: number | null; why: Record<string, number> } };
  const supplyTaken = Object.entries(c.supply?.why ?? {}).filter(([k]) => k.startsWith('taken:')).reduce((sum, [, n]) => sum + n, 0);
  return { picked: c.candidates.map(x => x.id).sort(), released: c.released, taken: c.taken, supplyTaken, pickable: c.supply?.pickable ?? null };
}

export async function runDspHonest(root: string) {
  const known = await tick(join(root, 'known'), [9002]);
  const unread = await tick(join(root, 'unread'), null);
  const stale = await staleSnapshot(join(root, 'stale'));
  const second = await twice(join(root, 'twice'));
  const failed = await archiveFails(join(root, 'archive-fails'));
  const rejudged = await routeRejudges(join(root, 'rejudged'));
  const rejudgedMerged = await routeRejudges(join(root, 'rejudged-merged'), true);
  const openReleased = await openPrEndedRelease(join(root, 'open-released'));
  const dspResult = await dspKpi(join(root, 'dsp-kpi'), 7);
  const dspTargetVaried = await dspKpi(join(root, 'dsp-kpi-varied'), 3);
  const dspLedgerUnread = await dspKpi(join(root, 'dsp-kpi-unread'), null, true);
  // Check the tick's own report as well as the independent supply observations below.
  for (const [label, result, target] of [['base', dspResult, 7], ['varied', dspTargetVaried, 3]] as const) {
    const expectedLine = `placement_success_per_idle red · 1.5 goals/hand (target ≥ ${target}) · pickable 3 · idle 2`;
    if (result.report.kpi !== 2 || result.report.kpiOk !== false || !result.report.kpiLine.includes(expectedLine)) {
      throw new Error(`DSP ${label} report expected kpi=2 kpiOk=false and line containing ${expectedLine}; observed ${JSON.stringify(result.report)}`);
    }
  }
  if (dspResult.observed.verdict !== 'red' || dspResult.observed.placementSuccess !== 1.5 || dspResult.observed.phaseTarget !== 7 || !dspResult.events.some(e => e.row?.startsWith('wake'))) throw new Error(`DSP KPI expected red with placement and routing, report=${JSON.stringify(dspResult.report)} observed ${JSON.stringify(dspResult.observed)}`);
  if (dspTargetVaried.observed.phaseTarget !== 3 || dspTargetVaried.observed.verdict !== 'red') throw new Error(`DSP KPI expected varied phase target 3, observed ${JSON.stringify(dspTargetVaried.observed)}`);
  if (dspLedgerUnread.observed.verdict !== 'UNMEASURED' || dspLedgerUnread.observed.phaseTarget !== null) throw new Error(`DSP KPI expected UNMEASURED on unread phase ledger, observed ${JSON.stringify(dspLedgerUnread.observed)}`);
  return { known, unread, stale, second, failed, rejudged, rejudgedMerged, openReleased, dspResult: dspResult.observed, dspTargetVaried: dspTargetVaried.observed, dspLedgerUnread: dspLedgerUnread.observed };
}

const EXPECTED = {
  known: { picked: ['CARDED-OPEN', 'DONE-CLOSED'], released: ['CARDED-OPEN', 'DONE-CLOSED'], taken: { merged: 2, 'live:placed': 1, 'pr-unconfirmed': 1 }, supplyTaken: 1, supplyTakenByStatus: { 'taken:placed': 1 }, confirmed: [9001, 9004], retaken: 'routed ← done #9001', kept: 'DONE-CLOSED ended · attempts 2 · #9001', secondTickReleased: [] as string[] },
  unread: { picked: [] as string[], released: [] as string[], taken: { 'pr-unread': 5, 'live:placed': 1 }, supplyTaken: 1, supplyTakenByStatus: { 'taken:placed': 1 }, confirmed: [] as number[], retaken: 'done ← -', kept: '-', secondTickReleased: [] as string[] },
  stale: { picked: ['CARDED-OPEN'], released: ['CARDED-OPEN'], unconfirmed: 2 },
  second: { status: 'routed', history: ['second ended #9006'], closedExpired: true,
    archived: ['DONE-CLOSED first ended · infra · contract true', 'DONE-CLOSED second ended · pregate-red · contract true'] },
  failed: { status: 'done ← -', archiveFailedEvent: true },
  rejudged: { readReleased: ['DONE-CLOSED'], routeOutcome: 'goals', status: 'routed' },
  rejudgedMerged: { readReleased: ['DONE-CLOSED'], routeOutcome: 'none', status: 'done' },
  openReleased: { picked: ['CARD-OPEN', 'DONE-OPEN', 'FAILED-OPEN'], released: ['CARD-OPEN', 'DONE-OPEN', 'FAILED-OPEN'], taken: { 'live:verified': 1 }, supplyTaken: 1, pickable: 3 },
  dspResult: { pickable: 3, idleHands: 2, placementSuccess: 1.5, phaseTarget: 7, verdict: 'red' },
  dspTargetVaried: { pickable: 3, idleHands: 2, placementSuccess: 1.5, phaseTarget: 3, verdict: 'red' },
  dspLedgerUnread: { pickable: null, idleHands: null, placementSuccess: null, phaseTarget: null, verdict: 'UNMEASURED' },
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
