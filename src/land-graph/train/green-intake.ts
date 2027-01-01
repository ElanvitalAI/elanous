import { basename, dirname, join } from 'node:path';
import { headTicket } from './desk-ticket.js';
import { readFileSync, statSync, watch, watchFile, unwatchFile } from 'node:fs';
import { customerNameRefusal } from '../../kit/receipt/customer-name.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { retryDroppedGreen, retryHost } from './host-environment.js';
import { focusedDisagreement, otherHeadWitness } from '../focused-disagreement.js';
import { indexPregateReceiptDirs, readPregateReceipt, readPregateRedReceipts } from '../../kit/receipt/index.js';
import { greenMark, fileQueueStore, isP0Line, parseQueue, type QueueLine, type ServeDeps } from './queue.js';
import type { RoundTriage } from '../../kit/review-loop/inter-round.js';
import type { IdentityMatch, RecordedPatchId } from '../../kit/receipt-identity/index.js';
import { evictedHeadOf } from './stale-evict.js';
import { droppedHeadOf, type QueueDrop } from './queue-drop.js';

/** `recorded` = the PR-own patch-id the pregate wrote into the receipt (`patchIdVerbatim`) — decides a carry when the old head is gone. */
type Receipt = { host?: string; pr: number; head: string; receipt: string; at: number; recorded?: RecordedPatchId };
/**
 * SMART-RECEIPT-ONE slice 1: «does a GREEN of `receiptHead` stand for the PR's `head` now?» is asked of the ONE validity door
 * (kit/receipt-identity `carries('pregate-green', …)` · policy land-review-hold.yaml `identity.carry.pregate_green`) — the same door
 * the train's verifyReceipt already uses for the car it boards. Before: the intake alone keyed on the head sha, so a main-merge head
 * with an unchanged own diff read «stale-head» at the door while the train would have carried it. Absent port = same-head only.
 */
export type GreenCarries = (pr: number, receiptHead: string, head: string, recorded?: RecordedPatchId) => IdentityMatch;
/** `roundVerdict` = REVIEW-INTER-ROUND-TRIAGE: what the capped PR's last round decided — the intake executes it instead of only skipping.
 *  `held` = TRAIN-HONOR-LAND-HOLD: the binding land hold on this PR (holds.json · `eln land hold`) — the intake never queues it. */
/** `reviewFail` = REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE C2: the land admission's review FAIL on this head (its why names the open must and
 *  the review that raised it) — the intake never queues it; a new head (or a CROWN/OP waiver) is judged again. */
export type GreenPr = { head: string; state: string; draft: boolean; roundCap: boolean; roundVerdict?: RoundTriage | null; held?: string | null; reviewFail?: string | null; opCoreRefused?: string };
type Skip = 'customer-name' | 'draft' | 'held' | 'landed' | 'stale-head' | 'round-cap' | 'in-queue' | 'repeat-cap' | 'stale-evicted' | 'dropped' | 'review-fail' | 'stale-overwrite' | 'stale-overwrite-unmeasured';
/** `reserved` = an admission whose intent is in the ledger but whose commit is not (yet): its repeat is already counted. */
type History = { departed?: number; departedHead?: string; admitted?: number; repeats?: number; card?: boolean; cardPending?: boolean; cardAttempt?: number;
  reserved?: { receipt: string; head: string; at: number; repeats: number; prior: number };
  /** The head whose round-cap verdict was already prescribed (once per PR@head). */
  prescribedHead?: string };

/** `carried` = the smart-receipt door said this older-head receipt stands for `pr.head` (identity equal) · `evicted` = TRAIN-STALE-PR-EVICT
 *  took this PR@head out of the queue (BRD disposes it) — the same head never re-enters by itself; a new head does. `dropped` =
 *  LAND-REVIEW-FAIL-BLOCKS-AT-MERGE C2: an OP / shepherd took this receipt's head (or the head it carries to) off the lane with a recorded
 *  reason (queue-drop.ts) — a skip for that head only, never final: a new head's receipt is judged on its own. */
export function decideGreenIntake(r: Receipt, pr: GreenPr, line: QueueLine | undefined, times: History, cap: number, carried = false, evicted = false, dropped = false): Skip | 'admit' | undefined {
  if (pr.state === 'MERGED') return 'landed';
  if (pr.state !== 'OPEN') return;
  if (pr.draft) return 'draft';
  // TRAIN-HONOR-LAND-HOLD (12-15 #46083: a reviewer took the held PR off hq-lane and the intake put it back as «p1 green-intake» 2 min
  // later): a held PR is not queued · the receipt stays unseen, so the first sweep after the unhold admits it.
  if (pr.held) return 'held';
  if (evicted) return 'stale-evicted';
  if (dropped) return 'dropped';
  // REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE C2 (12-16 #46741 boarded 01:22:44 with 3 core musts open): an open-must review FAIL on the head
  // is never queued — a skip for that head, read again every sweep (a waiver or a new head's receipt is judged on its own).
  if (pr.reviewFail) return 'review-fail';
  if (r.head !== pr.head && !carried) return 'stale-head';
  if (pr.roundCap) return 'round-cap';
  const previous = line?.note.match(/(?:^|\s)head(?:=|\s+)([a-f0-9]{12,40})\b/i)?.[1]?.slice(0, 12).toLowerCase();
  if (previous === pr.head.slice(0, 12) || previous === r.head.slice(0, 12)) return 'in-queue';
  const blocked = intakeHistoryBlock(r, times, cap);
  if (blocked === 'admitted' || blocked === 'predates-departure') return;
  return blocked ?? 'admit';
}

/**
 * LAND-TRAIN-DIAG-SHARED-JUDGE: the intake's history verdict on one receipt — ONE function the sweep (decideGreenIntake) and the
 * diagnosis doors (`eln land train plan` · `resolve --diagnose`) both call, so a diagnosis never says «car» for a PR the intake
 * refuses (12-17 02:5x: plan showed culprit / repeat-cap PRs #46038 #41893 … as boardable).
 * `admitted` = this receipt already boarded once · `predates-departure` = the head left the train (culprit · park) after this
 * receipt was written — a new pregate GREEN is the way back · `repeat-cap` = the re-admission cap is reached.
 */
export function intakeHistoryBlock(r: { head: string; at: number }, times: History, cap: number): 'admitted' | 'predates-departure' | 'repeat-cap' | undefined {
  if (r.at <= (times.admitted ?? -1)) return 'admitted';
  if (r.head === times.departedHead && r.at <= (times.departed ?? -1)) return 'predates-departure';
  return (times.repeats ?? 0) >= cap ? 'repeat-cap' : undefined;
}

/** The ledger rows the intake replays (substring prefilter before JSON.parse). */
const intakeRow = (line: string) => line.includes('train.green-') || line.includes('train.stale-divert') || line.includes('train.parked')
  || line.includes('train.human') || line.includes('train.round-cap-verdict');

/** One ledger row folded into a PR's intake history (shared by the serve's replay and the diagnosis doors). */
function foldIntakeRow(h: History, row: Record<string, unknown>): void {
  // Two-phase admission: the intent (repeat counted) is appended before the queue rename, the commit after it.
  if (row.event === 'train.green-intake-intent' && typeof row.receiptAt === 'number' && typeof row.repeats === 'number'
    && typeof row.receipt === 'string' && typeof row.head === 'string') {
    h.reserved = { receipt: row.receipt, head: row.head, at: row.receiptAt, repeats: row.repeats,
      prior: typeof row.prior === 'number' ? row.prior : row.repeats };
    h.repeats = Math.max(h.repeats ?? 0, row.repeats);
  }
  if (row.event === 'train.green-intake' && typeof row.receiptAt === 'number') {
    h.admitted = row.receiptAt;
    if (typeof row.repeats === 'number') h.repeats = row.repeats;
    if (h.reserved?.receipt === row.receipt) delete h.reserved;
  }
  const departed = row.event === 'train.green-departure' ? row.departed :
    (row.event === 'train.stale-divert' || row.event === 'train.parked') && typeof row.at === 'string' ? Date.parse(row.at) : undefined;
  if (typeof departed === 'number' && Number.isFinite(departed) && departed >= (h.departed ?? -1)) {
    h.departed = departed;
    if (typeof row.head === 'string') h.departedHead = row.head;
  }
  if (row.event === 'train.human' && row.why === 'repeat-cap') {
    h.card = true;
    h.cardPending = row.cardPending === true;
  }
  if (row.event === 'train.round-cap-verdict' && typeof row.head === 'string') h.prescribedHead = row.head;
  if (row.event === 'train.green-intake-card-failed') h.cardPending = true;
  if (row.event === 'train.green-intake-card-sent') h.cardPending = false;
}

/**
 * LAND-TRAIN-DIAG-SHARED-JUDGE: why the intake would refuse each of these cars — the same replay (foldIntakeRow) and verdict
 * (intakeHistoryBlock) the serve's sweep runs, plus the last `train.culprit` row on the car's head (named first: it is the cause of
 * the departure). `receiptAt` = the car's GREEN receipt mtime · undefined = unreadable (only the culprit / repeat-cap read).
 * Absent from the map = the intake history does not block the car.
 */
export function intakeBlockers(log: string, cap: number, cars: readonly { pr: number; head: string; receiptAt?: number }[]): Map<number, string> {
  const want = new Set(cars.map(c => c.pr));
  const history = new Map<number, History>();
  const culprit = new Map<number, { head: string; at: number; why: string }>();
  for (const line of log.split('\n')) {
    const isCulprit = line.includes('"train.culprit"');
    if (!isCulprit && !intakeRow(line)) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line); } catch { continue; }
    if (typeof row.pr !== 'number' || !want.has(row.pr)) continue;
    if (isCulprit && row.event === 'train.culprit' && typeof row.head === 'string' && typeof row.at === 'string') {
      culprit.set(row.pr, { head: row.head, at: Date.parse(row.at), why: typeof row.why === 'string' ? row.why : 'culprit' });
      continue;
    }
    if (!history.has(row.pr)) history.set(row.pr, {});
    foldIntakeRow(history.get(row.pr)!, row);
  }
  const out = new Map<number, string>();
  const same = (a: string, b: string) => a.slice(0, 12).toLowerCase() === b.slice(0, 12).toLowerCase();
  for (const car of cars) {
    const c = culprit.get(car.pr);
    const h = history.get(car.pr) ?? {};
    if (c && same(c.head, car.head) && (car.receiptAt === undefined || car.receiptAt <= c.at)) {
      out.set(car.pr, `culprit @${car.head.slice(0, 12)}: ${c.why} — a new head or a new pregate GREEN is the way back`);
      continue;
    }
    const verdict = car.receiptAt === undefined
      ? ((h.repeats ?? 0) >= cap ? 'repeat-cap' : undefined)
      : intakeHistoryBlock({ head: h.departedHead && same(h.departedHead, car.head) ? h.departedHead : car.head, at: car.receiptAt }, h, cap);
    if (verdict === 'predates-departure') out.set(car.pr, `receipt predates departure @${car.head.slice(0, 12)} (${new Date(h.departed!).toISOString()}) — run pregate for a new GREEN receipt`);
    else if (verdict === 'repeat-cap') out.set(car.pr, `repeat-cap: ${h.repeats} GREEN re-admissions ≥ cap ${cap}${h.card ? ' (human card sent)' : ''}`);
  }
  return out;
}

type GreenIntakeDeps = Pick<ServeDeps, 'ledger' | 'card' | 'loopOwner'> & {
  hostRetryRoot?: string;
  queue: ReturnType<typeof fileQueueStore>;
  dir: string;
  op?: ReturnType<typeof import('./pregate-waiver.js').opTickets>; // and the desk's own tickets (desk-ticket.ts)
  facts(prs: readonly number[], checkRounds?: boolean): Promise<ReadonlyMap<number, GreenPr>>;
  /** Cheap independently refreshed head and hold evidence; missing means unknown, never unchanged. */
  parkedInputs?(): ReadonlyMap<number, { head: string; hold: string | null }> | null;
  readCurrent(pr: number): Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined | Promise<Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined>;
  /**
   * GREEN-INTAKE-NO-STALE-OVERWRITE: commit time (epoch ms) keyed by full sha for each asked name — a full sha or a
   * 12-char queue token, resolved against the repo's local objects (the PR ref may have moved on). A wired port that
   * throws, or a map that cannot name both heads = unmeasured — the row is kept and the receipt is retried next sweep.
   * No port = recency not asked.
   */
  commitTimes?(shas: readonly string[]): ReadonlyMap<string, number> | Promise<ReadonlyMap<string, number>>;
  carries?: GreenCarries;
  /** TRAIN-STALE-PR-EVICT: the last eviction per PR (train ledger `train.stale-evict`) · absent = none */
  evicted?(): ReadonlyMap<number, { head: string }>;
  /** LAND-REVIEW-FAIL-BLOCKS-AT-MERGE C2: the recorded queue drops (queue-drop.ts · `<queue>.drops.jsonl`) · absent = none */
  dropped?(): ReadonlyMap<number, QueueDrop>;
  /** Re-read review and cap together inside the queue transaction before each admission. */
  reviewNow?(pr: number, head: string, info: GreenPr): Pick<GreenPr, 'reviewFail' | 'roundCap' | 'opCoreRefused'>;
  ledgerFile: string;
  now?: () => number;
};

export function greenReceiptIn(path: string, pr: number): Receipt | null {
  const receipt = basename(path);
  const row = readPregateReceipt(path, { expectedPr: pr });
  if (!row || row.mtimeMs === undefined || !/^[a-f0-9]{40}$/i.test(row.head) || !/^[\w.-]+$/.test(receipt)
    || !receipt.startsWith(`${pr}-${row.head.slice(0, 12)}-`)
    || !['GATES_PASS_REVIEW_REQUIRED', 'LIGHT_PASS_NOT_FULL_GATE'].includes(row.status ?? '')) return null;
  return { pr, host: row.host, head: row.head, receipt, at: row.mtimeMs, ...(row.patchIdVerbatim ? { recorded: { patchId: row.patchIdVerbatim, whitespaceCounts: true } } : {}) };
}

/** The `head=` token on a queue line (12 hex chars the intake writes, or a longer sha an operator wrote). */
export function queueHeadToken(note: string | undefined): string | undefined {
  return note?.match(/(?:^|\s)head(?:=|\s+)([a-f0-9]{12,40})\b/i)?.[1]?.toLowerCase();
}

/** A full sha in `known` that `token` names. A 40-char token is that sha; a 12-char token needs exactly one ref that starts with it. */
function resolveHeadSha(token: string | undefined, known: readonly string[]): string | undefined {
  if (!token) return undefined;
  const low = token.toLowerCase();
  if (/^[a-f0-9]{40}$/.test(low)) return known.includes(low) ? low : undefined;
  const hit = known.filter(sha => sha.startsWith(low));
  return hit.length === 1 ? hit[0] : undefined;
}

/**
 * GREEN-INTAKE-NO-STALE-OVERWRITE: whether writing `incoming` over `line` would board a staler or lower-priority car.
 * `older` = a p0 row would be replaced by a p1 note, or the queued head commit is proven newer than the receipt head — keep, final.
 * `unmeasured` = the heads differ and recency could not be read (git failed · empty map · a token no ref or local object names)
 * — keep the row and retry next sweep (r1 core: a failed read must never overwrite, nor retire a fresh receipt for good).
 * false = no existing row, a row with no head token, the same head, or `times` undefined (no git port wired: recency not asked).
 */
export type StaleOverwrite = false | 'older' | 'unmeasured';
export function staleQueueOverwrite(
  line: QueueLine | undefined,
  incomingHead: string,
  incomingP0: boolean,
  times: ReadonlyMap<string, number> | undefined,
): StaleOverwrite {
  if (!line) return false;
  // A p0 row is never replaced by a p1 note. The sweep passes incomingP0 false only for that downgrade check;
  // a refresh of a p0 row passes true and is decided by head recency below.
  if (isP0Line(line) && !incomingP0) return 'older';
  const token = queueHeadToken(line.note);
  if (!token) return false; // a row with no head token is what intake fills in — not a newer head to protect
  const low = incomingHead.toLowerCase();
  if (low.startsWith(token) || token.startsWith(low)) return false; // the same head
  if (times === undefined) return false;
  const known = [...times.keys()];
  const queued = resolveHeadSha(token, known);
  const incoming = resolveHeadSha(low, known);
  if (queued && incoming && queued === incoming) return false;
  if (!queued || !incoming) return 'unmeasured';
  const queuedAt = times.get(queued);
  const incomingAt = times.get(incoming);
  if (queuedAt === undefined || incomingAt === undefined) return 'unmeasured';
  return queuedAt > incomingAt ? 'older' : false;
}

function carryMemo(carries: GreenCarries | undefined) {
  const memo = new Map<string, IdentityMatch>();
  return (r: Receipt, head: string): IdentityMatch => {
    if (r.head === head) return { same: true, via: 'same-head', patchId: '' };
    if (headTicket(r.receipt)) return { same: false, unmeasured: false, reason: 'A ticket stands for its exact head' };
    const k = `${r.pr}\0${r.head}\0${head}\0${r.recorded?.patchId ?? ''}`;
    if (!memo.has(k)) {
      let match: IdentityMatch;
      try {
        match = carries?.(r.pr, r.head, head, r.recorded)
          ?? { same: false, unmeasured: true, reason: 'Identity gate unavailable' };
      } catch {
        match = { same: false, unmeasured: true, reason: 'Identity gate failed' };
      }
      memo.set(k, match);
    }
    return memo.get(k)!;
  };
}

function receipts(dir: string, seen?: ReadonlyMap<string, number>, since = -Infinity, index = indexPregateReceiptDirs('', 'PREGATE-GREEN', dir)): Receipt[] {
  const out: Receipt[] = [];
  for (const [pr, dirs] of index) {
    for (const path of dirs) {
      let at: number;
      try { at = statSync(join(path, 'receipt.json')).mtimeMs; }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e; }
      const receipt = basename(path);
      if (at < since || seen?.get(receipt) === at) continue;
      const row = greenReceiptIn(path, pr);
      if (row?.at === at) out.push(row);
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

export async function greenOutsideQueue(d: Pick<GreenIntakeDeps, 'facts' | 'dir' | 'queue' | 'carries'>, since: number, lookbackSince = -Infinity): Promise<number> {
  const queued = new Set(parseQueue(d.queue.snapshot()).map(q => q.pr));
  // GREEN-ORPHAN-LOOKBACK r3 (review 4ae4f1d): the status count is a count — every receipt back to the lookback, never cut to the
  // sweep's per-tick budget — and the lookback never reaches inside the receipt window (same clamp as the sweep).
  const outside = receipts(d.dir, undefined, Math.min(lookbackSince, since)).filter(r => !queued.has(r.pr));
  if (!outside.length) return 0;
  const facts = await d.facts([...new Set(outside.map(r => r.pr))], false);
  const carried = carryMemo(d.carries);
  return new Set(outside.filter(r => {
    const pr = facts.get(r.pr);
    return pr?.state === 'OPEN' && !pr.draft && (r.at >= since
      ? pr.head === r.head || carried(r, pr.head)?.same === true
      : pr.head === r.head);
  }).map(r => r.pr)).size;
}

export function createGreenIntake(d: GreenIntakeDeps, policy: { cap: number; windowMs: number; tickMs: number; /** GREEN-ORPHAN-LOOKBACK: oldest receipt an orphan sweep reads · absent = every receipt on disk */ orphanLookbackMs?: number; /** out-of-window receipts read per sweep · absent = all */ orphanPerSweep?: number }) {
  const now = d.now ?? Date.now;
  const history = new Map<number, History>();
  const seen = new Map<string, number>();
  // Keep the parsed receipt so a head probe can rejudge it without rereading its contents.
  const staleSeen = new Map<string, { receipt: Receipt; heads: Set<string> }>();
  const staleLogged = new Map<string, number>();
  // One bound for unrecorded changes (review, draft, etc.); never extended by a cache hit.
  const parkedKeyMs = 60_000;   // not-policy: the same minute the shared open list may be old; after it the facts are read again
  const parkedKeys = new Map<number, { head: string; hold: string | null; receipts: string; until: number }>();
  // Serialize the ledger check and append across processes. A killed holder releases the OS lock.
  const logStale = (r: Receipt, head: string, identity: IdentityMatch, at: number): boolean => {
    const release = tryAdvisoryFileLock(`${d.ledgerFile}.stale-head.lk`);
    if (!release) return false;
    try {
      const key = `${r.pr}:${head}`;
      let text = '';
      try { text = readFileSync(d.ledgerFile, 'utf8'); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      let latest = staleLogged.get(key) ?? -Infinity;
      for (const line of text.split('\n')) {
        if (!line.includes('train.green-intake-skip') || !line.includes('stale-head')) continue;
        const row = JSON.parse(line);
        if (row.pr === r.pr && row.head === head && typeof row.staleAt === 'number') latest = Math.max(latest, row.staleAt);
      }
      if (at - latest < 3600000) return true;
      d.ledger({ event: 'train.green-intake-skip', pr: r.pr, why: 'stale-head', head, receipt: r.receipt, staleAt: at,
        identity: identity.same ? 'same' : identity.unmeasured ? 'unmeasured' : 'changed',
        identityReason: identity.same ? identity.via : identity.reason });
      staleLogged.set(key, at);
      return true;
    } finally { release(); }
  };
  // Full shas a short queue `head=` resolved to. A later sweep still names that commit after the PR ref moves.
  const resolvedHeads = new Map<string, string>();
  const departureActions = new Set<string>();
  /** TRAIN-HONOR-LAND-HOLD: pr → PR head (12) whose «held» skip is already in the ledger — one row per PR@head (not per sweep · not per
   *  receipt · not again after a restart: replayed from the ledger below) */
  const heldLogged = new Map<number, string>();
  /** LAND-TRAIN-DRAFT-NO-SPIN: pr → PR head (12) whose «draft» skip is already in the ledger — one row per PR@head, replayed from the
   *  ledger after a restart (12-17 02:5x: 117 «draft» rows / 8 PRs in 1 h, the same drafts re-read and re-logged every sweep). */
  const draftLogged = new Map<number, string>();
  /** LAND-REVIEW-FAIL-BLOCKS-AT-MERGE C2: pr → receipt head (12) whose «dropped» skip is already in the ledger this process. */
  const droppedLogged = new Map<number, string>();
  // The witness belongs to the failure, independent of which GREEN is up for admission.
  const conflictWitness = new Map<string, string>();
  const conflictKey = (red: { head: string; dir: string; mtimeMs?: number }) =>
    JSON.stringify([red.head, red.dir, red.mtimeMs]);
  const reviewFailLogged = new Map<number, string>();
  const state = (pr: number) => {
    if (!history.has(pr)) history.set(pr, {});
    return history.get(pr)!;
  };
  let log = '';
  try { log = readFileSync(d.ledgerFile, 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  for (const line of log.split('\n')) {
    if (!intakeRow(line)) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line); } catch { continue; }
    if (typeof row.pr !== 'number') continue;
    if (row.event === 'train.green-intake-skip' && row.why === 'held' && typeof row.head === 'string') heldLogged.set(row.pr, row.head);
    if (row.event === 'train.green-intake-skip' && row.why === 'draft' && typeof row.head === 'string') draftLogged.set(row.pr, row.head);
    if (row.event === 'train.green-intake') heldLogged.delete(row.pr);
    if (row.event === 'train.green-departure-action' && typeof row.departed === 'number') departureActions.add(`${row.pr}:${row.departed}`);
    foldIntakeRow(state(row.pr), row);
  }
  // Recovery: an intent whose queue rename landed (the line carries its receipt) is committed now. One whose rename did
  // not land stays reserved — its repeat stays counted and the next sweep re-drives that receipt without counting it again.
  const recovered = new Map(parseQueue(d.queue.snapshot()).map(q => [q.pr, q.note]));
  for (const [pr, h] of history) {
    const r = h.reserved;
    if (!r || !(recovered.get(pr) ?? '').split(/\s+/).includes(`receipt=${r.receipt}`)) continue;
    h.admitted = r.at;
    h.repeats = r.repeats;
    delete h.reserved;
    d.ledger({ event: 'train.green-intake', pr, head: r.head, receipt: r.receipt, receiptAt: r.at, repeats: r.repeats, recovered: true });
  }
  /** The repeat count the cap sees for this receipt (a reserved receipt's own repeat is not counted twice). */
  const counted = (h: History, r: Receipt): History => h.reserved?.receipt === r.receipt ? { ...h, repeats: h.reserved.prior } : h;
  const departure = (pr: number, head: string, departed: number, leverage?: import('./plan.js').Car['leverage']) => {
    const h = state(pr);
    h.departed = departed;
    h.departedHead = head;
    for (const receipt of seen.keys()) if (receipt.startsWith(`${pr}-`)) seen.delete(receipt);
    d.ledger({ event: 'train.green-departure', pr, head, departed, ...leverage });
  };
  /** REVIEW-INTER-ROUND-TRIAGE: the cap executes the round's verdict — one prescription row (actor · door · due · verify) and one
   *  card to the actor per PR@head, instead of a silent skip on every sweep. AUTHOR = the PR's owner → the loop owner's inbox. */
  const prescribe = (r: Receipt, h: History, t: RoundTriage | null | undefined) => {
    const head = r.head.slice(0, 12);
    if (!t || h.prescribedHead === head) return;
    h.prescribedHead = head;
    const { actor, door, due, verify } = t.prescription;
    d.ledger({ event: 'train.round-cap-verdict', pr: r.pr, head, verdict: t.verdict, why: t.why, actor, door, due, verify, facts: t.facts });
    if (!d.card) return;
    const to = actor === 'AUTHOR' ? d.loopOwner?.() ?? 'TRAIN-MANAGER' : actor;
    try { d.card(to, `PR #${r.pr} @${head} reached the review round cap — verdict ${t.verdict} (${t.why}). Door: ${door}. Due ${due}. Verify: ${verify}.`, `round-cap:${r.pr}:${head}`); }
    catch (error) { d.ledger({ event: 'train.round-cap-verdict-card-failed', pr: r.pr, head, to, error: String(error) }); }
  };
  const sweep = async (busy: ReadonlySet<number> = new Set(), parked: ReadonlyMap<number, string> = new Map()) => {
    const at = now();
    const since = at - policy.windowMs;
    // GREEN-ORPHAN-LOOKBACK (12-10 20:18–20:5x KST: after #45089 the serve's first sweep read all 9,372 GREEN receipts of 5,682 PRs on
    // disk ⊕ a facts read for each — the upgraded worker spun 35+ min at 50 % CPU, 0 train rows, 0 landings): the orphan sweep reads
    // receipts back to the policy lookback only, and an out-of-window receipt that did not board is seen once (a departure clears it).
    const lookback = policy.orphanLookbackMs === undefined ? -Infinity : at - Math.max(policy.orphanLookbackMs, policy.windowMs);
    for (const [receipt, time] of seen) if (time < lookback) seen.delete(receipt);
    const greenIndex = indexPregateReceiptDirs('', 'PREGATE-GREEN', d.dir);
    // A removed or rewritten receipt is no longer the one we judged. Never hide its replacement.
    for (const [name, cached] of staleSeen) {
      const path = (greenIndex.get(cached.receipt.pr) ?? []).find(p => basename(p) === name);
      let at: number | undefined;
      if (path) {
        try { at = statSync(join(path, 'receipt.json')).mtimeMs; }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      }
      if (at !== cached.receipt.at || cached.receipt.at < lookback || seen.get(name) !== cached.receipt.at) {
        staleSeen.delete(name);
        if (seen.get(name) === cached.receipt.at) seen.delete(name);
      }
    }
    // A recorded first drop makes the previously admitted GREEN relevant again.
    if (d.dropped) {
      try {
        const drops = d.dropped();
        for (const [pr, drop] of drops) if (drop.retryEligible) for (const path of greenIndex.get(pr) ?? []) seen.delete(basename(path));
      } catch { /* the locked read below fails closed */ }
    }
    const read = [...(d.op?.scan(lookback) ?? []).filter(r => seen.get(r.receipt) !== r.at),
      ...receipts(d.dir, seen, lookback, greenIndex)].filter(r => !busy.has(r.pr) && parked.get(r.pr) !== r.head)
      .sort((a, b) => b.at - a.at); // tickets and GREEN receipts share the same newest-first ordering
    const probes = [...staleSeen.values()].filter(({ receipt: r }) => r.at >= since && !busy.has(r.pr) && parked.get(r.pr) !== r.head);
    const handled = new Set<number>();
    if (!read.length && !probes.length) return handled;
    let inputs: ReturnType<NonNullable<GreenIntakeDeps['parkedInputs']>> = null;
    try { inputs = d.parkedInputs?.() ?? null; } catch { /* unknown inputs require a fresh answer */ }
    const available = [...read, ...probes.map(p => p.receipt)];
    const receiptsByPr = new Map<number, string>();
    const grouped = new Map<number, [string, string, number][]>();
    for (const r of available) grouped.set(r.pr, [...grouped.get(r.pr) ?? [], [r.receipt, r.head, r.at]]);
    for (const [pr, rs] of grouped) receiptsByPr.set(pr, JSON.stringify(rs.sort((a, b) => a[0].localeCompare(b[0]))));
    for (const pr of parkedKeys.keys()) if (!grouped.has(pr)) parkedKeys.delete(pr);
    const skipped = new Set<number>();
    for (const [pr, receiptKey] of receiptsByPr) {
      const key = parkedKeys.get(pr), input = inputs?.get(pr);
      if (key && input && at < key.until && key.head === input.head && key.hold === input.hold && key.receipts === receiptKey) skipped.add(pr);
      else parkedKeys.delete(pr);
    }
    // Cached orphans do not consume the budget for receipts that need a facts read.
    const orphans = read.filter(r => r.at < since && !skipped.has(r.pr)).slice(0, policy.orphanPerSweep ?? Infinity);
    const candidates = [...read.filter(r => r.at >= since && !skipped.has(r.pr)), ...orphans];
    const all = [...candidates, ...probes.map(p => p.receipt).filter(r => !skipped.has(r.pr))];
    const numbers = [...new Set(all.map(r => r.pr))].filter(pr => !skipped.has(pr));
    if (d.parkedInputs) d.ledger({ event: 'train.green-intake-facts', asked: numbers, skipped: [...skipped] });
    if (!numbers.length) return handled;
    // Clear before the await: a failed call or missing entry can never leave a reusable key.
    for (const pr of numbers) parkedKeys.delete(pr);
    const facts = await d.facts(numbers);
    for (const pr of numbers) {
      const fact = facts.get(pr), input = inputs?.get(pr);
      if (!fact || !input || fact.head !== input.head || (fact.held ?? null) !== input.hold) continue;
      const reason = fact.held ? 'held' : fact.reviewFail && !/unread|unknown|unavailable/i.test(fact.reviewFail) ? 'review-fail' : fact.draft ? 'draft' : fact.roundCap ? 'round-cap' : undefined;
      if (reason) parkedKeys.set(pr, { head: input.head, hold: input.hold, receipts: receiptsByPr.get(pr)!, until: at + parkedKeyMs });
    }
    for (const { receipt: r, heads } of probes) {
      const pr = facts.get(r.pr);
      // Missing facts are unknown, not a head change. Retry the probe on the next sweep.
      if (!pr || heads.has(pr.head)) continue;
      if (seen.get(r.receipt) === r.at) seen.delete(r.receipt);
      candidates.push(r);
    }
    // LAND-TRAIN-DRAFT-NO-SPIN: a draft is not a candidate — left out here, before any identity · commit-time · queue-lock work, with
    // one skip row per PR@head. Its receipt stays unseen, so the first sweep after «ready» (draft → false in the facts) judges it.
    const pending = candidates.filter(r => {
      const pr = facts.get(r.pr);
      if (pr?.state === 'OPEN' && pr.draft) {
        const prHead = pr.head.slice(0, 12);
        if (r.at >= since && draftLogged.get(r.pr) !== prHead) {
          draftLogged.set(r.pr, prHead);
          d.ledger({ event: 'train.green-intake-skip', pr: r.pr, why: 'draft', head: prHead, receipt: r.receipt });
        }
        return false;
      }
      if (pr?.state === 'OPEN') draftLogged.delete(r.pr);
      return r.at >= since || (pr?.state === 'OPEN' && pr.head === r.head);
    });
    const eligible = new Set(pending.map(r => r.receipt));
    const judged = new Set<string>();
    /** TRAIN-HONOR-LAND-HOLD (#46526 r1): a receipt skipped as «held» is never marked seen — an out-of-window one too — so the first
     *  sweep after the unhold reads it again */
    const heldReceipts = new Set<string>();
    const lateReviews = new Map<number, Pick<GreenPr, 'reviewFail' | 'opCoreRefused'>>();
    try {
    const carry = carryMemo(d.carries);

    let evictedBook: ReadonlyMap<number, { head: string }> = new Map();
    try { evictedBook = d.evicted?.() ?? new Map(); } catch (e) { d.ledger({ event: 'train.green-intake-evicted-unreadable', error: String(e).slice(0, 200) }); }
    const evictedFor = (pr: number, cur: GreenPr) => evictedHeadOf(evictedBook, pr, cur.head);
    // LAND-REVIEW-FAIL-BLOCKS-AT-MERGE C2: read before the snapshot pass and again inside the queue lock (a drop is written under it).
    // An unreadable drop file admits nothing this sweep (fail closed · the receipts stay unjudged and are read again next sweep).
    let droppedBook: ReadonlyMap<number, QueueDrop> = new Map();
    let dropsUnreadable = false;
    const readDrops = (): void => {
      try { droppedBook = d.dropped?.() ?? new Map(); dropsUnreadable = false; } catch (e) {
        dropsUnreadable = true;
        d.ledger({ event: 'train.green-intake-drops-unreadable', error: String(e).slice(0, 200) });
      }
    };
    readDrops();
    // the receipt's own head was dropped · or it carries (same PR-own diff) to a current head that was dropped
    const droppedFor = (r: Receipt, cur: GreenPr, carried: boolean) =>
      droppedHeadOf(droppedBook, r.pr, r.head) || (carried && droppedHeadOf(droppedBook, r.pr, cur.head));
    const gate = (why: ReturnType<typeof decideGreenIntake>) => (why === 'admit' && dropsUnreadable ? undefined : why);
    // The current-PR recheck (a GitHub read) runs before the queue lock, only for receipts the snapshot would admit.
    const snapshotQueue = new Map(parseQueue(d.queue.snapshot()).map(q => [q.pr, q]));
    const current = new Map<number, Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined>();
    for (const r of pending) {
      const pr = facts.get(r.pr);
      if (!pr || current.has(r.pr) || seen.get(r.receipt) === r.at) continue;
      const carried = carry(r, pr.head).same;
      if (gate(decideGreenIntake(r, pr, snapshotQueue.get(r.pr), counted(state(r.pr), r), policy.cap, carried, evictedFor(r.pr, pr), droppedFor(r, pr, carried))) === 'admit') {
        current.set(r.pr, await d.readCurrent(r.pr));
      }
    }
    // GREEN-INTAKE-NO-STALE-OVERWRITE: commit times of the receipt head and the queued head, before the queue lock.
    // A 12-char queue token is resolved by the port against the local objects; the full sha is cached for later sweeps.
    const timeShas = [...new Set(pending.flatMap(r => {
      const queued = queueHeadToken(snapshotQueue.get(r.pr)?.note);
      return [r.head.toLowerCase(), facts.get(r.pr)?.head.toLowerCase(), queued].filter((s): s is string => !!s && /^[a-f0-9]{12,40}$/.test(s));
    }))];
    // undefined = no port (recency not asked) · a wired port that throws leaves an empty map = unmeasured (the row is kept, retried).
    let headTimes: Map<string, number> | undefined = d.commitTimes ? new Map() : undefined;
    const asked = [...new Set([...timeShas, ...resolvedHeads.values()])];
    if (asked.length && d.commitTimes) {
      try {
        const read = await d.commitTimes(asked);
        headTimes = new Map([...read.entries()].map(([sha, at]) => [sha.toLowerCase(), at]));
        for (const token of timeShas) {
          if (token.length !== 12) continue;
          const hit = [...headTimes.keys()].filter(sha => sha.startsWith(token));
          if (hit.length === 1) resolvedHeads.set(token, hit[0]!);
        }
      } catch (e) { d.ledger({ event: 'train.green-intake-head-time-unreadable', error: String(e).slice(0, 200) }); }
    }
    // Precompute both snapshot and live comparisons before acquiring the queue lock (the gate can read git).
    const identities = new Map(pending.flatMap(r => {
      const pr = facts.get(r.pr);
      if (!pr) return [];
      const live = current.get(r.pr);
      return [[r.receipt, { snapshot: carry(r, pr.head), live: live && carry(r, live.head) }] as const];
    }));
    // Admission limits do not expire conflict witnesses. Resolve older identities outside the lock,
    // only for pending PRs with RED evidence. A newly appearing RED lane waits one sweep.
    const redDir = join(dirname(d.dir), 'PREGATE-RED');
    const redBefore = indexPregateReceiptDirs('', 'PREGATE-RED', redDir);
    const evidence = new Map<number, Receipt[]>();
    for (const { pr } of pending) {
      const target = facts.get(pr);
      if (!target || evidence.has(pr) || !redBefore.get(pr)?.some(path => basename(path).startsWith(`${pr}-${target.head.slice(0, 12)}-`))) continue;
      evidence.set(pr, (greenIndex.get(pr) ?? []).flatMap(path => {
        const peer = greenReceiptIn(path, pr);
        return peer && carry(peer, target.head).same ? [peer] : [];
      }));
    }
    const decisions: { r: Receipt; h: History; why: ReturnType<typeof decideGreenIntake> | 'stale-overwrite' | 'stale-overwrite-unmeasured'; identity: IdentityMatch; repeats?: number; final: boolean }[] = [];
    const retries = new Map<number, import('../land-graph.js').Receipt>();
    const droppedRetries = new Map<number, QueueDrop>();
    if (!d.queue.transact(before => {
      readDrops();
      const queue = new Map(parseQueue(before).map(q => [q.pr, q]));
      let redIndex: Map<number, string[]> | undefined;
      const changes = new Map<number, string>();
      for (const r of pending) {
        if (seen.get(r.receipt) === r.at || busy.has(r.pr)) continue; // aboard since this reading began
        const pr = facts.get(r.pr);
        if (!pr) continue;
        const h = state(r.pr);
        const line = queue.get(r.pr);
        const measured = identities.get(r.receipt)!;
        let identity = measured.snapshot;
        let why = gate(decideGreenIntake(r, pr, line, counted(h, r), policy.cap, identity.same, evictedFor(r.pr, pr), droppedFor(r, pr, identity.same)));
        const drop = droppedBook.get(r.pr);
        // Only a known same-head green, on an open non-draft PR, requests the drop's one independent check.
        if (why === 'dropped' && drop?.retryEligible && drop.host && pr.state === 'OPEN' && !pr.draft && !pr.held &&
            !pr.reviewFail && !pr.roundCap && r.head === pr.head && droppedHeadOf(droppedBook, r.pr, pr.head)) {
          droppedRetries.set(r.pr, drop); heldReceipts.add(r.receipt);
        }
        // held · review-fail: the receipt stays unseen — the first sweep after the unhold / the FAIL is lifted (waiver) admits it.
        if (why === 'held' || why === 'review-fail') heldReceipts.add(r.receipt);
        // A measured mismatch can be retired. A failed identity read or a live recheck race must be retried.
        // A stale-head read while the facts still name a dropped head is not final: the PR is moving off it (the new head's receipt
        // can land before the facts do) — the next sweep judges it on the updated facts.
        const final = (why === 'stale-head' && !identity.same && (!identity.unmeasured || !d.carries) && !droppedHeadOf(droppedBook, r.pr, pr.head)) || why === 'stale-evicted';
        if (why === 'admit') {
          if (!current.has(r.pr)) continue; // the queue changed since the snapshot — the next sweep rechecks it
          const live = current.get(r.pr);
          if (live?.head !== pr.head || live.state !== pr.state || live.draft !== pr.draft) {
            why = 'stale-head';
            identity = measured.live ?? { same: false, unmeasured: true, reason: 'Current PR unavailable' };
          }
        }
        // A title refusal retires the scanned GREEN. Record it before conflict checks can defer a missing peer.
        if (why === 'admit' && customerNameRefusal(redDir, r.pr, pr.head)) {
          why = 'customer-name';
          heldReceipts.add(r.receipt);
        }
        // A conflicting GREEN must neither spend a repeat nor trigger the repeat-cap card.
        // Check under the lock: another host may have published during readCurrent.
        if (why === 'admit' || why === 'repeat-cap') {
          redIndex ??= indexPregateReceiptDirs('', 'PREGATE-RED', redDir);
          const reds = readPregateRedReceipts(redIndex.get(r.pr) ?? [], pr.head, r.pr);
          if (reds.length) {
            const peers = evidence.get(r.pr);
            if (!peers) { heldReceipts.add(r.receipt); continue; }
            const greens = peers.flatMap(peer => {
              const g = readPregateReceipt(join(d.dir, peer.receipt), { expectedPr: r.pr });
              return g && g.head === peer.head && g.mtimeMs === peer.at ? [g] : [];
            });
            if (greens.length !== peers.length || !greens.some(g => g.dir === join(d.dir, r.receipt) && g.mtimeMs === r.at)) continue;
            const { conflict: red } = focusedDisagreement(greens, reds, failure =>
              otherHeadWitness(greens, failure, pr.head, conflictWitness.get(conflictKey(failure))));
            if (red) {
              if (red.hostDisagreement) retries.set(r.pr, red);
              const key = conflictKey(red);
              if (!conflictWitness.has(key)) {
                conflictWitness.set(key, red.disagreeingGreenHost);
                d.ledger({ event: 'train.green-intake-skip', why: 'focused-disagreement', pr: r.pr, head: pr.head,
                  greenHost: red.disagreeingGreenHost, redHost: red.host, next: 'Re-run pregate covering the failed focused scope' });
              }
              heldReceipts.add(r.receipt);
              continue;
            }
          }
        }
        if (why === 'admit' && headTicket(r.receipt) && !d.op?.ticket(r.pr, pr.head)) continue;
        if (why === 'admit' && d.reviewNow) {
          let late;
          try { late = d.reviewNow(r.pr, pr.head, pr); }
          catch (e) { late = { reviewFail: `review gate unreadable (${String(e).slice(0, 100)}) — fail closed` }; }
          if (late.reviewFail) {
            why = 'review-fail';
            lateReviews.set(r.pr, late);
            heldReceipts.add(r.receipt);
          } else if (late.roundCap) {
            why = 'round-cap';
            lateReviews.set(r.pr, late);
            heldReceipts.add(r.receipt);
          }
        }
        let repeats: number | undefined;
        // GREEN-INTAKE-NO-STALE-OVERWRITE: a receipt must not replace a newer head or a higher priority, whether or not
        // decideGreenIntake would have admitted it (a stale-head receipt used to fall through only when facts lagged;
        // the compare is the row write itself, against the PR's git refs).
        const keepP0 = isP0Line(line ?? { pr: r.pr, note: '' });
        const overwrite = line ? staleQueueOverwrite(line, r.head, true, headTimes) : false;
        if (overwrite === 'older') {
          if (why === 'admit' || why === 'stale-head' || why === undefined) why = 'stale-overwrite';
        } else if (overwrite === 'unmeasured' && why === 'admit') {
          why = 'stale-overwrite-unmeasured'; // keep the row · not judged, so the next sweep measures again
        } else if (why === 'admit') {
          const note = `${keepP0 ? 'p0' : 'p1'} green-intake head=${r.head.slice(0, 12)} receipt=${r.receipt}${greenMark(r.at)}`;
          changes.set(r.pr, `${r.pr}|${note}`);
          queue.set(r.pr, { pr: r.pr, note });
          repeats = h.reserved?.receipt === r.receipt ? h.reserved.repeats : (h.repeats ?? 0) + (h.departed === undefined ? 0 : 1);
        }
        decisions.push({ r, h, why, identity, repeats, final });
        if (why !== undefined && why !== 'stale-overwrite-unmeasured' && (identity.same || !identity.unmeasured || (final && why === 'stale-head'))) judged.add(r.receipt);
      }
      if (!changes.size) return;
      // Phase 1 (before the rename): the intent counts the repeat, so a death after the rename cannot lose it.
      for (const { r, h, why, repeats } of decisions) {
        if (why !== 'admit' || repeats === undefined) continue;
        if (h.reserved?.receipt === r.receipt) continue; // re-driving a recovered intent: its repeat is already counted
        const prior = h.repeats ?? 0;
        d.ledger({ event: 'train.green-intake-intent', pr: r.pr, head: r.head.slice(0, 12), receipt: r.receipt, receiptAt: r.at, repeats, prior });
        h.reserved = { receipt: r.receipt, head: r.head.slice(0, 12), at: r.at, repeats, prior };
        h.repeats = Math.max(prior, repeats);
      }
      const next = before.trimEnd().split('\n').filter(Boolean).flatMap(line => {
        const pr = Number(line.trim().split('|')[0]);
        if (!changes.has(pr)) return [line];
        const replacement = changes.get(pr)!;
        changes.set(pr, '');
        return replacement ? [replacement] : [];
      });
      for (const line of changes.values()) if (line) next.push(line);
      return next.join('\n') + '\n';
    })) return handled;
    if (d.hostRetryRoot) {
      for (const [pr, red] of retries) retryHost(d.hostRetryRoot, pr, red, now(), d.ledger);
      for (const drop of droppedRetries.values()) retryDroppedGreen(d.hostRetryRoot, drop, now(), d.ledger);
    }
    for (const { r, h, why, identity, repeats, final } of decisions) {
      if (why === 'stale-head' && !logStale(r, facts.get(r.pr)!.head, identity, at)) continue;
      // GREEN-INTAKE-STALE-SEEN (12-10 18:2x KST: 66 «stale-head» skips in 1 h = 2 PRs × 33 sweeps, each sweep a GitHub facts read for
      // a receipt that cannot board this head): a final stale-head is seen once per receipt@head; head probes rejudge changes.
      if (judged.has(r.receipt) && (why === 'admit' || why === 'landed' || why === 'stale-overwrite' || final)) {
        seen.set(r.receipt, r.at);
        if (why === 'stale-head' && final) {
          const cached = staleSeen.get(r.receipt) ?? { receipt: r, heads: new Set<string>() };
          cached.heads.add(facts.get(r.pr)!.head);
          staleSeen.set(r.receipt, cached);
        } else staleSeen.delete(r.receipt);
      }
      if (why === 'admit' || why === 'repeat-cap') handled.add(r.pr);
      if (why === 'admit') {
        heldLogged.delete(r.pr);
        reviewFailLogged.delete(r.pr);
        // Phase 2 (after the rename): commit.
        h.admitted = r.at;
        h.repeats = repeats;
        delete h.reserved;
        // 관측: a carried admission names the head it stands for and how (the train's verifyReceipt carries it the same way).
        const m = identity;
        d.ledger({ event: 'train.green-intake', ...(r.receipt.startsWith('opwaiver-') ? { pregate: 'post-land' } : {}), pr: r.pr, head: r.head.slice(0, 12), receipt: r.receipt, receiptAt: r.at, repeats: h.repeats,
          ...(m.same && m.via !== 'same-head' ? { carriedTo: facts.get(r.pr)!.head.slice(0, 12), via: m.via } : {}) });
      } else if (!why && h.departed !== undefined && r.head === h.departedHead && r.at <= h.departed) {
        const key = `${r.pr}:${h.departed}`;
        if (!departureActions.has(key)) {
          d.ledger({ event: 'train.green-departure-action', pr: r.pr, head: r.head, departed: h.departed,
            why: 'receipt predates departure', next: 'run pregate for this PR and publish a new GREEN receipt' });
          departureActions.add(key);
        }
      } else if (why === 'held') {
        const prHead = (facts.get(r.pr)?.head ?? r.head).slice(0, 12);
        if (heldLogged.get(r.pr) === prHead) continue;
        heldLogged.set(r.pr, prHead);
        d.ledger({ event: 'train.green-intake-skip', pr: r.pr, why, head: prHead, receipt: r.receipt, hold: facts.get(r.pr)?.held ?? null });
      } else if (why === 'review-fail') {
        // Repeated sweeps stay quiet until the head or waiver diagnosis changes.
        const prHead = (facts.get(r.pr)?.head ?? r.head).slice(0, 12);
        const decision = lateReviews.get(r.pr) ?? facts.get(r.pr);
        const opCoreRefused = decision?.opCoreRefused;
        const key = `${prHead}:${opCoreRefused ?? ''}`;
        if (reviewFailLogged.get(r.pr) === key) continue;
        reviewFailLogged.set(r.pr, key);
        const review = decision?.reviewFail ?? '';
        const refusal = review.indexOf('op core waiver refused:');
        d.ledger({ event: 'train.green-intake-skip', pr: r.pr, why, head: prHead, receipt: r.receipt,
          ...(opCoreRefused ? { opCoreRefused } : {}),
          review: refusal < 0 ? review.slice(0, 300) : review.slice(0, refusal + 300) });
      } else if (why && why !== 'stale-head') {
        const refused = why === 'round-cap' && (lateReviews.get(r.pr) ?? facts.get(r.pr))?.opCoreRefused;
        const drop = why === 'dropped' ? droppedBook.get(r.pr) : undefined;
        // one «dropped» row per PR@receipt head (the receipt is read again every sweep: a skip, not a verdict)
        if (drop) { if (droppedLogged.get(r.pr) === r.head.slice(0, 12)) continue; droppedLogged.set(r.pr, r.head.slice(0, 12)); }
        d.ledger({ event: 'train.green-intake-skip', pr: r.pr, why,
          ...(refused ? { head: (facts.get(r.pr)?.head ?? r.head).slice(0, 12), opCoreRefused: refused, review: `op core waiver refused: ${refused}`.slice(0, 300) } : {}),
          identity: identity.same ? 'same' : identity.unmeasured ? 'unmeasured' : 'changed',
          identityReason: identity.same ? identity.via : identity.reason,
          ...(drop ? { head: drop.head.slice(0, 12), drop: { by: drop.by, why: drop.why.slice(0, 160), at: drop.at } } : {}) });
        if (why === 'round-cap') prescribe(r, h, facts.get(r.pr)?.roundVerdict);
        if (why !== 'repeat-cap' || !d.card || (h.card && !h.cardPending)
          || at - (h.cardAttempt ?? -Infinity) < policy.tickMs) continue;
        const owner = d.loopOwner?.() ?? 'TRAIN-MANAGER';
        if (!h.card) {
          d.ledger({ event: 'train.human', pr: r.pr, why, to: owner, cardPending: true });
          h.card = true;
          h.cardPending = true;
        }
        h.cardAttempt = at;
        try {
          d.card(owner, `PR #${r.pr} reached the GREEN re-admission cap after ${h.repeats} re-admissions. Inspect the recurring train departure.`, `green-intake:${r.pr}`);
        } catch (error) {
          d.ledger({ event: 'train.green-intake-card-failed', pr: r.pr, to: owner, error: String(error) });
          continue;
        }
        h.cardPending = false;
        d.ledger({ event: 'train.green-intake-card-sent', pr: r.pr, to: owner });
      }
    }
    return handled;
    } finally {
      // GREEN-ORPHAN-LOOKBACK: an out-of-window receipt is judged once per sweep budget — boarded or not, the next sweep reads the next ones
      // (an eligible orphan the queue lock never judged stays unseen and is read again next sweep)
      for (const r of orphans) if (facts.has(r.pr) && !skipped.has(r.pr) && !seen.has(r.receipt) && !heldReceipts.has(r.receipt) && (!eligible.has(r.receipt) || judged.has(r.receipt))) seen.set(r.receipt, r.at);
    }
  };
  return { sweep, departure };
}

/** The pregate writer creates the receipt directory. The tick covers a partial publish or a dropped event. */
export function watchGreenReceipts(dir: string, onReceipt: () => void, onError?: (error: Error) => void) {
  // Bun's Darwin directory watcher can miss mkdir. Subscribe to directory metadata there.
  if (process.platform === 'darwin') {
    watchFile(dir, { persistent: false }, onReceipt);
    return { close: () => unwatchFile(dir, onReceipt) };
  }
  const watcher = watch(dir, { persistent: false }, onReceipt);
  if (onError) watcher.on('error', onError);
  return watcher;
}
