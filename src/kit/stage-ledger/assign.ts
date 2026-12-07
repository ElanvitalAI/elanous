// kit/stage-ledger/assign — ASSIGN-ONE-DOOR (0.4.1 P0 · 대표 11-30 20:4x · 우산 STAGE-LEDGER-1TO1): the assignment stage. Rules
// in graphs/policies/stage-ledger/assign.yaml (owner = door = DSP · paths · force rule · vacancy SLA · never-dispatch kinds).
// Every write to a cell's writer / owner (release-loop/checklist.ts claimItem · assignItem · swapOwnerIf · setWriterIf — the
// only writers) is a request at DSP's door: a request row ⊕ its result row (path · actor · reason · approval) and, when a P0
// cell's writer / hand owner empties, one `vacated` event DSP answers within the SLA.
//
// 세 얼굴: 관측 = `<state>/stage-ledger/assign.jsonl` ⊕ assignProjection (lines by path · open / overdue vacancies) /
//          판단 근거 = the YAML above (pure functions here) / 수복과 인계 = a vacancy ranks first on DSP's board
//          (loop-agent/bodies/hand-steward.ts) · overdue → case `assign-vacancy` (owner = vacancy.overdue_case_owner).
import { currentAddressOf } from '../mail-door/addresses.js';
import { appendStage, loadStagePolicy, parseStagePolicy, pathOf, projectStage, readStage, requestId, type StageLine, type StagePolicyBase, type StageRow } from './index.js';

export const ASSIGN_STAGE = 'assign';
export type AssignVia = 'claim' | 'assign' | 'swap' | 'writer';

export interface AssignPolicy extends StagePolicyBase {
  readonly forceRequiresReason: boolean;
  readonly vacancyPriorities: readonly string[];
  readonly reassignWithinMin: number;
  readonly overdueCaseOwner: string;
  readonly neverDispatchKinds: readonly string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function parseAssignPolicy(doc: unknown): { policy: AssignPolicy | null; errors: string[] } {
  const base = parseStagePolicy(doc, ASSIGN_STAGE);
  const errors = [...base.errors];
  const d = isObj(doc) ? doc : {};
  const force = isObj(d.force) ? d.force : {};
  const vacancy = isObj(d.vacancy) ? d.vacancy : {};
  const prios = Array.isArray(vacancy.priorities) ? vacancy.priorities.filter((p): p is string => typeof p === 'string') : [];
  const within = vacancy.reassign_within_min;
  if (typeof within !== 'number' || !(within > 0)) errors.push('vacancy.reassign_within_min: a positive number');
  if (!prios.length) errors.push('vacancy.priorities: at least one');
  const overdueOwner = typeof vacancy.overdue_case_owner === 'string' ? vacancy.overdue_case_owner.trim().toUpperCase() : '';
  if (!overdueOwner) errors.push('vacancy.overdue_case_owner: an address');
  const never = Array.isArray(d.never_dispatch_kinds) ? d.never_dispatch_kinds.filter((k): k is string => typeof k === 'string') : [];
  if (!never.length) errors.push('never_dispatch_kinds: at least one');
  if (errors.length || !base.policy) return { policy: null, errors };
  return { policy: { ...base.policy, forceRequiresReason: force.require_reason !== false, vacancyPriorities: prios, reassignWithinMin: within as number,
    overdueCaseOwner: overdueOwner, neverDispatchKinds: never }, errors };
}

/** The shape every reader falls back to when the YAML is unreadable (named in `errors`) — the same rules as the file. */
export const FALLBACK_ASSIGN_POLICY: AssignPolicy = {
  stage: ASSIGN_STAGE, owner: 'DSP', door: 'DSP', doc: {},
  paths: [{ id: 'dsp', match: { actors: ['DSP', 'STEWARD-HQ'] } }, { id: 'cos-auto', match: { actors: ['COS', 'STEWARD-MAIL', 'BLOCK-CLOCK'] } },
    { id: 'tc-legacy', match: { actors: ['TC'] } }, { id: 'op-assign', match: { via: ['assign'] } }, { id: 'op-force', match: { force: true } },
    { id: 'self-claim', match: { self: true } }, { id: 'other' }],
  forceRequiresReason: true, vacancyPriorities: ['P0'], reassignWithinMin: 10, overdueCaseOwner: 'OP', neverDispatchKinds: ['umbrella', 'decision'],
};

let cached: { policy: AssignPolicy; errors: string[] } | undefined;
export function liveAssignPolicy(): { policy: AssignPolicy; errors: string[] } {
  if (cached) return cached;
  const r = loadStagePolicy(ASSIGN_STAGE);
  const parsed = r.policy ? parseAssignPolicy(r.policy.doc) : { policy: null, errors: r.errors };
  cached = parsed.policy ? { policy: parsed.policy, errors: [] } : { policy: FALLBACK_ASSIGN_POLICY, errors: parsed.errors };
  return cached;
}

export interface AssignRequest {
  readonly version: string;
  readonly cell: string;
  readonly via: AssignVia;
  /** writer = the cell's writer moves · owner = the owner moves. */
  readonly field: 'writer' | 'owner';
  readonly actor: string;
  readonly reason: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly force?: boolean;
  readonly approval?: string;
  readonly priority?: string;
}

const seatOf = (s: string | null | undefined): string => (s ?? '').split('/')[0]!.trim().toUpperCase();

/** The side door a request came through (the YAML's first matching path). */
export function assignPath(policy: AssignPolicy, req: AssignRequest): string {
  // DSP-RENAME: an old address (HAND-STEWARD …) reads as the address it forwards to (kit/mail-door addresses.yaml — the one alias table)
  const actor = currentAddressOf(seatOf(req.actor));
  return pathOf(policy.paths, { actors: actor, via: req.via, force: req.force === true, self: !!req.to && seatOf(req.to) === actor });
}

/** The door's refusal (a forced request with no reason) — undefined = the request passes the door. */
export function assignRefusal(policy: AssignPolicy, req: Pick<AssignRequest, 'force' | 'reason' | 'cell'>): string | undefined {
  if (req.force && policy.forceRequiresReason && !req.reason.trim())
    return `assign door (DSP): a forced assignment of ${req.cell} needs a reason — say why (--reason / --why); refused and recorded`;
  return undefined;
}

/** A P0 cell whose writer / hand owner empties (or goes back to its coordinator) is a vacancy for DSP. */
export function isVacancy(policy: AssignPolicy, req: AssignRequest, coordinator?: (seat: string) => boolean): boolean {
  if (!req.from || !policy.vacancyPriorities.includes(req.priority ?? '')) return false;
  if (seatOf(req.from) === seatOf(req.to)) return false;
  if (req.to === null) return true;
  return req.field === 'owner' && !!coordinator?.(seatOf(req.to)) && !coordinator(seatOf(req.from));
}

/** The rows one request writes: request ⊕ result (outcome) and, on a vacancy, one `vacated` event. Pure. */
export function assignRows(policy: AssignPolicy, req: AssignRequest, outcome: 'done' | 'refused' | 'lost' | 'same', now: Date, opts: { vacancy?: boolean; refusal?: string; id?: string } = {}): StageRow[] {
  const id = opts.id ?? requestId(ASSIGN_STAGE, now);
  const at = now.toISOString();
  const path = assignPath(policy, req);
  const actor = seatOf(req.actor) || 'UNKNOWN';
  const reason = req.reason.trim() || '(no reason)';
  const meta = { version: req.version, via: req.via, field: req.field, from: req.from, to: req.to, ...(req.force ? { force: true } : {}), ...(req.priority ? { priority: req.priority } : {}) };
  const rows: StageRow[] = [
    { stage: ASSIGN_STAGE, id, phase: 'request', at, actor, reason, path, subject: req.cell, ...(req.approval ? { approval: req.approval } : {}), meta },
    { stage: ASSIGN_STAGE, id, phase: 'result', at, actor: policy.door, reason: opts.refusal ?? `${outcome} at the ${policy.door} door`, path, subject: req.cell, outcome },
  ];
  if (outcome === 'done' && opts.vacancy) {
    rows.push({ stage: ASSIGN_STAGE, id: `${id}-vacated`, phase: 'event', at, actor, reason: `writer of ${req.priority} ${req.cell} emptied (${seatOf(req.from)} → ${req.to ?? 'none'}) — ${policy.owner} reassigns within ${policy.reassignWithinMin} min`,
      path, subject: req.cell, meta: { kind: 'vacated', version: req.version, from: req.from, dueAt: new Date(now.getTime() + policy.reassignWithinMin * 60_000).toISOString() } });
  }
  return rows;
}

/** Dispatch kinds that are never work (decided, not worked): never handed out by `work next`, never WIP 1, never a `work
 *  claim`, nothing to `work block`. = assign.yaml never_dispatch_kinds = dispatch.yaml never_dispatch_kinds (the stage-ledger
 *  test keeps them equal). HAND-23: «work next = an umbrella cell» and «work block = refused» from one remote hand. */
export const NEVER_WORK_KINDS: readonly string[] = FALLBACK_ASSIGN_POLICY.neverDispatchKinds;
export const isNeverWork = (c: { readonly dispatchKind?: string }): boolean => NEVER_WORK_KINDS.includes(c.dispatchKind ?? '');

/** An open vacancy ranks before every other ready cell on DSP's board (loop-agent/bodies/hand-steward.ts readCells): DSP
 *  refills it on its next tick (wake = the board file changed · cooldown 2 · max wait 10 min). */
export const withVacancyRank = <C extends { readonly id: string; readonly rank?: number }>(cells: readonly C[], vacant: ReadonlySet<string>): C[] =>
  cells.map(c => (vacant.has(c.id) ? { ...c, rank: -1 } : c));

export interface Vacancy { readonly cell: string; readonly version: string; readonly from: string; readonly at: string; readonly dueAt: string; readonly overdue: boolean; readonly filledAt?: string; readonly filledBy?: string }

/** Vacancies (the `vacated` events) folded with the later done requests that gave the cell a new writer / owner. Pure. */
export function vacancies(rows: readonly StageRow[], nowMs: number): Vacancy[] {
  const { lines, events } = projectStage(rows);
  const out: Vacancy[] = [];
  for (const e of events) {
    if (e.meta?.kind !== 'vacated') continue;
    const version = String(e.meta.version ?? '');
    const from = seatOf(String(e.meta.from ?? ''));
    const fill = lines.find((l: StageLine) => l.subject === e.subject && l.outcome === 'done' && l.at >= e.at && String(l.meta.version ?? '') === version
      && typeof l.meta.to === 'string' && !!l.meta.to && seatOf(l.meta.to as string) !== from && (l.meta.field === 'writer' || l.meta.field === 'owner'));
    const dueAt = String(e.meta.dueAt ?? e.at);
    out.push({ cell: e.subject, version, from, at: e.at, dueAt, overdue: !fill && nowMs > Date.parse(dueAt), ...(fill ? { filledAt: fill.at, filledBy: seatOf(fill.meta.to as string) } : {}) });
  }
  // A later vacancy on the same cell supersedes an earlier one.
  const last = new Map<string, Vacancy>();
  for (const v of out) last.set(`${v.version}/${v.cell}`, v);
  return [...last.values()];
}
export const openVacancies = (rows: readonly StageRow[], nowMs: number): Vacancy[] => vacancies(rows, nowMs).filter(v => !v.filledAt);

// ── live ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
function stateRoot(): string {
  const { releaseLedgerRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  return releaseLedgerRoot();
}

/** Is `seat` a coordinator (the work-pull policy's coordinator_depths of the federation ladder — the same test `eln work next`
 *  and DSP use)? Unreadable ladder = none. */
export function liveCoordinator(): (seat: string) => boolean {
  try {
    const { loadFederationLadder } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
    const { livePullPolicy } = require('../work-pull/index.js') as typeof import('../work-pull/index.js');
    const ladder = loadFederationLadder();
    const live = livePullPolicy();
    const depths = live.error ? [1, 2] : live.policy.coordinatorDepths;
    return (s) => { const seat = seatOf(s); return !!seat && (depths as readonly number[]).includes(ladder.depthOf(seat)); };
  } catch { return () => false; }
}

/** Record one request at the door. A supplied ID lets a caller retry missing phases. */
export function recordAssign(req: AssignRequest, outcome: 'done' | 'refused' | 'lost' | 'same', opts: { vacancy?: boolean; refusal?: string; now?: Date; id?: string } = {}): boolean {
  try {
    const { policy } = liveAssignPolicy();
    const root = stateRoot();
    const written = opts.id ? readStage(root, ASSIGN_STAGE).filter((row) => row.id === opts.id || row.id === `${opts.id}-vacated`) : [];
    let complete = true;
    for (const row of assignRows(policy, req, outcome, opts.now ?? new Date(), opts)) {
      if (written.some((entry) => entry.id === row.id && entry.phase === row.phase) || appendStage(root, row)) continue;
      if (opts.id) return false;
      complete = false;
    }
    return complete;
  } catch { return false; }
}

/** The door's check, live: undefined = pass · a line = refused (and the refused request is recorded). */
export function checkAssignDoor(req: AssignRequest): string | undefined {
  const { policy } = liveAssignPolicy();
  const refusal = assignRefusal(policy, req);
  if (refusal) recordAssign(req, 'refused', { refusal });
  return refusal;
}

export function liveOpenVacancies(nowMs = Date.now()): Vacancy[] {
  try { return openVacancies(readStage(stateRoot(), ASSIGN_STAGE), nowMs); } catch { return []; }
}

/** Overdue vacancies → one case each (kit/case-ledger domain assign-vacancy · owner = the YAML's overdue_case_owner). */
export function escalateOverdueVacancies(now = new Date()): number {
  try {
    const { policy } = liveAssignPolicy();
    const { openCase } = require('../case-ledger/index.js') as typeof import('../case-ledger/index.js');
    let n = 0;
    for (const v of liveOpenVacancies(now.getTime()).filter(x => x.overdue)) {
      if (openCase(stateRoot(), { domain: 'assign-vacancy', id: `${v.version}/${v.cell}`, subject: `${v.cell} writer empty since ${v.at} (was ${v.from})`, owner: policy.overdueCaseOwner,
        slaMin: policy.reassignWithinMin, by: policy.owner, why: `${policy.owner} did not reassign within ${policy.reassignWithinMin} min` }, now)) n += 1;
    }
    return n;
  } catch { return 0; }
}
