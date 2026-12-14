// SIM-WORLD supervisors · FLEET-SKIP-CLAIMED-CELLS (0.4.14 P0).
// Done-when: the fleet conductor's goal selection and placement, and a hand's `eln work next`, skip a cell that a seat claimed
// (claim ledger row: who · when · until) or that an open PR names — with a skip row naming why; after the claim expires the cell
// is placed again.
//
// S: 12-13 OP claimed cells and fleet capsules built them too — BRAIN-OWNER-MIRROR-MISSING-FILE (OP #45931 vs capsule #45935) ·
//    ENT-APP-SHARE-DAEMON-WIRE / ENT-DAEMON-ENTERPRISE-DBPATH (OP claim 10:03 → capsules #45937·#45938 at 10:11~12 · OP #45940);
//    the morning audit SEG1 found 49 cells with 2+ open PRs («work next 가 지휘자 원장 안 봄» · «(CELL) 괄호꼴만 읽음»).
// The scene drives the REAL conductor node bodies (read → route → write → verify → place · src/kit/fleet-conductor/graph-nodes.ts)
// and the real `workNext` door (src/steward/space/work-next.ts) with the shipped policies (fleet-conductor.yaml · cell-busy.yaml)
// and fake ports: a board, the claim ledger rows the live reader attaches, the open-PR snapshot. Every expectation is a literal.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, nodeRead, nodeRoute, nodeVerify, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal, type BoardItem } from '../../../kit/fleet-conductor/index.js';
import { claimsFromHistory, conductorGoalsInFlight, loadCellBusyPolicy, type ClaimHistoryRow, type OpenPrLike } from '../../../kit/cell-busy/index.js';
import type { WorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import { liveBusyOf } from '../../../kit/cell-busy/live.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

// 12-13 10:11 KST = 01:11Z — the capsule placement minute of the live duplicate
const NOW = new Date('2026-12-13T01:11:00.000Z');
const V = '0.4.14';
/** OP claimed it at 10:03 KST (8 min before) and has its own open PR — the live ENT-APP-SHARE-DAEMON-WIRE shape */
const CLAIMED = 'SIM-OP-CLAIMED';
/** no claim · an open PR whose title HEAD names it (`[TC] CELL · CELL2 — …`) — the form the old reader missed */
const HEAD = 'SIM-HEAD-PR';
const HEAD2 = 'SIM-HEAD-PR-TWO';
/** no claim · an open PR body line `칸: CELL` */
const BODY = 'SIM-BODY-PR';
/** no claim · its own evidence `pr:N` names an open PR */
const EVID = 'SIM-EVID-PR';
/** a claim that expired (claimed 200 min ago · cell-busy.yaml claim_expire_min 180) and no PR → placed again */
const EXPIRED = 'SIM-CLAIM-EXPIRED';
/** free */
const FREE = 'SIM-FREE';
/** a goal already verified in the ledger before OP claimed its cell — taken off the queue, never placed */
const QUEUED = 'SIM-QUEUED-THEN-CLAIMED';
/** free at the read · a PR naming it in its title HEAD opens between the read and the placement → dropped at place */
const RACE_TITLE = 'SIM-RACE-TITLE';
/** free at the read · its evidence already says `pr:945951` · that PR opens between the read and the placement → dropped at place */
const RACE_EVID = 'SIM-RACE-EVID';
/** on the hands' board only: nobody claimed it, no PR names it, no fleet goal → the hand gets it */
const HAND_FREE = 'SIM-HAND-FREE';
const iso = (minAgo: number): string => new Date(NOW.getTime() - minAgo * 60_000).toISOString();

const HISTORY: ClaimHistoryRow[] = [
  // `release checklist claim --by OP` run as OP — the claim row the checklist writes (by = to)
  { at: iso(8), by: 'OP', id: CLAIMED, field: 'claim', to: 'OP' },
  { at: iso(5), by: 'OP', id: QUEUED, field: 'claim', to: 'OP' },
  { at: iso(200), by: 'OP', id: EXPIRED, field: 'claim', to: 'OP' },
  // a hand handing a cell back to its coordinator (to OP · by HAND-09) is a return, never a claim
  { at: iso(3), by: 'HAND-09', id: FREE, field: 'claim', to: 'OP' },
];
const OPEN_PRS: OpenPrLike[] = [
  { number: 945940, title: `[OP] ${CLAIMED} — wire the daemon`, body: 'No shadow mode', state: 'OPEN', updatedAt: iso(2) },
  { number: 945941, title: `[TC] ${HEAD} · ${HEAD2} — two cells in one PR`, body: '', state: 'OPEN', updatedAt: iso(30) },
  { number: 945942, title: '[UX] tidy the body-only cell', body: `요약\n칸: ${BODY}\n`, state: 'OPEN', updatedAt: iso(30) },
  { number: 945943, title: '[TC] evidence-only PR', body: '', state: 'OPEN', updatedAt: iso(30) },
  { number: 945944, title: `[TC] ${FREE} — merged already`, body: '', state: 'MERGED', updatedAt: iso(30) },
];

export interface SkipClaimedResult {
  /** candidates the read node picked (tick 1) */
  readonly candidates: string[];
  /** the skip row: cell → why */
  readonly skipped: Record<string, string>;
  /** waiting ledger goals taken off the queue */
  readonly dropped: string[];
  /** goals placed (tick 1) */
  readonly placed: string[];
  /** work next: the cell a hand gets, and the busy skip row */
  readonly handCell: string | null;
  readonly handBusy: string[];
  /** a fleet goal in flight keeps a hand off its cell */
  readonly conductorRow: string | null;
}

export async function runSkipClaimedScene(root: string): Promise<SkipClaimedResult> {
  const policy = loadFleetConductorPolicy();
  const busy = loadCellBusyPolicy();
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const queuedGoal: GoalRow = { id: QUEUED, version: V, kind: 'implement', world: 'ops', priority: 'P0', title: `${QUEUED} title`, done: `${QUEUED} works`, route: 'goal',
    why: 'verified', status: 'verified', attempts: 0, at: iso(20), triedHosts: [], contract: simCellContract(QUEUED),
    goal: writeGoal({ id: QUEUED, version: V, priority: 'P0', title: `${QUEUED} title`, done: `${QUEUED} works`, kind: 'implement', world: 'ops', contract: simCellContract(QUEUED) }, 'Do it.', policy) };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [QUEUED]: queuedGoal }, batches: {}, pregates: {} }));
  const claims = claimsFromHistory(HISTORY);
  const ids = [CLAIMED, HEAD, HEAD2, BODY, EVID, EXPIRED, FREE, QUEUED, RACE_TITLE, RACE_EVID];
  const board: BoardItem[] = ids.map(id => ({ id, title: `${id} title`, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, owner: 'OP', dispatchKind: 'code',
    contract: simCellContract(id), claim: claims.get(id) ?? null, ...(id === EVID ? { evidence: 'pr:945943 · 장면 GREEN' } : {}), ...(id === RACE_EVID ? { evidence: 'pr:945951' } : {}) }));
  const openPrs: OpenPrLike[] = [...OPEN_PRS];
  const launched: string[] = [];
  const ports = {
    boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
    brain: async () => null, hosts: (purpose: string) => (purpose === 'ta-launch' ? ['spot-1', 'spot-2', 'spot-3'] : []), preemptible: () => true,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_h: string, _b: string, goals: ReadonlyArray<{ id: string }>) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'sim' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    openPrs: () => openPrs,
  } as unknown as ConductorPorts;
  const d: ConductorDeps = { now: NOW, dir, runId: 'sim-skip-claimed', policy, ports, cellBusy: busy };
  await nodeRead(d);
  const cand = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: Array<{ id: string }> };
  nodeRoute(d); await nodeWrite(d); nodeVerify(d);
  // between the read and the placement two PRs open: one names RACE_TITLE in its title head, one is RACE_EVID's evidence PR
  openPrs.push({ number: 945950, title: `[OP] ${RACE_TITLE} — opened after the read`, state: 'OPEN', updatedAt: iso(0) },
    { number: 945951, title: '[UX] evidence-linked PR', state: 'OPEN', updatedAt: iso(0) });
  nodePlace(d);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as { kind?: string; skipped?: Record<string, string>; dropped?: Record<string, string> });
  const skip = events.filter(e => e.kind === 'cell-busy-skip');
  const skipped = Object.assign({}, ...skip.map(e => e.skipped ?? {})) as Record<string, string>;
  const dropped = skip.flatMap(e => Object.keys(e.dropped ?? {}));

  // a hand's `eln work next` on the same board through the REAL liveBusyOf wiring: the board's claim ledger rows ⊕ the open PRs
  // (PrView rows · the author from the branch) ⊕ the conductor ledger file the nodes above wrote (stateRoot = this universe)
  const ledger = readLedger(d);
  const inFlight = conductorGoalsInFlight(ledger, V);
  const prViews = openPrs.filter(pr => pr.state !== 'MERGED').map(pr => ({ number: pr.number!, head: 'f'.repeat(40), branch: `pr-${pr.number}`, title: pr.title ?? '',
    body: pr.body ?? '', draft: false, updatedAt: pr.updatedAt ?? iso(0) }));
  const ctx = { now: NOW.getTime(), claims: () => claims, openPrs: () => prViews, knownSeats: () => new Set(['OP', 'TC', 'UX', 'HAND-07']) } as unknown as WorkNextContext;
  const busyOf = liveBusyOf('HAND-07', V, NOW.getTime(), ctx, root)!;
  const cells: BoardCell[] = [...board, { id: HAND_FREE, title: `${HAND_FREE} title`, doneCriterion: `${HAND_FREE} works` }].map(x => ({ id: x.id, title: x.title ?? '', status: 'yellow', priority: 'P0', owner: 'OP', doneCriterion: x.doneCriterion ?? '',
    updatedAt: iso(60), ...(x.evidence ? { evidence: x.evidence } : {}) }));
  const rows: Array<Record<string, unknown>> = [];
  const hand = workNext('HAND-07', {
    now: () => NOW.getTime(), version: V, cells: () => cells, scopeOf: () => 'OP', lastActiveMs: () => undefined, homeScope: 'OP',
    swap: () => ({ outcome: 'swapped' }), record: r => { rows.push(r); }, busyOf,
  });
  const busyRow = rows.find(r => (r.skipped as { busy?: string[] } | undefined)?.busy) as { skipped: { busy: string[] } } | undefined;
  return {
    candidates: cand.candidates.map(c => c.id).sort(),
    skipped,
    dropped,
    placed: [...launched].sort(),
    handCell: hand.code === 0 ? hand.cell.id : null,
    handBusy: (busyRow?.skipped.busy ?? []).map(x => x.split(':')[0]!).sort(),
    conductorRow: inFlight.get(FREE) ?? null,
  };
}

const EXPECTED: SkipClaimedResult = {
  candidates: ['SIM-CLAIM-EXPIRED', 'SIM-FREE', 'SIM-RACE-EVID', 'SIM-RACE-TITLE'],
  skipped: {
    'SIM-OP-CLAIMED': 'claimed by OP at 2026-12-13T01:03:00.000Z (until 2026-12-13T04:03:00.000Z)',
    'SIM-HEAD-PR': 'open PR #945941',
    'SIM-HEAD-PR-TWO': 'open PR #945941',
    'SIM-BODY-PR': 'open PR #945942',
    'SIM-EVID-PR': 'open PR #945943',
  },
  dropped: ['SIM-QUEUED-THEN-CLAIMED', 'SIM-RACE-TITLE', 'SIM-RACE-EVID'],
  placed: ['SIM-CLAIM-EXPIRED', 'SIM-FREE'],
  handCell: 'SIM-HAND-FREE',
  // every fleet-board cell is claimed, named by an open PR, or a fleet goal in flight (the expired claim + FREE were just placed)
  handBusy: ['SIM-BODY-PR', 'SIM-CLAIM-EXPIRED', 'SIM-EVID-PR', 'SIM-FREE', 'SIM-HEAD-PR', 'SIM-HEAD-PR-TWO', 'SIM-OP-CLAIMED', 'SIM-QUEUED-THEN-CLAIMED', 'SIM-RACE-EVID', 'SIM-RACE-TITLE'],
  conductorRow: 'fleet conductor goal placed on spot-1 (fc-202612130111-20)',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-SKIP-CLAIMED-CELLS',
  title: 'A claimed cell or a cell an open PR names is never placed by the fleet nor offered by work next · an expired claim is placed again',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = await runSkipClaimedScene(ctx.universeRoot);
    ctx.recorder.event('conductor.skip-claimed-cells', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'skip claimed cells', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
