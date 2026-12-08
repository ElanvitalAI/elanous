import { basename, join } from 'node:path';
import { readFileSync, statSync, watch, watchFile, unwatchFile } from 'node:fs';
import { indexPregateReceiptDirs, readPregateReceipt } from '../../kit/receipt/index.js';
import { fileQueueStore, parseQueue, type QueueLine, type ServeDeps } from './queue.js';

type Receipt = { pr: number; head: string; receipt: string; at: number };
export type GreenPr = { head: string; state: string; draft: boolean; roundCap: boolean };
type Skip = 'draft' | 'landed' | 'stale-head' | 'round-cap' | 'in-queue' | 'repeat-cap';
/** `reserved` = an admission whose intent is in the ledger but whose commit is not (yet): its repeat is already counted. */
type History = { departed?: number; departedHead?: string; admitted?: number; repeats?: number; card?: boolean; cardPending?: boolean; cardAttempt?: number;
  reserved?: { receipt: string; head: string; at: number; repeats: number; prior: number } };

export function decideGreenIntake(r: Receipt, pr: GreenPr, line: QueueLine | undefined, times: History, cap: number): Skip | 'admit' | undefined {
  if (pr.state === 'MERGED') return 'landed';
  if (pr.state !== 'OPEN') return;
  if (pr.draft) return 'draft';
  if (r.head !== pr.head) return 'stale-head';
  if (pr.roundCap) return 'round-cap';
  const head = pr.head.slice(0, 12);
  const previous = line?.note.match(/(?:^|\s)head(?:=|\s+)([a-f0-9]{12,40})\b/i)?.[1]?.slice(0, 12).toLowerCase();
  if (previous === head) return 'in-queue';
  if (r.at <= (times.admitted ?? -1) || (r.head === times.departedHead && r.at <= (times.departed ?? -1))) return;
  return (times.repeats ?? 0) >= cap ? 'repeat-cap' : 'admit';
}

type GreenIntakeDeps = Pick<ServeDeps, 'ledger' | 'card' | 'loopOwner'> & {
  queue: ReturnType<typeof fileQueueStore>;
  dir: string;
  facts(prs: readonly number[], checkRounds?: boolean): Promise<ReadonlyMap<number, GreenPr>>;
  readCurrent(pr: number): Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined;
  ledgerFile: string;
  now?: () => number;
};

export function greenReceiptIn(path: string, pr: number): Receipt | null {
  const receipt = basename(path);
  const row = readPregateReceipt(path, { expectedPr: pr });
  if (!row || row.mtimeMs === undefined || !/^[a-f0-9]{40}$/i.test(row.head) || !/^[\w.-]+$/.test(receipt)
    || !receipt.startsWith(`${pr}-${row.head.slice(0, 12)}-`)
    || !['GATES_PASS_REVIEW_REQUIRED', 'LIGHT_PASS_NOT_FULL_GATE'].includes(row.status ?? '')) return null;
  return { pr, head: row.head, receipt, at: row.mtimeMs };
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

export async function greenOutsideQueue(d: Pick<GreenIntakeDeps, 'facts' | 'dir' | 'queue'>, since: number): Promise<number> {
  const queued = new Set(parseQueue(d.queue.snapshot()).map(q => q.pr));
  const outside = receipts(d.dir, undefined, since).filter(r => !queued.has(r.pr));
  if (!outside.length) return 0;
  const facts = await d.facts([...new Set(outside.map(r => r.pr))], false);
  return new Set(outside.filter(r => {
    const pr = facts.get(r.pr);
    return pr?.state === 'OPEN' && pr.head === r.head;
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
    if (!line.includes('train.green-') && !line.includes('train.stale-divert') && !line.includes('train.parked') && !line.includes('train.human')) continue;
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
  const sweep = async (busy: ReadonlySet<number> = new Set(), parked: ReadonlyMap<number, string> = new Map()) => {
    const at = now();
    const since = at - policy.windowMs;
    for (const [receipt, time] of seen) if (time < since) seen.delete(receipt);
    const pending = receipts(d.dir, seen, since).filter(r => !busy.has(r.pr) && parked.get(r.pr) !== r.head);
    const handled = new Set<number>();
    if (!pending.length) return handled;
    const facts = await d.facts([...new Set(pending.map(r => r.pr))]);
    // The current-PR recheck (a GitHub read) runs before the queue lock, only for receipts the snapshot would admit.
    const snapshotQueue = new Map(parseQueue(d.queue.snapshot()).map(q => [q.pr, q]));
    const current = new Map<number, Pick<GreenPr, 'head' | 'state' | 'draft'> | undefined>();
    for (const r of pending) {
      const pr = facts.get(r.pr);
      if (!pr || current.has(r.pr) || seen.get(r.receipt) === r.at) continue;
      if (decideGreenIntake(r, pr, snapshotQueue.get(r.pr), counted(state(r.pr), r), policy.cap) === 'admit') current.set(r.pr, d.readCurrent(r.pr));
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
        let why = decideGreenIntake(r, pr, line, counted(h, r), policy.cap);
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
        d.ledger({ event: 'train.green-intake', pr: r.pr, head: r.head.slice(0, 12), receipt: r.receipt, receiptAt: r.at, repeats: h.repeats });
      } else if (why) {
        d.ledger({ event: 'train.green-intake-skip', pr: r.pr, why });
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
