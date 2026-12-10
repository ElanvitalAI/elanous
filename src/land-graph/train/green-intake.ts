import { basename, join } from 'node:path';
import { readFileSync, statSync, watch, watchFile, unwatchFile } from 'node:fs';
import { indexPregateReceiptDirs, readPregateReceipt } from '../../kit/receipt/index.js';
import { fileQueueStore, parseQueue, type QueueLine, type ServeDeps } from './queue.js';
import type { RoundTriage } from '../../kit/review-loop/inter-round.js';
import type { IdentityMatch, RecordedPatchId } from '../../kit/receipt-identity/index.js';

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
type Skip = 'draft' | 'landed' | 'stale-head' | 'round-cap' | 'in-queue' | 'repeat-cap';
/** `reserved` = an admission whose intent is in the ledger but whose commit is not (yet): its repeat is already counted. */
type History = { departed?: number; departedHead?: string; admitted?: number; repeats?: number; card?: boolean; cardPending?: boolean; cardAttempt?: number;
  reserved?: { receipt: string; head: string; at: number; repeats: number; prior: number };
  /** The head whose round-cap verdict was already prescribed (once per PR@head). */
  prescribedHead?: string };

/** `carried` = the smart-receipt door said this older-head receipt stands for `pr.head` (identity equal). */
export function decideGreenIntake(r: Receipt, pr: GreenPr, line: QueueLine | undefined, times: History, cap: number, carried = false): Skip | 'admit' | undefined {
  if (pr.state === 'MERGED') return 'landed';
  if (pr.state !== 'OPEN') return;
  if (pr.draft) return 'draft';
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
  readCurrent(pr: number): Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined;
  carries?: GreenCarries;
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

/** One door call per (receipt head → PR head) in a sweep · same head = no call · no port / unmeasured = not carried (fail closed). */
function carryMemo(carries: GreenCarries | undefined) {
  const memo = new Map<string, IdentityMatch | null>();
  return (r: Receipt, head: string): IdentityMatch | null => {
    if (r.head === head || !carries) return null;
    const k = `${r.pr}\0${r.head}\0${head}`;
    if (!memo.has(k)) {
      let m: IdentityMatch | null;
      try { m = carries(r.pr, r.head, head, r.recorded); } catch { m = null; }
      memo.set(k, m);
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

export async function greenOutsideQueue(d: Pick<GreenIntakeDeps, 'facts' | 'dir' | 'queue' | 'carries'>, since: number): Promise<number> {
  const queued = new Set(parseQueue(d.queue.snapshot()).map(q => q.pr));
  const outside = receipts(d.dir, undefined, since).filter(r => !queued.has(r.pr));
  if (!outside.length) return 0;
  const facts = await d.facts([...new Set(outside.map(r => r.pr))], false);
  const carried = carryMemo(d.carries);
  return new Set(outside.filter(r => {
    const pr = facts.get(r.pr);
    return pr?.state === 'OPEN' && (pr.head === r.head || carried(r, pr.head)?.same === true);
  }).map(r => r.pr)).size;
}

export function createGreenIntake(d: GreenIntakeDeps, policy: { cap: number; windowMs: number; tickMs: number }) {
  const now = d.now ?? Date.now;
  const history = new Map<number, History>();
  const seen = new Map<string, number>();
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
    for (const [receipt, time] of seen) if (time < since) seen.delete(receipt);
    const pending = receipts(d.dir, seen, since).filter(r => !busy.has(r.pr) && parked.get(r.pr) !== r.head);
    const handled = new Set<number>();
    if (!pending.length) return handled;
    const facts = await d.facts([...new Set(pending.map(r => r.pr))]);
    const carry = carryMemo(d.carries);
    const carriedFor = (r: Receipt, pr: GreenPr) => carry(r, pr.head)?.same === true;
    // The current-PR recheck (a GitHub read) runs before the queue lock, only for receipts the snapshot would admit.
    const snapshotQueue = new Map(parseQueue(d.queue.snapshot()).map(q => [q.pr, q]));
    const current = new Map<number, Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined>();
    for (const r of pending) {
      const pr = facts.get(r.pr);
      if (!pr || current.has(r.pr) || seen.get(r.receipt) === r.at) continue;
      if (decideGreenIntake(r, pr, snapshotQueue.get(r.pr), counted(state(r.pr), r), policy.cap, carriedFor(r, pr)) === 'admit') current.set(r.pr, d.readCurrent(r.pr));
    }
    const decisions: { r: Receipt; h: History; why: ReturnType<typeof decideGreenIntake>; repeats?: number }[] = [];
    if (!d.queue.transact(before => {
      const queue = new Map(parseQueue(before).map(q => [q.pr, q]));
      const changes = new Map<number, string>();
      for (const r of pending) {
        if (seen.get(r.receipt) === r.at) continue;
        const pr = facts.get(r.pr);
        if (!pr) continue;
        const h = state(r.pr);
        const line = queue.get(r.pr);
        let why = decideGreenIntake(r, pr, line, counted(h, r), policy.cap, carriedFor(r, pr));
        if (why === 'admit') {
          if (!current.has(r.pr)) continue; // the queue changed since the snapshot — the next sweep rechecks it
          const live = current.get(r.pr);
          why = live?.head !== pr.head || live.state !== pr.state || live.draft !== pr.draft ? 'stale-head' : why;
        }
        let repeats: number | undefined;
        if (why === 'admit') {
          const note = `p1 green-intake head=${r.head.slice(0, 12)} receipt=${r.receipt}`;
          changes.set(r.pr, `${r.pr}|${note}`);
          queue.set(r.pr, { pr: r.pr, note });
          repeats = h.reserved?.receipt === r.receipt ? h.reserved.repeats : (h.repeats ?? 0) + (h.departed === undefined ? 0 : 1);
        }
        decisions.push({ r, h, why, repeats });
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
    for (const { r, h, why, repeats } of decisions) {
      if (why === 'admit' || why === 'landed') seen.set(r.receipt, r.at);
      if (why === 'admit' || why === 'repeat-cap') handled.add(r.pr);
      if (why === 'admit') {
        // Phase 2 (after the rename): commit.
        h.admitted = r.at;
        h.repeats = repeats;
        delete h.reserved;
        // 관측: a carried admission names the head it stands for and how (the train's verifyReceipt carries it the same way).
        const m = carry(r, facts.get(r.pr)?.head ?? r.head);
        d.ledger({ event: 'train.green-intake', pr: r.pr, head: r.head.slice(0, 12), receipt: r.receipt, receiptAt: r.at, repeats: h.repeats,
          ...(m?.same ? { carriedTo: facts.get(r.pr)!.head.slice(0, 12), via: m.via } : {}) });
      } else if (why) {
        d.ledger({ event: 'train.green-intake-skip', pr: r.pr, why });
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
