import { coreProofSettled, openCore, readReviewProof, reviewScenePass, type ReviewProof } from '../review-loop/proof.js';
// kit/stage-ledger/review — REVIEW-STAGE-ONE-LEDGER (0.4.1 P1 · 대표 11-30 20:3x · 우산 STAGE-LEDGER-1TO1).
//
// S: review state was scattered across five stores: land graph review-required rows, land-graph-cli readTerraReview
//    (review-results/pr-*.json), review-loop verdicts.jsonl & triage-*.json, guardian stage-slots review signal,
//    ReviewSlotLedger, and direct `eln self review` bypassing slots. The same PR×head could disagree across readers.
// C: «one stage · one ledger · one owner · everyone else reads» — `<stateRoot>/stage-ledger/review.jsonl` is the single
//    source of truth for every PR×head lifecycle: requested → assigned → running → result → consumed(land · judge).
// A: write owner = REVIEW-LOOP (and direct `eln self review` enters through the same ledger + slot door).
//    Four unified read projections serve land graph, judge, guardian stage-slots, and situation board (SITUATION-REVIEW-QUEUE).
//    Legacy `review-results/pr-<PR>-<head12>.json` and `triage-<PR>-<head12>.json` are emitted strictly as projections.
//
// 세 얼굴: 관측 = `<stateRoot>/stage-ledger/review.jsonl` ⊕ projectReviewLedger ⊕ four unified readers ⊕ SITUATION-REVIEW-QUEUE /
//          판단 근거 = graphs/policies/stage-ledger/review.yaml (pure rules, 0 LLM) /
//          수복과 인계 = read failure returns { ok: false, error } (never silent empty) · write failure returns { ok: false }
//          (never records success or projects legacy files) · concurrent same PR×head serialized via lock (deduped) ·
//          mid-review crash/restart reclaims stale holder and converges all readers to one state.
import { queueAgeMinutes } from '../stage-slots/index.js';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { acceptReviewRecord } from '../resource-facts/index.js';
import { portableByLayout } from '../host-paths/index.js';
import { appendStage, loadStagePolicy, parseStagePolicy, pathOf, requestId, stageLedgerPath, type StageOutcome, type StagePolicyBase, type StageRow } from './index.js';

export const REVIEW_STAGE = 'review';

export type ReviewState = 'requested' | 'assigned' | 'running' | 'result' | 'consumed';
export type ReviewDisposition = 'clear' | 'author-card';
export type ReviewConsumer = 'land' | 'judge';
export type ReviewVia = 'review-loop' | 'self-review' | 'land-graph' | 'land-train' | 'judge' | 'other';

const VALID_STATES: readonly ReviewState[] = ['requested', 'assigned', 'running', 'result', 'consumed'];
const ADDR_RE = /^[A-Z][A-Z0-9_-]{0,63}$/u;

export interface ReviewStagePolicy extends StagePolicyBase {
  readonly title: string;
  readonly subscribers: readonly string[];
  readonly states: readonly ReviewState[];
  readonly slot: {
    readonly requiredPaths: readonly string[];
    readonly staleMin: number;
  };
  readonly projections: {
    readonly reviewResultsDir: string;
    readonly prPrefix: string;
    readonly triagePrefix: string;
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const strList = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim().length > 0) ? (v as string[]) : null);

/** Parse graphs/policies/stage-ledger/review.yaml (fail-closed on any missing/invalid field). */
export function parseReviewStagePolicy(doc: unknown): { policy: ReviewStagePolicy | null; errors: string[] } {
  const base = parseStagePolicy(doc, REVIEW_STAGE);
  const errors = [...base.errors];
  const d = isObj(doc) ? doc : {};

  const subscribers = strList(d.subscribers) ?? [];
  for (const s of subscribers) if (!ADDR_RE.test(s)) errors.push(`subscribers: ${s} is not an address`);

  const rawStates = strList(d.states) ?? [];
  const states = rawStates.filter((s): s is ReviewState => (VALID_STATES as readonly string[]).includes(s));
  if (states.length !== VALID_STATES.length || states.length !== rawStates.length) {
    errors.push(`states: must list ${VALID_STATES.join(', ')}`);
  }

  const slotRaw = isObj(d.slot) ? d.slot : null;
  const requiredPaths = slotRaw ? strList(slotRaw.required_paths) : null;
  const staleMin = slotRaw && typeof slotRaw.stale_min === 'number' && Number.isFinite(slotRaw.stale_min) && slotRaw.stale_min > 0
    ? slotRaw.stale_min : null;
  if (!requiredPaths || !requiredPaths.length) errors.push('slot.required_paths: non-empty list of path ids');
  if (staleMin === null) errors.push('slot.stale_min: finite number > 0');

  const projRaw = isObj(d.projections) ? d.projections : null;
  const reviewResultsDir = projRaw && typeof projRaw.review_results_dir === 'string' && projRaw.review_results_dir.trim()
    ? projRaw.review_results_dir.trim() : null;
  const prPrefix = projRaw && typeof projRaw.pr_prefix === 'string' && projRaw.pr_prefix.trim()
    ? projRaw.pr_prefix.trim() : null;
  const triagePrefix = projRaw && typeof projRaw.triage_prefix === 'string' && projRaw.triage_prefix.trim()
    ? projRaw.triage_prefix.trim() : null;
  if (!reviewResultsDir || !prPrefix || !triagePrefix) {
    errors.push('projections: review_results_dir · pr_prefix · triage_prefix required');
  }

  if (errors.length || !base.policy) return { policy: null, errors };
  return {
    errors: [],
    policy: {
      ...base.policy,
      title: typeof d.title === 'string' && d.title.trim() ? d.title.trim() : REVIEW_STAGE,
      subscribers,
      states,
      slot: { requiredPaths: requiredPaths!, staleMin: staleMin! },
      projections: { reviewResultsDir: reviewResultsDir!, prPrefix: prPrefix!, triagePrefix: triagePrefix! },
    },
  };
}

export function loadReviewStagePolicy(root?: string): { policy: ReviewStagePolicy | null; errors: string[] } {
  const base = loadStagePolicy(REVIEW_STAGE, root);
  return base.policy ? parseReviewStagePolicy(base.policy.doc) : { policy: null, errors: base.errors };
}

// ── subject & lock ───────────────────────────────────────────────────────────────────────────────────────────────

/** Canonical PR×head subject key: `<pr>@<lowercase-head>`. */
export function reviewSubject(pr: number, head: string): string {
  return `${Math.floor(pr)}@${head.trim().toLowerCase()}`;
}

export function parseReviewSubject(subject: string): { pr: number; head: string } | null {
  const m = /^(\d+)@([0-9a-f]{7,40})$/iu.exec(subject.trim());
  if (!m) return null;
  return { pr: Number(m[1]), head: m[2]!.toLowerCase() };
}

const heldLocks = new Set<string>();
function lockPidAlive(path: string): boolean | null {
  let pid: number;
  try { pid = Number(readFileSync(path, 'utf8').trim()); } catch { return null; }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

function withReviewLock<T>(stateRoot: string, fn: () => T, onBusy: () => T, waitMs = 1500): T {
  const path = join(stateRoot, 'stage-ledger', 'review.lock');
  if (heldLocks.has(path)) return fn();
  try { mkdirSync(dirname(path), { recursive: true }); } catch { /* openSync reports failure */ }
  const until = Date.now() + waitMs;
  let fd: number | null = null;
  while (fd === null) {
    try { fd = openSync(path, 'wx'); writeSync(fd, String(process.pid)); break; }
    catch {
      if (Date.now() > until) return onBusy();
      const alive = lockPidAlive(path);
      if (alive === false) {
        try { unlinkSync(path); } catch { /* another taker won */ }
        continue;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  heldLocks.add(path);
  try { return fn(); } finally {
    heldLocks.delete(path);
    try { closeSync(fd); } catch { /* closed */ }
    try { unlinkSync(path); } catch { /* removed */ }
  }
}

// ── strict read / write storage abstraction (enables two-engine sim: Engine A in-memory · Engine B real files) ──

export interface ReviewLedgerReadResult {
  readonly ok: boolean;
  readonly rows: readonly StageRow[];
  readonly error?: string;
}

export interface ReviewLedgerStore {
  read(): ReviewLedgerReadResult;
  append(row: StageRow): { readonly ok: boolean; readonly error?: string };
  withLock<T>(fn: () => T, onBusy: () => T): T;
}

function validateReviewRow(row: StageRow): string | null {
  if (row.phase === 'result' && isObj(row.meta) && row.meta.reviewed === false) {
    const reason = typeof row.meta.failureReason === 'string' ? row.meta.failureReason.trim() : '';
    if (!reason) return 'reviewed:false row requires a non-empty failureReason';
  }
  return null;
}

/** Real filesystem store backed by `<stateRoot>/stage-ledger/review.jsonl`. Read errors are surfaced explicitly. */
export function fileReviewLedgerStore(stateRoot: string): ReviewLedgerStore {
  const ledgerPath = stageLedgerPath(stateRoot, REVIEW_STAGE);
  return {
    read(): ReviewLedgerReadResult {
      if (!existsSync(ledgerPath)) return { ok: true, rows: [] };
      let text: string;
      try {
        text = readFileSync(ledgerPath, 'utf8');
      } catch (e) {
        return { ok: false, rows: [], error: `review ledger unreadable (${ledgerPath}): ${e instanceof Error ? e.message : String(e)}` };
      }
      const rows: StageRow[] = [];
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!.trim();
        if (!line) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(line); }
        catch (e) {
          return { ok: false, rows: [], error: `review ledger corrupt JSON at line ${i + 1}: ${e instanceof Error ? e.message : String(e)}` };
        }
        if (!isObj(parsed) || parsed.stage !== REVIEW_STAGE || typeof parsed.id !== 'string' || typeof parsed.subject !== 'string') {
          return { ok: false, rows: [], error: `review ledger invalid row at line ${i + 1}` };
        }
        rows.push(parsed as unknown as StageRow);
      }
      return { ok: true, rows };
    },
    append(row: StageRow): { readonly ok: boolean; readonly error?: string } {
      const invalid = validateReviewRow(row);
      if (invalid) return { ok: false, error: invalid };
      const ok = appendStage(stateRoot, row);
      return ok ? { ok: true } : { ok: false, error: `review ledger append failed (${ledgerPath})` };
    },
    withLock<T>(fn: () => T, onBusy: () => T): T {
      return withReviewLock(stateRoot, fn, onBusy);
    },
  };
}

/** Deterministic in-memory store for Engine A simulations (supports fault injection for read/write failure tests). */
export function memoryReviewLedgerStore(faults: { failRead?: () => string | null; failWrite?: () => string | null } = {}): ReviewLedgerStore & { readonly rows: StageRow[] } {
  const rows: StageRow[] = [];
  return {
    rows,
    read(): ReviewLedgerReadResult {
      const err = faults.failRead?.();
      if (err) return { ok: false, rows: [], error: err };
      return { ok: true, rows: [...rows] };
    },
    append(row: StageRow): { readonly ok: boolean; readonly error?: string } {
      const err = faults.failWrite?.();
      if (err) return { ok: false, error: err };
      if (!row.actor?.trim() || !row.reason?.trim()) return { ok: false, error: 'actor and reason required' };
      const invalid = validateReviewRow(row);
      if (invalid) return { ok: false, error: invalid };
      rows.push(row);
      return { ok: true };
    },
    withLock<T>(fn: () => T): T {
      return fn();
    },
  };
}

// ── projection model ─────────────────────────────────────────────────────────────────────────────────────────────

export interface RejectedFinding { readonly text: string; readonly why: string }

export interface ReviewStageEntry extends ReviewProof {
  readonly subject: string;
  readonly pr: number;
  readonly head: string;
  readonly state: ReviewState;
  readonly ledgerId: string;
  readonly via: string;
  readonly requestedAt: string;
  readonly updatedAt: string;
  readonly reviewer: string | null;
  readonly engine: string | null;
  readonly model: string | null;
  readonly slotToken: string | null;
  readonly pid: number | null;
  readonly attempt: number;
  readonly startedAt: string | null;
  readonly heartbeatAt: string | null;
  readonly finishedAt: string | null;
  readonly reviewed: boolean;
  readonly verdict: string | null;
  readonly disposition: ReviewDisposition | null;
  readonly must: readonly string[];
  readonly edge: readonly string[];
  readonly rejected: readonly RejectedFinding[];
  readonly securityFindings: readonly string[];
  readonly securityReviewed?: boolean;
  readonly overload: boolean;
  readonly failed: boolean;
  readonly failureReason: string | null;
  readonly consumedBy: readonly ReviewConsumer[];
  readonly consumedAt: Readonly<Partial<Record<ReviewConsumer, string>>>;
  /** JUD-KINGDOM-LOOP-TAKEOVER: what the request asked for (`security-4` = a security-only judgment the judge butler requested for a
   *  landed head) · who asked · the cell it judges — kept across the later transitions. null = an ordinary review. */
  readonly scope?: string | null;
  readonly requestedBy?: string | null;
  readonly cell?: string | null;
  /** TRAIN-REVIEW-ASK-ORDER: when the land train last asked for this head (its latest `requested` row via land-train) · null = never.
   *  Kept apart from updatedAt — a later result of an OLDER head must not hide the train's newer ask (#43148 review). */
  readonly trainAskedAt?: string | null;
  /** Checkout selected by the train, preserved through assignment and results. */
  readonly trainRepo?: string | null;
  /** Requested delta base for this exact PR and head. */
  readonly since?: string;
}

export interface ReviewLedgerProjection {
  readonly entries: ReadonlyMap<string, ReviewStageEntry>;
  readonly byPr: ReadonlyMap<number, ReviewStageEntry>;
  readonly list: readonly ReviewStageEntry[];
}

const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strsOf = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))) : []);
const rejectedOf = (v: unknown): RejectedFinding[] => (Array.isArray(v)
  ? v.filter((x): x is RejectedFinding => isObj(x) && typeof x.text === 'string' && typeof x.why === 'string')
  : []);

/** Project raw review stage rows into one canonical ReviewStageEntry per PR×head. */
export function projectReviewLedger(rows: readonly StageRow[]): ReviewLedgerProjection {
  const entries = new Map<string, ReviewStageEntry>();
  for (const row of rows) {
    if (row.stage !== REVIEW_STAGE) continue;
    const parsed = parseReviewSubject(row.subject);
    if (!parsed) continue;
    const subject = reviewSubject(parsed.pr, parsed.head);
    const meta = (row.meta ?? {}) as Obj;
    const state = (VALID_STATES as readonly string[]).includes(String(meta.state ?? ''))
      ? (meta.state as ReviewState) : null;
    if (!state) continue;

    const prev = entries.get(subject);
    const prevConsumed = new Set<ReviewConsumer>(prev?.consumedBy ?? []);
    const consumedAt: Partial<Record<ReviewConsumer, string>> = { ...(prev?.consumedAt ?? {}) };
    if (state === 'consumed') {
      const consumer = meta.consumer === 'land' || meta.consumer === 'judge' ? meta.consumer : null;
      if (consumer) {
        prevConsumed.add(consumer);
        consumedAt[consumer] = row.at;
      }
    }

    const resetForNewAttempt = state === 'requested' && prev && (prev.state === 'running' || prev.state === 'assigned');
    const next: ReviewStageEntry = {
      subject,
      ...(strOrNull(meta.since) || prev?.since ? { since: strOrNull(meta.since) ?? prev?.since } : {}),
      pr: parsed.pr,
      head: parsed.head,
      state: state === 'consumed' && prev && prev.state !== 'result' && prev.state !== 'consumed' ? prev.state : state,
      ledgerId: row.id,
      via: strOrNull(meta.via) ?? row.path ?? prev?.via ?? 'other',
      requestedAt: prev?.requestedAt ?? row.at,
      updatedAt: row.at,
      reviewer: strOrNull(meta.reviewer) ?? (resetForNewAttempt ? null : prev?.reviewer ?? null),
      engine: strOrNull(meta.engine) ?? (resetForNewAttempt ? null : prev?.engine ?? null),
      model: strOrNull(meta.model) ?? prev?.model ?? null,
      slotToken: meta.slotToken === null ? null : strOrNull(meta.slotToken) ?? (resetForNewAttempt ? null : prev?.slotToken ?? null),
      pid: meta.pid === null ? null : numOrNull(meta.pid) ?? (resetForNewAttempt ? null : prev?.pid ?? null),
      attempt: numOrNull(meta.attempt) ?? prev?.attempt ?? 0,
      startedAt: strOrNull(meta.startedAt) ?? (state === 'running' ? row.at : resetForNewAttempt ? null : prev?.startedAt ?? null),
      heartbeatAt: strOrNull(meta.heartbeatAt) ?? (state === 'running' ? row.at : resetForNewAttempt ? null : prev?.heartbeatAt ?? null),
      finishedAt: state === 'result' ? row.at : prev?.finishedAt ?? null,
      reviewed: state === 'result' ? meta.reviewed === true : prev?.reviewed ?? false,
      verdict: state === 'result' ? strOrNull(meta.verdict) : prev?.verdict ?? null,
      disposition: state === 'result' && (meta.disposition === 'clear' || meta.disposition === 'author-card')
        ? meta.disposition : prev?.disposition ?? null,
      must: state === 'result' && meta.must !== undefined ? strsOf(meta.must) : prev?.must ?? [],
      edge: state === 'result' && meta.edge !== undefined ? strsOf(meta.edge) : prev?.edge ?? [],
      rejected: state === 'result' && meta.rejected !== undefined ? rejectedOf(meta.rejected) : prev?.rejected ?? [],
      ...readReviewProof(state === 'result' ? meta : { ...prev }),
      securityFindings: state === 'result' && meta.securityFindings !== undefined ? strsOf(meta.securityFindings) : prev?.securityFindings ?? [],
      securityReviewed: state === 'result'
        ? meta.securityReviewed === true || (strOrNull(meta.scope) ?? prev?.scope) === 'security-4'
        : prev?.securityReviewed,
      overload: state === 'result' ? meta.overload === true : prev?.overload ?? false,
      failed: state === 'result' ? meta.failed === true : prev?.failed ?? false,
      failureReason: state === 'result' ? strOrNull(meta.failureReason) : prev?.failureReason ?? null,
      consumedBy: [...prevConsumed].sort(),
      consumedAt,
      scope: strOrNull(meta.scope) ?? prev?.scope ?? null,
      requestedBy: state === 'requested' && strOrNull(meta.scope) ? strOrNull(row.actor) : prev?.requestedBy ?? (state === 'requested' ? strOrNull(row.actor) : null),
      cell: strOrNull(meta.cell) ?? prev?.cell ?? null,
      ...(state === 'requested' && strOrNull(meta.via) === 'land-train' && strOrNull(meta.trainRepo)
        // HOST-PATH-LITERALS-TO-CFG: a legacy row's host literal (`/Users/<u>/elanous-hq/latest`) folds to the token a writer stores
        // now (`${hq.root}/latest`) — the review loop resolves it on ITS host (kit/host-paths), never the writer's home.
        ? { trainRepo: portableByLayout(strOrNull(meta.trainRepo)!) } : prev?.trainRepo ? { trainRepo: prev.trainRepo } : {}),
      trainAskedAt: state === 'requested' && strOrNull(meta.via) === 'land-train' ? row.at : prev?.trainAskedAt ?? null,
    };
    entries.set(subject, next);
  }

  const list = [...entries.values()].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt) || a.pr - b.pr || a.head.localeCompare(b.head));
  const byPr = new Map<number, ReviewStageEntry>();
  for (const e of list) {
    const cur = byPr.get(e.pr);
    if (!cur || e.updatedAt >= cur.updatedAt) byPr.set(e.pr, e);
  }
  return { entries, byPr, list };
}

// ── write transitions (all serialized through store.withLock · fail-closed on write error) ───────────────────────

export interface ReviewIo {
  readonly store: ReviewLedgerStore;
  readonly policy: ReviewStagePolicy;
  /** Optional directory for legacy `review-results/` projections (written ONLY from ledger entries). */
  readonly resultsDir?: string;
  /** Process liveness check for mid-review restart / stale recovery. */
  readonly pidAlive?: (pid: number) => boolean;
}

export type ReviewTransitionResult =
  | { readonly ok: true; readonly id: string; readonly entry: ReviewStageEntry; readonly deduped?: boolean }
  | { readonly ok: false; readonly reason: string; readonly existing?: ReviewStageEntry };

function isEntryActive(entry: ReviewStageEntry, nowMs: number, staleMin: number, pidAlive?: (pid: number) => boolean): boolean {
  if (entry.state !== 'assigned' && entry.state !== 'running') return false;
  if (entry.pid !== null && pidAlive && !pidAlive(entry.pid)) return false;
  const hb = Date.parse(entry.heartbeatAt ?? entry.startedAt ?? entry.updatedAt);
  if (!Number.isFinite(hb)) return false;
  return nowMs - hb < staleMin * 60_000;
}

function appendTransition(
  io: ReviewIo,
  input: {
    readonly pr: number;
    readonly head: string;
    readonly state: ReviewState;
    readonly actor: string;
    readonly via: ReviewVia;
    readonly reason: string;
    readonly phase: StageRow['phase'];
    readonly outcome?: StageOutcome;
    readonly meta: Obj;
    readonly rejectIfActive?: boolean;
    /** TRAIN-REVIEW-ASK-ORDER: a land-train ask on a head still only `requested` re-registers once its last train ask is this old. */
    readonly refreshAfterMs?: number;
  },
  now: Date = new Date(),
): ReviewTransitionResult {
  const subject = reviewSubject(input.pr, input.head);
  return io.store.withLock((): ReviewTransitionResult => {
    const read = io.store.read();
    if (!read.ok) return { ok: false, reason: read.error ?? 'review ledger unreadable' };
    const proj = projectReviewLedger(read.rows);
    const cur = proj.entries.get(subject);

    if (input.rejectIfActive && cur && isEntryActive(cur, now.getTime(), io.policy.slot.staleMin, io.pidAlive)) {
      return { ok: false, reason: `already-reviewing (${cur.reviewer ?? 'unknown'} · state=${cur.state})`, existing: cur };
    }
    if (input.state === 'requested' && cur && (cur.state === 'requested' || cur.state === 'assigned' || cur.state === 'running' || cur.state === 'result' || cur.state === 'consumed')) {
      // Idempotent request unless the previous active run crashed/stalled and needs recovery.
      if (cur.state === 'assigned' || cur.state === 'running') {
        if (isEntryActive(cur, now.getTime(), io.policy.slot.staleMin, io.pidAlive)) {
          return { ok: true, id: cur.ledgerId, entry: cur, deduped: true };
        }
      } else if (!(input.meta.scope && cur.scope !== input.meta.scope && (cur.state === 'requested' || (cur.state === 'result' && !cur.reviewed)))
        // TRAIN-REVIEW-SELF-DISPATCH: the land train's ask on a head another door requested (or whose result reviewed nothing) is
        // recorded once (via land-train) — the review loop serves the train's asks even after the land graph stopped listing the head.
        && !(input.via === 'land-train' && cur.via !== 'land-train' && (cur.state === 'requested' || (cur.state === 'result' && !cur.reviewed)))
        // TRAIN-REVIEW-ASK-ORDER: a head the train still holds keeps a fresh ask (one row per refresh window) — the loop's age gate
        // drops only heads nobody holds any more, never a held head whose first ask was long ago.
        && !(input.via === 'land-train' && typeof input.meta.trainRepo === 'string' && input.meta.trainRepo && portableByLayout(input.meta.trainRepo) !== cur.trainRepo
          && (cur.state === 'requested' || (cur.state === 'result' && !cur.reviewed)))
        && !(input.via === 'land-train' && cur.state === 'requested' && input.refreshAfterMs !== undefined
          && now.getTime() - Date.parse(cur.trainAskedAt ?? cur.requestedAt) >= input.refreshAfterMs)) {
        // JUD-KINGDOM-LOOP-TAKEOVER: a scoped (security-4) request on a head that is still only requested, or whose last result reviewed
        // nothing (failed · overload), and carries no scope records the scope — the review loop's judge waits then pick it up even after
        // the land graph stopped listing it (landed). Everything else stays idempotent (an active run keeps running · a reviewed result
        // is read by the judge as is).
        return { ok: true, id: cur.ledgerId, entry: cur, deduped: true };
      }
    }

    const id = cur?.ledgerId && input.state !== 'requested' ? cur.ledgerId : requestId(REVIEW_STAGE, now);
    const row: StageRow = {
      stage: REVIEW_STAGE,
      id,
      phase: input.phase,
      at: now.toISOString(),
      actor: input.actor.trim().toUpperCase(),
      reason: input.reason.trim(),
      path: pathOf(io.policy.paths, { via: input.via }),
      subject,
      ...(input.outcome ? { outcome: input.outcome } : {}),
      meta: { state: input.state, via: input.via, pr: input.pr, head: input.head.toLowerCase(), ...input.meta },
    };

    const written = io.store.append(row);
    if (!written.ok) return { ok: false, reason: written.error ?? 'review ledger write failed' };

    const nextProj = projectReviewLedger([...read.rows, row]);
    const entry = nextProj.entries.get(subject)!;
    if (input.state === 'result' && io.resultsDir && entry.reviewed) {
      syncLegacyProjections(entry, io.resultsDir, io.policy);
    }
    return { ok: true, id, entry };
  }, () => ({ ok: false, reason: 'review ledger busy' }));
}

export function requestReview(
  io: ReviewIo,
  input: { pr: number; head: string; actor: string; via: ReviewVia; reason?: string; refreshAfterMs?: number;
    /** JUD-KINGDOM-LOOP-TAKEOVER: `security-4` = a security-only judgment (the judge butler · a landed head) · `cell` = the cell it judges. */
    scope?: string; cell?: string; trainRepo?: string; since?: string },
  now: Date = new Date(),
): ReviewTransitionResult {
  return appendTransition(io, {
    pr: input.pr,
    head: input.head,
    state: 'requested',
    actor: input.actor,
    via: input.via,
    reason: input.reason ?? 'review-required',
    phase: 'request',
    ...(input.refreshAfterMs !== undefined ? { refreshAfterMs: input.refreshAfterMs } : {}),
    meta: { ...(input.since ? { since: input.since } : {}), ...(input.scope ? { scope: input.scope } : {}), ...(input.cell ? { cell: input.cell } : {}), ...(input.trainRepo ? { trainRepo: portableByLayout(input.trainRepo) } : {}) },
  }, now);
}

export function assignReview(
  io: ReviewIo,
  input: { pr: number; head: string; actor: string; via: ReviewVia; reviewer: string; engine?: string; slotToken: string | null; attempt?: number; reason?: string },
  now: Date = new Date(),
): ReviewTransitionResult {
  return appendTransition(io, {
    pr: input.pr,
    head: input.head,
    state: 'assigned',
    actor: input.actor,
    via: input.via,
    reason: input.reason ?? `assigned reviewer=${input.reviewer}`,
    phase: 'exec',
    rejectIfActive: true,
    meta: {
      reviewer: input.reviewer,
      ...(input.engine ? { engine: input.engine } : {}),
      slotToken: input.slotToken,
      ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
    },
  }, now);
}

export function startReviewRun(
  io: ReviewIo,
  input: { pr: number; head: string; actor: string; via: ReviewVia; reviewer: string; engine?: string; slotToken: string | null; pid: number | null; attempt?: number; reason?: string },
  now: Date = new Date(),
): ReviewTransitionResult {
  return appendTransition(io, {
    pr: input.pr,
    head: input.head,
    state: 'running',
    actor: input.actor,
    via: input.via,
    reason: input.reason ?? `running reviewer=${input.reviewer}`,
    phase: 'exec',
    meta: {
      reviewer: input.reviewer,
      ...(input.engine ? { engine: input.engine } : {}),
      slotToken: input.slotToken,
      pid: input.pid,
      startedAt: now.toISOString(),
      heartbeatAt: now.toISOString(),
      ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
    },
  }, now);
}

export function recordReviewResult(
  io: ReviewIo,
  input: {
    pr: number;
    head: string;
    actor: string;
    via: ReviewVia;
    reviewer: string;
    model?: string;
    reviewed: boolean;
    verdict: string | null;
    disposition?: ReviewDisposition;
    must?: readonly string[];
    edge?: readonly string[];
    rejected?: readonly RejectedFinding[];
    securityFindings?: readonly string[];
    overload?: boolean;
    failed?: boolean;
    failureReason?: string | null;
    /** The CLI refusal class, including a relay refusal that leaves the PR waiting for retry. */
    refused?: string | null;
    reason?: string;
    /** REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①: one review run's identity (slot token or placement call ⊕ reviewer) — two writers of
     *  the same run share it, so the PR-head bound counts runs, not rows. */
    runId?: string | null;
  } & ReviewProof,
  now: Date = new Date(),
): ReviewTransitionResult {
  const failureReason = typeof input.failureReason === 'string' ? input.failureReason.trim() : '';
  if (!input.reviewed && !failureReason) {
    return { ok: false, reason: 'reviewed:false row requires a non-empty failureReason' };
  }
  const securityFindings = input.securityFindings ?? [];
  const proof = readReviewProof({ ...input });
  const must = proof.findings ? [...new Set([...securityFindings, ...openCore(proof).map(f => f.text)])] : input.must ?? securityFindings;
  const disposition: ReviewDisposition = proof.findings
    ? coreProofSettled(proof, securityFindings, reviewScenePass(input.pr, input.head)) ? 'clear' : 'author-card'
    : input.disposition ?? (securityFindings.length > 0 || must.length > 0 ? 'author-card' : 'clear');
  const outcome: StageOutcome = input.reviewed ? 'done' : input.refused ? 'refused' : 'lost';
  return appendTransition(io, {
    pr: input.pr,
    head: input.head,
    state: 'result',
    actor: input.actor,
    via: input.via,
    reason: input.reason ?? (input.reviewed ? `verdict=${input.verdict ?? 'unknown'} disposition=${disposition}`
      : input.refused ? `refused: ${input.refused}` : `failed=${failureReason}`),
    phase: 'result',
    outcome,
    meta: {
      reviewer: input.reviewer,
      ...(input.model ? { model: input.model } : {}),
      reviewed: input.reviewed,
      verdict: input.verdict,
      disposition,
      must,
      edge: proof.findings ? proof.findings.filter(f => f.class === 'edge').map(f => f.text) : input.edge ?? [],
      rejected: input.rejected ?? [],
      securityFindings,
      securityReviewed: input.securityFindings !== undefined,
      ...proof,
      overload: input.overload === true,
      failed: !input.refused && (input.failed === true || !input.reviewed),
      ...(failureReason ? { failureReason } : {}),
      ...(input.refused ? { refused: input.refused } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      slotToken: null,
      pid: null,
    },
  }, now);
}

export function markReviewConsumed(
  io: ReviewIo,
  input: { pr: number; head: string; consumer: ReviewConsumer; actor: string; reason?: string },
  now: Date = new Date(),
): ReviewTransitionResult {
  return appendTransition(io, {
    pr: input.pr,
    head: input.head,
    state: 'consumed',
    actor: input.actor,
    via: input.consumer === 'land' ? 'land-graph' : 'judge',
    reason: input.reason ?? `consumed by ${input.consumer}`,
    phase: 'event',
    outcome: 'done',
    meta: { consumer: input.consumer },
  }, now);
}

// ── unified self-review door (enforces slot + one ledger, zero bypass) ───────────────────────────────────────────

export interface ReviewSlotAcquireResult {
  readonly status: string;
  readonly token?: string;
  readonly slot?: string;
  readonly reason?: string;
}

export interface ReviewSlotPort {
  acquire(input: { pr: string; head: string; seat: string; engine: string }): ReviewSlotAcquireResult;
  release(token: string, outcome: Record<string, unknown>): void;
}

export interface SelfReviewDoorInput {
  readonly pr: number;
  readonly head: string;
  readonly actor: string;
  readonly reviewer: string;
  readonly engine: string;
  readonly model: string;
  readonly pid?: number | null;
  readonly via?: ReviewVia;
  /** Existing slot token when invoked by review-loop (avoids double-acquiring a slot). */
  readonly existingSlotToken?: string | null;
}

export interface SelfReviewWorkOutput extends ReviewProof {
  readonly reviewed: boolean;
  readonly verdict: string | null;
  readonly securityFindings?: readonly string[];
  readonly must?: readonly string[];
  readonly edge?: readonly string[];
  readonly rejected?: readonly RejectedFinding[];
  readonly disposition?: ReviewDisposition;
  readonly model?: string;
  readonly overload?: boolean;
  readonly failureReason?: string;
}

export type SelfReviewDoorResult =
  | { readonly ok: true; readonly entry: ReviewStageEntry; readonly slotUsed: boolean; readonly slotToken: string | null }
  | { readonly ok: false; readonly reason: string; readonly slotUsed: boolean };

/**
 * Single door for direct `eln self review` and review-loop executions:
 *   1. Acquires a review slot (unless caller already holds one via `existingSlotToken`).
 *   2. Records `requested → assigned → running` on the ONE review stage ledger (fail-closed on write failure).
 *   3. Runs `work()` and records `result` on the ONE review stage ledger (fail-closed — never claims success on write error).
 *   4. Projects legacy `review-results/` files strictly from the committed ledger entry.
 *   5. Always releases the acquired slot in `finally`.
 */
export async function runSelfReviewThroughDoor(
  io: ReviewIo,
  slotPort: ReviewSlotPort,
  input: SelfReviewDoorInput,
  work: () => Promise<SelfReviewWorkOutput> | SelfReviewWorkOutput,
  now: () => Date = () => new Date(),
): Promise<SelfReviewDoorResult> {
  const via: ReviewVia = input.via ?? 'self-review';
  let acquiredToken: string | null = null;
  let slotUsed = false;

  if (input.existingSlotToken) {
    slotUsed = true;
  } else {
    const acq = slotPort.acquire({ pr: String(input.pr), head: input.head, seat: input.actor, engine: input.engine });
    if (acq.status !== 'acquired' || !acq.token) {
      return { ok: false, reason: `slot ${acq.status}${acq.reason ? `: ${acq.reason}` : ''}`, slotUsed: false };
    }
    acquiredToken = acq.token;
    slotUsed = true;
  }

  const token = acquiredToken ?? input.existingSlotToken ?? null;
  try {
    const req = requestReview(io, { pr: input.pr, head: input.head, actor: input.actor, via, reason: `${via} start` }, now());
    if (!req.ok) return { ok: false, reason: req.reason, slotUsed };

    const assigned = assignReview(io, {
      pr: input.pr, head: input.head, actor: input.actor, via, reviewer: input.reviewer, engine: input.engine, slotToken: token,
    }, now());
    if (!assigned.ok) return { ok: false, reason: assigned.reason, slotUsed };

    const running = startReviewRun(io, {
      pr: input.pr, head: input.head, actor: input.actor, via, reviewer: input.reviewer, engine: input.engine, slotToken: token, pid: input.pid ?? process.pid,
    }, now());
    if (!running.ok) return { ok: false, reason: running.reason, slotUsed };

    const out = await work();
    const recorded = recordReviewResult(io, {
      pr: input.pr,
      head: input.head,
      actor: input.actor,
      via,
      reviewer: input.reviewer,
      model: out.model ?? input.model,
      reviewed: out.reviewed,
      verdict: out.verdict,
      ...(out.disposition ? { disposition: out.disposition } : {}),
      ...(out.must ? { must: out.must } : {}),
      ...(out.edge ? { edge: out.edge } : {}),
      ...(out.rejected ? { rejected: out.rejected } : {}),
      ...readReviewProof({ ...out }),
      ...(out.securityFindings ? { securityFindings: out.securityFindings } : {}),
      ...(out.overload ? { overload: true } : {}),
      ...(out.failureReason ? { failureReason: out.failureReason } : {}),
    }, now());
    if (!recorded.ok) return { ok: false, reason: recorded.reason, slotUsed };
    return { ok: true, entry: recorded.entry, slotUsed, slotToken: token };
  } finally {
    if (acquiredToken) {
      try { slotPort.release(acquiredToken, { by: input.actor, pr: input.pr, head: input.head }); } catch { /* best effort release */ }
    }
  }
}

// ── four read-only consumer projections (ALL read from the SAME ReviewLedgerProjection) ─────────────────────────

/** 1. Land graph reader (same contract as land-graph-cli readTerraReview). */
export function readLandReview(
  proj: ReviewLedgerProjection,
  pr: number,
  head: string,
): { readonly verdict: string; readonly securityFindings: readonly string[]; readonly mustFix?: readonly string[] } | null {
  const entry = proj.entries.get(reviewSubject(pr, head));
  if (!entry || !entry.reviewed || !entry.verdict) return null;
  if (entry.state !== 'result' && entry.state !== 'consumed') return null;
  if (!acceptReviewRecord({ respondedModel: entry.model, model: entry.reviewer }).ok) return null;
  if (entry.findings) {
    return {
      verdict: coreProofSettled(entry, entry.securityFindings, reviewScenePass(pr, head)) ? 'warn' : 'fail',
      securityFindings: entry.securityFindings,
      mustFix: entry.findings.filter(f => f.class === 'core' && f.fixed !== true).map(f => f.text),
    };
  }
  // Waive ordinary FAILs at the land projection; security judgments and findings remain blocking.
  if (entry.securityFindings.length === 0 && entry.scope !== 'security-4' && entry.verdict.toLowerCase() === 'fail') {
    return { verdict: 'warn', securityFindings: [] };
  }
  if (entry.securityFindings.length === 0 && entry.must.length === 0 && entry.disposition === 'clear' && !(entry.scope === 'security-4' && entry.verdict.toLowerCase() === 'fail') && !['pass', 'warn'].includes(entry.verdict.toLowerCase())) {
    return { verdict: 'warn', securityFindings: [] };
  }
  return {
    verdict: entry.verdict,
    securityFindings: [...entry.securityFindings],
    ...(entry.securityFindings.length === 0 && entry.must.length ? { mustFix: [...entry.must] } : {}),
  };
}

/** 2. Judge butler reader (verdict · triage disposition · security findings · consumption). */
export interface JudgeReviewView {
  readonly pr: number;
  readonly head: string;
  readonly state: ReviewState;
  readonly reviewer: string | null;
  readonly attempt: number;
  readonly verdict: string | null;
  readonly disposition: ReviewDisposition | null;
  readonly must: readonly string[];
  readonly edge: readonly string[];
  readonly rejected: readonly RejectedFinding[];
  readonly securityFindings: readonly string[];
  readonly consumedBy: readonly ReviewConsumer[];
}

export function readJudgeReview(proj: ReviewLedgerProjection, pr: number, head: string): JudgeReviewView | null {
  const entry = proj.entries.get(reviewSubject(pr, head));
  if (!entry) return null;
  return {
    pr: entry.pr,
    head: entry.head,
    state: entry.state,
    reviewer: entry.reviewer,
    attempt: entry.attempt,
    verdict: entry.verdict,
    disposition: entry.disposition,
    must: entry.must,
    edge: entry.edge,
    rejected: entry.rejected,
    securityFindings: entry.securityFindings,
    consumedBy: entry.consumedBy,
  };
}

/** 3. Guardian stage-slots reader (waiting · inflight · done · overload since `sinceMs`). */
export interface GuardianReviewActivity {
  readonly waitMinutes: readonly number[];
  readonly waiting: number;
  readonly inflight: number;
  readonly done: number;
  readonly overload: number;
}

export function readGuardianReviewActivity(
  proj: ReviewLedgerProjection,
  sinceMs: number,
  nowMs: number,
  opts: { staleMin?: number; pidAlive?: (pid: number) => boolean } = {},
): GuardianReviewActivity {
  const staleMin = opts.staleMin ?? 15;
  let waiting = 0;
  let inflight = 0;
  let done = 0;
  let overload = 0;
  const waitMinutes: number[] = [];
  for (const e of proj.list) {
    const active = e.state === 'assigned' || e.state === 'running';
    if (e.state === 'requested' || (active && !isEntryActive(e, nowMs, staleMin, opts.pidAlive))) {
      waiting++;
      waitMinutes.push(...queueAgeMinutes(nowMs, e.requestedAt));
    } else if (active) {
      inflight++;
    } else if (e.state === 'result' || e.state === 'consumed') {
      const finMs = Date.parse(e.finishedAt ?? e.updatedAt);
      if (Number.isFinite(finMs) && finMs > sinceMs) {
        if (e.reviewed) done++;
        else if (e.overload) overload++;
      }
    }
  }
  return { waiting, inflight, done, overload, waitMinutes };
}

/** 4. Situation board reader (`SITUATION-REVIEW-QUEUE` — fed into kit/liaison Situation). */
export interface ReviewQueueSummary {
  readonly waiting: number;
  readonly running: number;
  readonly done: number;
  readonly cleared: number;
  readonly blocked: number;
  readonly cap: number | null;
}

export function readReviewQueueSummary(
  proj: ReviewLedgerProjection,
  opts: { nowMs?: number; staleMin?: number; cap?: number | null; pidAlive?: (pid: number) => boolean } = {},
): ReviewQueueSummary {
  const nowMs = opts.nowMs ?? Date.now();
  const staleMin = opts.staleMin ?? 15;
  let waiting = 0;
  let running = 0;
  let done = 0;
  let cleared = 0;
  let blocked = 0;
  for (const e of proj.list) {
    if (e.state === 'requested') waiting++;
    else if (e.state === 'assigned' || e.state === 'running') {
      if (isEntryActive(e, nowMs, staleMin, opts.pidAlive)) running++;
      else waiting++;
    } else if (e.state === 'result' || e.state === 'consumed') {
      if (e.reviewed) {
        done++;
        if (e.disposition === 'clear') cleared++;
        else blocked++;
      }
    }
  }
  return { waiting, running, done, cleared, blocked, cap: opts.cap ?? null };
}

export function reviewQueueLine(q: ReviewQueueSummary | null | undefined): string {
  if (!q) return '';
  const capPart = q.cap !== null ? `/${q.cap}` : '';
  return `리뷰 큐 대기 ${q.waiting} · 진행 ${q.running}${capPart} · 완료 ${q.done}(통과 ${q.cleared}·필수 ${q.blocked})`;
}

// ── legacy file projections (review-results/pr-<PR>-<head12>.json & triage-<PR>-<head12>.json) ───────────────────

export function legacyPrResultPath(resultsDir: string, pr: number, head: string, policy?: Pick<ReviewStagePolicy, 'projections'>): string {
  const prefix = policy?.projections.prPrefix ?? 'pr-';
  return join(resultsDir, `${prefix}${pr}-${head.slice(0, 12).toLowerCase()}.json`);
}

export function legacyTriagePath(resultsDir: string, pr: number, head: string, policy?: Pick<ReviewStagePolicy, 'projections'>): string {
  const prefix = policy?.projections.triagePrefix ?? 'triage-';
  return join(resultsDir, `${prefix}${pr}-${head.slice(0, 12).toLowerCase()}.json`);
}

/** Pure projection of a completed ReviewStageEntry into the legacy `review-results/pr-<PR>-<head12>.json` shape. */
export function projectLegacyReviewResult(entry: ReviewStageEntry): Record<string, unknown> {
  return {
    ...readReviewProof({ ...entry }),
    projectedFrom: 'stage-ledger/review',
    ledgerId: entry.ledgerId,
    pr: entry.pr,
    headCommit: entry.head,
    reviewed: entry.reviewed,
    verdict: entry.verdict,
    reviewer: entry.reviewer,
    respondedModel: entry.model ?? entry.reviewer,
    model: entry.model ?? entry.reviewer,
    securityFindings: entry.securityFindings.map((s) => ({ kind: 'security', text: s })),
    securityReviewed: entry.securityReviewed === true,
    mustFix: [...entry.must],
    shouldFix: [...entry.edge],
    disposition: entry.disposition,
    at: entry.finishedAt ?? entry.updatedAt,
  };
}

/** Pure projection of a clear-triaged non-PASS/WARN entry into `review-results/triage-<PR>-<head12>.json` (null if unnecessary). */
export function projectLegacyTriage(entry: ReviewStageEntry): Record<string, unknown> | null {
  if (!entry.reviewed || entry.disposition !== 'clear' || !entry.verdict) return null;
  if (['pass', 'warn'].includes(entry.verdict.toLowerCase())) return null;
  return {
    ...readReviewProof({ ...entry }),
    projectedFrom: 'stage-ledger/review',
    ledgerId: entry.ledgerId,
    verdict: 'clear',
    headCommit: entry.head,
    by: 'loop:review-loop',
    reviewer: entry.reviewer,
    reviewVerdict: entry.verdict,
    rejected: [...entry.rejected],
    edge: [...entry.edge],
    at: entry.finishedAt ?? entry.updatedAt,
  };
}

/** Write legacy `review-results/` files strictly as atomic projections of a committed ledger entry. */
export function syncLegacyProjections(
  entry: ReviewStageEntry,
  resultsDir: string,
  policy?: Pick<ReviewStagePolicy, 'projections'>,
): { readonly prPath: string | null; readonly triagePath: string | null } {
  if (!entry.reviewed) return { prPath: null, triagePath: null };
  mkdirSync(resultsDir, { recursive: true });
  const prPath = legacyPrResultPath(resultsDir, entry.pr, entry.head, policy);
  const prTmp = `${prPath}.${process.pid}.tmp`;
  writeFileSync(prTmp, `${JSON.stringify(projectLegacyReviewResult(entry), null, 2)}\n`, 'utf8');
  renameSync(prTmp, prPath);

  const triageObj = projectLegacyTriage(entry);
  let triagePath: string | null = null;
  if (triageObj) {
    triagePath = legacyTriagePath(resultsDir, entry.pr, entry.head, policy);
    const tTmp = `${triagePath}.${process.pid}.tmp`;
    writeFileSync(tTmp, `${JSON.stringify(triageObj, null, 2)}\n`, 'utf8');
    renameSync(tTmp, triagePath);
  }
  return { prPath, triagePath };
}
