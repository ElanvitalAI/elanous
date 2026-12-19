// OP-REQUIREMENT-LOOP — the turn-end adapter: gather structured inputs, decide, open ONE continuation through the
// existing internal-turn door, persist. entry.ts stays a hook; every read is fail-soft (a gather error never blocks
// a turn end, it only seeds less).
import { randomUUID } from 'node:crypto';
import type { StartTurnIfIdleOptions, StartTurnIfIdleResult } from '../chat/internal-turn-contract.js';
import { debug } from '../debug/log.js';
import { liveByWake, routeDormant } from '../kit/mail-route/dormant.js';
import { readHandRoutes } from '../kit/mail-route/hand-routes.js';
import {
  decideTurnEnd, markStale, noteContinuationOpened, readStore, requirementStorePath, routeBlocked, seedRequirements, migrateUnreferencedDirectives, reconcileP0Closures, writeStore,
  type P0ClosureFacts, type Requirement, type SeedInput, type WaitFor, type WaitState,
} from './requirement-loop.js';
import { boardVersion } from '../release-loop/board-version.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

export const REQUIREMENT_LOOP_SEAT = 'OP';
const CATEGORY = 'op.requirements';

export interface RequirementTurnEndDeps {
  seat: string | null;
  /** This turn's text when its structured source is a person (`from.kind === 'human'`), else null. */
  /** A person's line in the seat (typed · TG-OP) — always a requirement (R ⓐ); `human: false` = a crown-flagged relayed mail. */
  humanTurn: { turnId: string; text: string; refs?: readonly string[]; kind?: string | null; announce?: boolean; human?: boolean } | null;
  startTurnIfIdle: (text: string, opts: StartTurnIfIdleOptions) => StartTurnIfIdleResult;
  notify?: (line: string) => void;
  now?: () => Date;
  stateRoot?: () => string;
  /** Test seam: replaces the checklist/commitment/waker reads. */
  gather?: () => Promise<{ seed: SeedInput; waitState: (r: Requirement) => WaitState }>;
  log?: (category: string, event: string, data: Record<string, unknown>) => void;
  /**
   * REQ-BLOCK-ROUTE-TO-ASKEE — a CEO card for a BLOCKED requirement, ONLY when routeBlocked says `ceo-card` (a CEO line with a
   * CEO-only gap). Returns the card id. Default: DecisionLedger.raiseOnce (ref req-blocked:<id>) with filled S/C/Q/A ⊕ a recommendation.
   */
  raiseException?: (r: Requirement, line: string, gap: string) => string | undefined;
  /** Posts one mail (re-ask · exception line). Returns the message id. Default: the mail store, from = the seat. */
  postMail?: (mail: { to: string; kind: 'question' | 'exception'; body: string; refs: string[] }, requestId?: string) => number | undefined;
  /** The coordinator seat above a seat (undefined = none known). Default: federation leadership → the seat itself for a leader, else OP. */
  coordinatorOf?: (seat: string) => string | undefined;
  /** Test seam for the same live-seat probe used by the mail entrance. */
  isLive?: (seat: string) => boolean;
}

function defaultRaiseException(seat: string, r: Requirement, line: string, gap: string): string | undefined {
  const { DecisionLedger } = require('../decisions/decision-ledger.js') as typeof import('../decisions/decision-ledger.js');
  const ref = `req-blocked:${r.id}`;
  const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
  const category = gap === 'policy' ? 'scope' : gap === 'irreversible' ? 'irreversible' : gap === 'money' ? 'money' : 'security';
  return new DecisionLedger().raiseOnce({
    title: clip(`[${seat} · ${gap} decision] ${r.title}`, 140), category,
    scqa: {
      s: clip(`CEO line: ${r.title}`, 230),
      c: clip(`${seat} cannot close it without a ${gap} decision`, 230),
      q: clip(`Approve the ${gap} step needed to close it?`, 230),
      a: clip(`Approve lets ${seat} finish: ${r.closeCondition}`, 230),
    },
    options: [
      { key: 'a', label: 'Approve', consequence: `${seat} carries out the ${gap} step and closes it with evidence` },
      { key: 'b', label: 'Hold', consequence: `${seat} stops the item and records why` },
    ],
    recommendation: { option: 'b', why: `a ${gap} step is not taken without an explicit approval` },
    raisedBy: { agent: `requirements:${seat}` }, refs: [ref, `seat:${seat}`, `gap:${gap}`, 'origin:ceo'],
    pendingQuestion: clip(line, 500),
  }, ref).id;
}

function defaultPostMail(seat: string): NonNullable<RequirementTurnEndDeps['postMail']> {
  return (mail, requestId) => {
    const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
    const input = { from: seat, to: mail.to, kind: mail.kind, body: mail.body, refs: mail.refs };
    const store = openMsgStore();
    return requestId ? store.postIdempotent(requestId, input).id : store.post(input, { dedupe: true }).id;
  };
}

function defaultCoordinatorOf(seat: string): string | undefined {
  try {
    const { liveSeatLeadership } = require('../seat/seat-leadership.js') as typeof import('../seat/seat-leadership.js');
    // A space lead / kingdom seat is its own coordinator; any other seat answers to HQ (OP) — which routeBlocked treats as «no one above».
    return liveSeatLeadership(seat)?.seat ?? 'OP';
  } catch { return undefined; }
}

/** `mail-reply:<id>` (the structured waker grammar, self-timer-watch.ts) → [id]; any other condition → []. */
export function mailReplyId(condition: string | undefined): number[] {
  if (!condition || !condition.startsWith('mail-reply:')) return [];
  const id = Number(condition.slice('mail-reply:'.length).trim().replace(/^#/, ''));
  return Number.isSafeInteger(id) && id > 0 ? [id] : [];
}

async function defaultStateRoot(): Promise<string> {
  const { elanousStateRoot } = await import('../autopilot/state-paths.js');
  return elanousStateRoot();
}

/** Recipient seat of a delegated mail, read from the mail store (read-only, fail-soft → undefined). */
async function mailRecipients(): Promise<(msgId: string) => string | undefined> {
  try {
    const { openMsgStoreReadOnly } = await import('../msg/msg-store.js');
    const store = openMsgStoreReadOnly();
    return (msgId) => {
      try { return store.getMessage(Number(msgId))?.to ?? undefined; } catch { return undefined; }
    };
  } catch (error) {
    debug.log(CATEGORY, 'gather-failed', { source: 'mail-store', error: String(error).slice(0, 200) });
    return () => undefined;
  }
}

/** Generated repair and auto cells carry an exact PR source. Mentions in prose are not bindings. */
export function p0ClosureCell(version: string, item: { id: string; status: string; source?: string }): P0ClosureFacts['cells'][number] {
  const pr = Number(/^PR #([1-9]\d*)$/u.exec(item.source ?? '')?.[1]);
  return { version, id: item.id, status: item.status, ...(Number.isSafeInteger(pr) ? { pr } : {}) };
}

/** P0 cells of the current release owned by OP ⊕ OP's open follow-up commitments bound to a waker. */
async function defaultGather(seat: string, requirements: readonly Requirement[]): Promise<{ seed: SeedInput; waitState: (r: Requirement) => WaitState }> {
  const seed: SeedInput = {};
  const { listChecklist, ownerMatches } = await import('../release-loop/checklist.js');
  const { releaseLedgerRoot } = await import('../instance/resolve.js');
  let currentVersion: string | undefined;
  try { currentVersion = boardVersion(); }
  catch (error) { debug.log(CATEGORY, 'gather-failed', { source: 'board-version', error: String(error).slice(0, 200) }); }
  const tracked = new Map<string, Set<string>>();
  for (const row of requirements) {
    if (row.source.kind !== 'p0-cell' || (row.status !== 'open' && row.status !== 'blocked' && row.status !== 'expired')) continue;
    const { version, cellId } = row.source;
    const ids = tracked.get(version) ?? new Set<string>();
    ids.add(cellId);
    tracked.set(version, ids);
  }
  const cells: P0ClosureFacts['cells'][number][] = [];
  for (const version of new Set(currentVersion ? [currentVersion, ...tracked.keys()] : tracked.keys())) {
    try {
      const items = listChecklist(version, releaseLedgerRoot()).items;
      const owned = version === currentVersion
        ? items.filter(item => item.priority === 'P0' && ownerMatches(item.owner, seat))
        : [];
      if (version === currentVersion) seed.p0Cells = owned.map(item => ({ ...item, version }));
      const existing = tracked.get(version);
      const ownedIds = new Set(owned.map(item => item.id));
      for (const item of items) {
        if (!existing?.has(item.id) && !ownedIds.has(item.id)) continue;
        cells.push(p0ClosureCell(version, item));
      }
    } catch (error) { debug.log(CATEGORY, 'gather-failed', { source: 'checklist', version, error: String(error).slice(0, 200) }); }
  }
  let mergedPrs: ReadonlySet<number> = new Set();
  if (cells.some(cell => cell.pr !== undefined && cell.status !== 'green' && cell.status !== 'done')) {
    try {
      const { defaultGreenTriageGitLog, parseMergeLog } = await import('../release-loop/green-triage.js');
      mergedPrs = new Set(parseMergeLog(defaultGreenTriageGitLog().log).keys());
    } catch (error) { debug.log(CATEGORY, 'gather-failed', { source: 'merged-prs', error: String(error).slice(0, 200) }); }
  }
  seed.p0ClosureFacts = { cells, mergedPrs };
  const wakerStatus = new Map<string, { status: WaitState; wait: WaitFor }>();
  try {
    const { CommitmentLedger } = await import('../commitment/ledger.js');
    const { listWakers } = await import('../msg/self-timer-watch.js');
    for (const w of listWakers(seat)) {
      // Later records win: a re-armed waker replaces a fired or expired one.
      wakerStatus.set(w.commitmentId, { status: w.status === 'cancelled' ? 'none' : w.status, wait: { commitmentId: w.commitmentId, condition: w.condition, deadlineAt: w.deadlineAt } });
    }
    const peerOf = await mailRecipients();
    seed.delegated = new CommitmentLedger().list(seat, { status: ['open', 'done'] })
      .filter((c) => c.sessionId.startsWith('msg:') && c.wakers.length > 0)
      .map((c) => {
        const msgId = c.sessionId.slice('msg:'.length);
        const peer = peerOf(msgId);
        return { commitmentId: c.id, msgId, text: c.text, status: c.status, ...(peer ? { peer } : {}),
          ...(c.doneEvidence ? { doneEvidence: c.doneEvidence } : {}), ...(wakerStatus.get(c.id) ? { wait: wakerStatus.get(c.id)!.wait } : {}) };
      });
  } catch (error) { debug.log(CATEGORY, 'gather-failed', { source: 'commitments', error: String(error).slice(0, 200) }); }
  return { seed, waitState: (r) => (r.waitFor ? wakerStatus.get(r.waitFor.commitmentId)?.status ?? 'none' : 'none') };
}

/**
 * Returns whether a continuation turn was opened. Only the OP seat has a requirement loop.
 * QUEUE-FINISH-FIRST: `pending` = a continuation was due (an open requirement the seat is working on) whether or not
 * the door opened it now — the entry queue holds ordinary mail while it is true. `waitingReplyTo` = the mail ids the
 * open requirements wait on (`mail-reply:<id>` waits) — a reply to one of them joins the current work.
 */
export async function runRequirementTurnEnd(deps: RequirementTurnEndDeps): Promise<{ opened: boolean; reason: string; pending?: boolean; waitingReplyTo?: number[] }> {
  if (!deps.seat || (deps.seat !== REQUIREMENT_LOOP_SEAT && !isOpFaceSeat(deps.seat))) return { opened: false, reason: 'not-op' };   // SEAT-RENAME-DIRECTOR
  const log = deps.log ?? ((c, e, d) => debug.log(c, e, d));
  const now = (deps.now ?? (() => new Date()))();
  const path = requirementStorePath(deps.stateRoot ? deps.stateRoot() : await defaultStateRoot(), deps.seat);
  const gathered = await (deps.gather ?? (() => defaultGather(deps.seat!, readStore(path).requirements)))();
  const store = readStore(path);
  const alreadyClosed = new Set(store.requirements.filter(r => r.status === 'closed').map(r => r.id));
  // R ④ — CEO requirements stored before this build with no evidence refs close as «superseded: pre-unify migration» (one digest line).
  const migrated = migrateUnreferencedDirectives(store, now.toISOString());
  if (migrated.length) {
    log(CATEGORY, 'superseded-pre-unify', { requirementIds: migrated, count: migrated.length });
    deps.notify?.(`requirements: ${migrated.length} pre-unify CEO item(s) without cell/PR/metric refs closed as superseded (pre-unify migration)`);
  }
  seedRequirements(store, { ...gathered.seed, ...(deps.humanTurn ? { directives: [{ human: true, ...deps.humanTurn }] } : {}) }, now.toISOString());
  if (gathered.seed.p0ClosureFacts) reconcileP0Closures(store, gathered.seed.p0ClosureFacts, now.toISOString());
  const decision = decideTurnEnd(store, { now, waitState: gathered.waitState });
  if (decision.escalated.length) log(CATEGORY, 'escalated', { requirementIds: decision.escalated, count: decision.escalated.length });
  for (const e of decision.expired) log(CATEGORY, 'expired', { requirementId: e.requirementId, line: e.line });
  for (const b of decision.blocked) log(CATEGORY, 'blocked', { requirementId: b.requirementId, code: 'SAME_GAP' });
  routeBlockedRequirements(store, decision.blocked, deps, now, log, () => writeStore(path, store));
  const waitingReplyTo = store.requirements
    .filter((r) => r.status === 'open' || r.status === 'blocked')
    .flatMap((r) => mailReplyId(r.waitFor?.condition));
  let result: { opened: boolean; reason: string; pending?: boolean; waitingReplyTo?: number[] } = {
    opened: false, reason: decision.capped.length ? 'capped' : 'none', pending: decision.continuation !== undefined && decision.continuation !== null, waitingReplyTo };
  if (decision.continuation) {
    const c = decision.continuation;
    const door = deps.startTurnIfIdle(c.text, { origin: 'goal-continue', reason: `requirement ${c.requirementId} open` });
    if (door.opened) {
      noteContinuationOpened(store, c, now);
      // R ① — one continuation system: a requirement continuation carries the same side-effect budget as a goal drive.
      try { (require('../llm/seat-action-stationarity.js') as typeof import('../llm/seat-action-stationarity.js')).armDriveContinuation(); } catch { /* fail-open */ }
      log(CATEGORY, 'continue', { requirementId: c.requirementId, requirementIds: c.items.map((item) => item.requirementId), fingerprint: c.fingerprint, turnId: door.turnId });
      result = { opened: true, reason: 'requirement-open', pending: true, waitingReplyTo };
    } else {
      // Not counted: the next turn end tries again with the same fingerprint still fresh.
      log(CATEGORY, 'continue-rejected', { requirementId: c.requirementId, reason: door.reason });
      result = { opened: false, reason: door.reason, pending: true, waitingReplyTo };
    }
  }
  if (decision.capped.length) log(CATEGORY, 'capped', { requirementIds: decision.capped });
  writeStore(path, store);
  for (const r of store.requirements) {
    if (r.source.kind !== 'p0-cell' || r.status !== 'closed' || alreadyClosed.has(r.id)) continue;
    const evidence = r.evidence;
    if (evidence?.kind === 'pr' || evidence?.kind === 'checklist') {
      const ref = evidence.kind === 'pr' ? `pr:${evidence.number}` : `checklist:${evidence.cellId}:${evidence.status}`;
      log(CATEGORY, 'closed', { requirementId: r.id, evidence: ref });
    }
  }
  return result;
}

/**
 * REQ-BLOCK-ROUTE-TO-ASKEE — every BLOCKED requirement goes to whoever is blocking it (re-ask → exception line), or closes
 * as stale. A CEO card only for a CEO line with a CEO-only gap. Fail-soft: a mail/card error is logged and retried next turn end.
 */
export function routeBlockedRequirements(
  store: { requirements: Requirement[] }, fresh: ReadonlyArray<{ requirementId: string; line: string }>, deps: RequirementTurnEndDeps, now: Date,
  log: (category: string, event: string, data: Record<string, unknown>) => void,
  persistBeforePost?: () => void,
): void {
  const seat = deps.seat!;
  const at = now.toISOString();
  const lineOf = new Map(fresh.map((b) => [b.requirementId, b.line]));
  const coordinatorOf = deps.coordinatorOf ?? defaultCoordinatorOf;
  const post = deps.postMail ?? defaultPostMail(seat);
  for (const r of store.requirements) {
    if (r.status !== 'blocked') continue;
    const route = routeBlocked(r, { seat, now, coordinatorOf });
    try {
      if (route.kind === 'ceo-card') {
        if (r.exceptionCard) continue;
        const card = (deps.raiseException ?? ((req, line, gap) => defaultRaiseException(seat, req, line, gap)))(r, lineOf.get(r.id) ?? r.title, route.gap);
        if (card) r.exceptionCard = card;
        log(CATEGORY, 'blocked-route', { requirementId: r.id, route: 'ceo-card', gap: route.gap, ...(card ? { card } : {}) });
      } else if (route.kind === 'reask') {
        const pending: NonNullable<NonNullable<Requirement['blockRoute']>['pendingReask']> = r.blockRoute?.pendingReask ?? { to: route.to, body: route.body, refs: [`req-reask:${r.id}`], reason: 'not delivered' };
        r.blockRoute = { ...r.blockRoute, pendingReask: pending };
        const isLive = deps.isLive ?? liveByWake();
        const dormant = readHandRoutes().dormant;
        const address = pending.to.trim().toUpperCase();
        const knownDormant = address in dormant.routes || dormant.resourceAddresses.has(address);
        const reroute = pending.target ?? routeDormant({ from: seat, to: pending.to, body: pending.body, refs: pending.refs }, { isLive });
        if (!pending.target && !reroute && knownDormant && !isLive(address)) {
          pending.reason = 'recipient dormant; no legal alternate';
          log(CATEGORY, 'blocked-route-pending', { requirementId: r.id, to: pending.to, reason: pending.reason });
          continue;
        }
        const target = reroute ?? pending;
        // Persist the exact delivery envelope before the irreversible post. On recovery neither
        // live-seat changes nor a process crash may change a request's payload.
        pending.target = { to: target.to, body: target.body, refs: target.refs };
        const requestId = pending.requestId ??= `requirement-reask:${randomUUID()}`;
        persistBeforePost?.();
        const msgId = post({ to: target.to, kind: 'question', body: target.body, refs: target.refs }, requestId);
        if (!msgId) throw new Error('re-ask post did not return a message id');
        const { pendingReask: _pending, ...rest } = r.blockRoute;
        r.blockRoute = { ...rest, reaskAt: at, reaskTo: target.to, reaskMsgId: msgId };
        log(CATEGORY, 'blocked-route', { requirementId: r.id, route: 'reask', to: target.to, msgId });
      } else if (route.kind === 'exception') {
        const msgId = post({ to: route.to, kind: 'exception', body: route.body, refs: [`req-exception:${r.id}`] });
        r.blockRoute = { ...r.blockRoute, exceptionAt: at, exceptionTo: route.to };
        log(CATEGORY, 'blocked-route', { requirementId: r.id, route: 'exception', to: route.to, ...(msgId ? { msgId } : {}) });
      } else if (route.kind === 'stale') {
        markStale(r, route.note, at);
        log(CATEGORY, 'stale', { requirementId: r.id, note: route.note });
      }
    } catch (error) {
      log(CATEGORY, 'blocked-route-failed', { requirementId: r.id, route: route.kind, error: String(error).slice(0, 200) });
    }
  }
}
