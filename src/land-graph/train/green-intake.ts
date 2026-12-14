import { basename, join } from 'node:path';
import { readFileSync, statSync, watch, watchFile, unwatchFile } from 'node:fs';
import { indexPregateReceiptDirs, readPregateReceipt } from '../../kit/receipt/index.js';
import { fileQueueStore, parseQueue, type QueueLine, type ServeDeps } from './queue.js';
import type { RoundTriage } from '../../kit/review-loop/inter-round.js';
import type { IdentityMatch, RecordedPatchId } from '../../kit/receipt-identity/index.js';
import { evictedHeadOf } from './stale-evict.js';

/** `recorded` = the PR-own patch-id the pregate wrote into the receipt (`patchIdVerbatim`) — decides a carry when the old head is gone. */
type Receipt = { pr: number; head: string; receipt: string; at: number; recorded?: RecordedPatchId };
/**
 * SMART-RECEIPT-ONE slice 1: «does a GREEN of `receiptHead` stand for the PR's `head` now?» is asked of the ONE validity door
 * (kit/receipt-identity `carries('pregate-green', …)` · policy land-review-hold.yaml `identity.carry.pregate_green`) — the same door
 * the train's verifyReceipt already uses for the car it boards. Before: the intake alone keyed on the head sha, so a main-merge head
 * with an unchanged own diff read «stale-head» at the door while the train would have carried it. Absent port = same-head only.
 */
export type GreenCarries = (pr: number, receiptHead: string, head: string, recorded?: RecordedPatchId) => IdentityMatch;
/** `roundVerdict` = REVIEW-INTER-ROUND-TRIAGE: what the capped PR's last round decided — the intake executes it instead of only skipping. */
export type GreenPr = { head: string; state: string; draft: boolean; roundCap: boolean; roundVerdict?: RoundTriage | null };
type Skip = 'draft' | 'landed' | 'stale-head' | 'round-cap' | 'in-queue' | 'repeat-cap' | 'stale-evicted';
/** `reserved` = an admission whose intent is in the ledger but whose commit is not (yet): its repeat is already counted. */
type History = { departed?: number; departedHead?: string; admitted?: number; repeats?: number; card?: boolean; cardPending?: boolean; cardAttempt?: number;
  reserved?: { receipt: string; head: string; at: number; repeats: number; prior: number };
  /** The head whose round-cap verdict was already prescribed (once per PR@head). */
  prescribedHead?: string };

/** `carried` = the smart-receipt door said this older-head receipt stands for `pr.head` (identity equal) · `evicted` = TRAIN-STALE-PR-EVICT
 *  took this PR@head out of the queue (BRD disposes it) — the same head never re-enters by itself; a new head does. */
export function decideGreenIntake(r: Receipt, pr: GreenPr, line: QueueLine | undefined, times: History, cap: number, carried = false, evicted = false): Skip | 'admit' | undefined {
  if (pr.state === 'MERGED') return 'landed';
  if (pr.state !== 'OPEN') return;
  if (pr.draft) return 'draft';
  if (evicted) return 'stale-evicted';
  if (r.head !== pr.head && !carried) return 'stale-head';
  if (pr.roundCap) return 'round-cap';
  const previous = line?.note.match(/(?:^|\s)head(?:=|\s+)([a-f0-9]{12,40})\b/i)?.[1]?.slice(0, 12).toLowerCase();
  if (previous === pr.head.slice(0, 12) || previous === r.head.slice(0, 12)) return 'in-queue';
  if (r.at <= (times.admitted ?? -1) || (r.head === times.departedHead && r.at <= (times.departed ?? -1))) return;
  return (times.repeats ?? 0) >= cap ? 'repeat-cap' : 'admit';
}

type GreenIntakeDeps = Pick<ServeDeps, 'ledger' | 'card' | 'loopOwner'> & {
  queue: ReturnType<typeof fileQueueStore>;
  dir: string;
  facts(prs: readonly number[], checkRounds?: boolean): Promise<ReadonlyMap<number, GreenPr>>;
  readCurrent(pr: number): Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined | Promise<Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined>;
  carries?: GreenCarries;
  /** TRAIN-STALE-PR-EVICT: the last eviction per PR (train ledger `train.stale-evict`) · absent = none */
  evicted?(): ReadonlyMap<number, { head: string }>;
  ledgerFile: string;
  now?: () => number;
};

export function greenReceiptIn(path: string, pr: number): Receipt | null {
  const receipt = basename(path);
  const row = readPregateReceipt(path, { expectedPr: pr });
  if (!row || row.mtimeMs === undefined || !/^[a-f0-9]{40}$/i.test(row.head) || !/^[\w.-]+$/.test(receipt)
    || !receipt.startsWith(`${pr}-${row.head.slice(0, 12)}-`)
    || !['GATES_PASS_REVIEW_REQUIRED', 'LIGHT_PASS_NOT_FULL_GATE'].includes(row.status ?? '')) return null;
  return { pr, head: row.head, receipt, at: row.mtimeMs, ...(row.patchIdVerbatim ? { recorded: { patchId: row.patchIdVerbatim, whitespaceCounts: true } } : {}) };
}

/** One door call per (receipt head → PR head) in a sweep. Unmeasured results are provisional. */
function carryMemo(carries: GreenCarries | undefined) {
  const memo = new Map<string, IdentityMatch>();
  return (r: Receipt, head: string): IdentityMatch => {
    if (r.head === head) return { same: true, via: 'same-head', patchId: '' };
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

function receipts(dir: string, seen?: ReadonlyMap<string, number>, since = -Infinity): Receipt[] {
  const out: Receipt[] = [];
  for (const [pr, dirs] of indexPregateReceiptDirs('', 'PREGATE-GREEN', dir)) {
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
    return pr?.state === 'OPEN' && (r.at >= since
      ? pr.head === r.head || carried(r, pr.head)?.same === true
      : !pr.draft && pr.head === r.head);
  }).map(r => r.pr)).size;
}

export function createGreenIntake(d: GreenIntakeDeps, policy: { cap: number; windowMs: number; tickMs: number; /** GREEN-ORPHAN-LOOKBACK: oldest receipt an orphan sweep reads · absent = every receipt on disk */ orphanLookbackMs?: number; /** out-of-window receipts read per sweep · absent = all */ orphanPerSweep?: number }) {
  const now = d.now ?? Date.now;
  const history = new Map<number, History>();
  const seen = new Map<string, number>();
  const departureActions = new Set<string>();
  const state = (pr: number) => {
    if (!history.has(pr)) history.set(pr, {});
    return history.get(pr)!;
  };
  let log = '';
  try { log = readFileSync(d.ledgerFile, 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  for (const line of log.split('\n')) {
    if (!line.includes('train.green-') && !line.includes('train.stale-divert') && !line.includes('train.parked') && !line.includes('train.human')
      && !line.includes('train.round-cap-verdict')) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line); } catch { continue; }
    if (typeof row.pr !== 'number') continue;
    const h = state(row.pr);
    if (row.event === 'train.green-departure-action' && typeof row.departed === 'number') departureActions.add(`${row.pr}:${row.departed}`);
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
  const departure = (pr: number, head: string, departed: number) => {
    const h = state(pr);
    h.departed = departed;
    h.departedHead = head;
    for (const receipt of seen.keys()) if (receipt.startsWith(`${pr}-`)) seen.delete(receipt);
    d.ledger({ event: 'train.green-departure', pr, head, departed });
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
    const read = receipts(d.dir, seen, lookback).filter(r => !busy.has(r.pr) && parked.get(r.pr) !== r.head);
    // the newest `orphanPerSweep` out-of-window receipts per sweep (receipts() is newest first) — one sweep stays inside one tick
    const orphans = read.filter(r => r.at < since).slice(0, policy.orphanPerSweep ?? Infinity);
    const candidates = [...read.filter(r => r.at >= since), ...orphans];
    const handled = new Set<number>();
    if (!candidates.length) return handled;
    const facts = await d.facts([...new Set(candidates.map(r => r.pr))]);
    const pending = candidates.filter(r => {
      const pr = facts.get(r.pr);
      return r.at >= since || (pr?.state === 'OPEN' && !pr.draft && pr.head === r.head);
    });
    const eligible = new Set(pending.map(r => r.receipt));
    const judged = new Set<string>();
    try {
    const carry = carryMemo(d.carries);

    let evictedBook: ReadonlyMap<number, { head: string }> = new Map();
    try { evictedBook = d.evicted?.() ?? new Map(); } catch (e) { d.ledger({ event: 'train.green-intake-evicted-unreadable', error: String(e).slice(0, 200) }); }
    const evictedFor = (pr: number, cur: GreenPr) => evictedHeadOf(evictedBook, pr, cur.head);
    // The current-PR recheck (a GitHub read) runs before the queue lock, only for receipts the snapshot would admit.
    const snapshotQueue = new Map(parseQueue(d.queue.snapshot()).map(q => [q.pr, q]));
    const current = new Map<number, Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined>();
    for (const r of pending) {
      const pr = facts.get(r.pr);
      if (!pr || current.has(r.pr) || seen.get(r.receipt) === r.at) continue;
      if (decideGreenIntake(r, pr, snapshotQueue.get(r.pr), counted(state(r.pr), r), policy.cap, carry(r, pr.head).same, evictedFor(r.pr, pr)) === 'admit') {
        current.set(r.pr, await d.readCurrent(r.pr));
      }
    }
    // Precompute both snapshot and live comparisons before acquiring the queue lock (the gate can read git).
    const identities = new Map(pending.flatMap(r => {
      const pr = facts.get(r.pr);
      if (!pr) return [];
      const live = current.get(r.pr);
      return [[r.receipt, { snapshot: carry(r, pr.head), live: live && carry(r, live.head) }] as const];
    }));
    const decisions: { r: Receipt; h: History; why: ReturnType<typeof decideGreenIntake>; identity: IdentityMatch; repeats?: number; final: boolean }[] = [];
    if (!d.queue.transact(before => {
      const queue = new Map(parseQueue(before).map(q => [q.pr, q]));
      const changes = new Map<number, string>();
      for (const r of pending) {
        if (seen.get(r.receipt) === r.at) continue;
        const pr = facts.get(r.pr);
        if (!pr) continue;
        const h = state(r.pr);
        const line = queue.get(r.pr);
        const measured = identities.get(r.receipt)!;
        let identity = measured.snapshot;
        let why = decideGreenIntake(r, pr, line, counted(h, r), policy.cap, identity.same, evictedFor(r.pr, pr));
        // A measured mismatch can be retired. A failed identity read or a live recheck race must be retried.
        const final = (why === 'stale-head' && !identity.same && !identity.unmeasured) || why === 'stale-evicted';
        if (why === 'admit') {
          if (!current.has(r.pr)) continue; // the queue changed since the snapshot — the next sweep rechecks it
          const live = current.get(r.pr);
          if (live?.head !== pr.head || live.state !== pr.state || live.draft !== pr.draft) {
            why = 'stale-head';
            identity = measured.live ?? { same: false, unmeasured: true, reason: 'Current PR unavailable' };
          }
        }
        let repeats: number | undefined;
        if (why === 'admit') {
          const note = `${/^p0\b/u.test(line?.note ?? '') ? 'p0' : 'p1'} green-intake head=${r.head.slice(0, 12)} receipt=${r.receipt}`;
          changes.set(r.pr, `${r.pr}|${note}`);
          queue.set(r.pr, { pr: r.pr, note });
          repeats = h.reserved?.receipt === r.receipt ? h.reserved.repeats : (h.repeats ?? 0) + (h.departed === undefined ? 0 : 1);
        }
        decisions.push({ r, h, why, identity, repeats, final });
        if (why !== undefined && (identity.same || !identity.unmeasured)) judged.add(r.receipt);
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
    for (const { r, h, why, identity, repeats, final } of decisions) {
      // GREEN-INTAKE-STALE-SEEN (12-10 18:2x KST: 66 «stale-head» skips in 1 h = 2 PRs × 33 sweeps, each sweep a GitHub facts read for
      // a receipt that can never board): a final stale-head is seen once — one skip row, no further reads for that receipt.
      if (judged.has(r.receipt) && (why === 'admit' || why === 'landed' || final)) seen.set(r.receipt, r.at);
      if (why === 'admit' || why === 'repeat-cap') handled.add(r.pr);
      if (why === 'admit') {
        // Phase 2 (after the rename): commit.
        h.admitted = r.at;
        h.repeats = repeats;
        delete h.reserved;
        // 관측: a carried admission names the head it stands for and how (the train's verifyReceipt carries it the same way).
        const m = identity;
        d.ledger({ event: 'train.green-intake', pr: r.pr, head: r.head.slice(0, 12), receipt: r.receipt, receiptAt: r.at, repeats: h.repeats,
          ...(m.same && m.via !== 'same-head' ? { carriedTo: facts.get(r.pr)!.head.slice(0, 12), via: m.via } : {}) });
      } else if (!why && h.departed !== undefined && r.head === h.departedHead && r.at <= h.departed) {
        const key = `${r.pr}:${h.departed}`;
        if (!departureActions.has(key)) {
          d.ledger({ event: 'train.green-departure-action', pr: r.pr, head: r.head, departed: h.departed,
            why: 'receipt predates departure', next: 'run pregate for this PR and publish a new GREEN receipt' });
          departureActions.add(key);
        }
      } else if (why) {
        d.ledger({ event: 'train.green-intake-skip', pr: r.pr, why,
          identity: identity.same ? 'same' : identity.unmeasured ? 'unmeasured' : 'changed',
          identityReason: identity.same ? identity.via : identity.reason });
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
      for (const r of orphans) if (!seen.has(r.receipt) && (!eligible.has(r.receipt) || judged.has(r.receipt))) seen.set(r.receipt, r.at);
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
