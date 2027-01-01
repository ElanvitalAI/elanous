import { gitAt } from '../../git-fs/smart-run.js';
import { judgedWhy, kindsOf, PERSON_WHY, shadowWakes } from './system-share.js';
import { answerAhead, landOverlap, onlyUnread } from '../../kit/land-overlap/index.js';
import { loadAuditPolicy } from '../../kit/landing-audit/index.js';
import { waitOf } from '../../kit/landing-audit/waits.js';
// LAND-TRAIN-BUNDLE v1.1 — queue intake: `eln land train serve` reads the lane queue file (one `PR|note` line per car, head =
// next) and keeps up to `intake.workers` trains in flight, each over cars whose files are disjoint from every train in flight
// (optimistic concurrency: each train is checked on the main it saw; lands stay one writer under the land flock and
// op-direct-land-v2 re-checks the receipt main is an ancestor of the current main). Cars leave the queue only when a train takes
// them; sent-back cars (unmeasured · main red · land held · conflict) go back to the queue head; culprits and refusals leave it
// with a ledger line. The queue file is shared with other writers under the same flock (`<queue>.lk` or LAND_TRAIN_QUEUE_LOCK).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { basename, dirname, join } from 'node:path';
import type { Car, LandTrainPolicy } from './plan.js';
import { composeTrain } from './plan.js';
import { STACK_PARENT_MARK, stackParentOf } from './stacks.js';
import { isInfraOutage, isTransientRead, noteOutage, releaseAfterOutage } from './infra-outage.js';
import type { CarOutcome, TrainAutopsyCard, TrainRunResult } from './body.js';
import type { TrainReviewDispatch } from './review-dispatch.js';
import type { UpgradePending } from '../../kit/serve-upgrade-watch/index.js';
import { boardingIdentity, remainingReservations, type BoardingIdentity, type BoardingVerdicts } from './boarding-verdict.js';
import type { TrainReservations } from './upgrade-handoff.js';
import { sameDrill, type DepartureLease } from './serve-fence.js';
import type { LoopBreaker } from '../no-spin/loop-breaker.js';
import {
  ControlPlaneFenceError,
  controlPlaneFencePath,
  fenceControlPlaneWrite,
  resolveWriteGeneration,
} from '../../hq/fence.js';
import type { HqDeps } from '../../hq/hq.js';

/** LAND-NO-SPIN (b): a why with shas / counts / times stripped — the same failure reads the same across retries. */
export const loopCause = (why: string): string => why.replace(/[0-9a-f]{7,40}/gi, '<sha>').replace(/\d+/g, 'N').replace(/\s+/g, ' ').trim().slice(0, 120);

export function culpritRepair(c: TrainRunResult['culprits'][number]) {
  return { pr: c.pr, head: c.head, cls: 'train-culprit', core: [...(c.failingTests ?? []), c.why, c.evidence ?? ''], host: c.host, green: true };
}

export function landTrainQueuePath(stateRoot: string, env: Record<string, string | undefined> = process.env): string {
  return env.LAND_TRAIN_QUEUE || join(stateRoot, 'land-graph', 'train', 'hq-lane.queue');
}

/** TRAIN-WAKES-WHILE-IT-PICKS: who stands aside for its own check right now, since when, and when the train last called one of them back.
 *  The train writes it as it is; the watch (kit/director-catch) reads this, not the end of a long ledger. */
export interface TrainAsides { readonly at: string; readonly called: string | null; readonly waiting: readonly { readonly pr: number; readonly since: string }[] }
export const trainAsidesPath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'train', 'asides.json');

/** TRAIN-PARKED-AGE-REASON-KPI (12-13 kickstart 사고 §③ · C3): every car that stands parked right now, how long it has stood
 *  aside (age) and why. The train writes it as it is, each wake and tick, like asides — a desk, a watch or a post-mortem reads
 *  this, not the end of a long ledger. */
export interface TrainParkedKpi { readonly at: string; readonly cars: readonly { readonly pr: number; readonly ageMs: number | null; readonly why: string }[] }
export const trainParkedKpiPath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'train', 'parked-kpi.json');

export interface QueueLine { pr: number; note: string }

function retryNote(note: string, stackParent?: number, p0?: boolean, memo?: string): string {
  const stack = stackParent === undefined ? '' : `${STACK_PARENT_MARK}${stackParent} · `;
  return ((p0 ? 'p0 ' : '') + stack + (memo ? `${memo} · ` : '') + note).slice(0, 200);
}

/** TRAIN-REBOARD-RECEIPT-MISS ②: the operator's part of a queue line (`43843|p0 head=1a2dfa91… receipt=43843-…-aws2`) — without
 *  the p0 mark, the stack mark and anything the train itself wrote (`requeued …` · `unparked: …` · the reboard marker). A requeue
 *  carries it in front of its own words, so a sent-back line keeps the memo (head= · receipt= tokens) across any number of trips. */
export function operatorMemo(note: string): string {
  let m = note.trim().replace(/^p0\b\s*/u, '');
  m = m.replace(new RegExp(`${STACK_PARENT_MARK}\\d+\\s*·?\\s*`, 'u'), '');
  const cut = m.search(/(?:^|\s·\s)(?:requeued\b|unparked:|reboard-wait:|parked:\s*repair-lane\b)/u);
  if (cut >= 0) m = m.slice(0, cut);
  // at most 120 of the line's 200 chars: the train's own reason after it stays readable in the ledger
  const mission = m.match(/\bmission-harvest [A-Za-z0-9_-]+/u)?.[0];
  if (mission) m = mission + ' · ' + m.replace(mission, '');
  return m.replace(/[\s·]+$/u, '').trim().slice(0, 120);
}

/** REPAIR-LANE-DIVERT-NOT-LOST: a diverted car stays in `hq-lane.queue` until repaired (`newHead`) or updated (`unrepairable`). */
export const isRepairParkedNote = (note: string, now = Date.now()): boolean => {
  const park = /\bparked:\s*repair-lane\b([\s\S]*)/i.exec(note);
  if (!park) return false;
  if (/^\s*(?:unrepairable|needs-rebuild):/i.test(park[1]!)) return true;
  const deadline = /(?:^|\s)retry-after=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)(?=\s|$)/.exec(park[1]!);
  const at = deadline ? Date.parse(deadline[1]!) : NaN;
  return !Number.isFinite(at) || !Number.isFinite(now) || now < at;
};

/** The head parked by the repair lane — the `head=` after `parked: repair-lane`, not an older memo `head=` before it.
 *  A line with no park marker keeps the first-token read. An unrepairable note puts `head=` at the tail and is still read. */
export function repairParkedHead(note: string): string | null {
  const parked = note.match(/\bparked:\s*repair-lane\b([\s\S]*)$/i);
  const scope = parked?.[1] ?? note;
  return scope.match(/(?:^|\s)head=([a-f0-9]{12,40})\b/i)?.[1] ?? null;
}

function prefixNote(stackParent?: number, p0?: boolean, memo?: string): string {
  const stack = stackParent === undefined ? '' : `${STACK_PARENT_MARK}${stackParent} · `;
  return (p0 ? 'p0 ' : '') + stack + (memo ? `${memo} · ` : '');
}

/** Build a `parked: repair-lane head=<sha>` note preserving p0 / stack / memo while keeping `head=<sha>` intact inside 200 chars. */
export function formatRepairParkedNote(head: string, why: string, opts: { stackParent?: number; p0?: boolean; memo?: string; unrepairable?: string; label?: 'unrepairable' | 'needs-rebuild' } = {}): string {
  const cleanWhy = why.replace(/\s+/g, ' ').trim();
  // REPAIR-LANE-STOP-AFTER-N: `parked: repair-lane needs-rebuild: …` — still a repair-lane park (the train skips it) under its own word
  const word = opts.label ?? 'unrepairable';
  const tail = opts.unrepairable
    ? `parked: repair-lane ${word}: ${opts.unrepairable.replace(/\s+/g, ' ').trim()} head=${head}`
    : `parked: repair-lane head=${head}${cleanWhy ? ` (${cleanWhy})` : ''}`;
  const headToken = `head=${head}`;
  const marker = opts.unrepairable ? `parked: repair-lane ${word}: ` : `parked: repair-lane ${headToken}`;
  const pre = prefixNote(opts.stackParent, opts.p0, opts.memo);
  if (pre.length + tail.length <= 200) return pre + tail;
  const maxPre = Math.max(0, 200 - marker.length - headToken.length - 12);
  const compactPre = prefixNote(opts.stackParent, opts.p0, opts.memo?.slice(0, maxPre).replace(/[\s·]+$/u, ''));
  const budget = Math.max(0, 200 - compactPre.length);
  if (!opts.unrepairable) {
    const core = `parked: repair-lane ${headToken}`;
    const rest = Math.max(0, budget - core.length - 3);
    const suffix = cleanWhy && rest > 0 ? ` (${cleanWhy.slice(0, rest)})` : '';
    return (compactPre + core + suffix).slice(0, 200);
  }
  const suffix = ` ${headToken}`;
  const reasonBudget = Math.max(0, budget - marker.length - suffix.length);
  const reasonPart = opts.unrepairable.replace(/\s+/g, ' ').trim().slice(0, reasonBudget);
  return `${compactPre}${marker}${reasonPart}${suffix}`.slice(0, 200);
}

export type RepairQueueUpdate =
  | { pr: number; kind: 'repaired'; oldHead: string; newHead: string; why?: string }
  | { pr: number; kind: 'retry-after'; head: string; at: string }
  | { pr: number; kind: 'unrepairable'; head: string; why: string; label?: 'unrepairable' | 'needs-rebuild' };

/** Replace `parked: repair-lane` lines on repair outcome (`repaired` → new head, `unrepairable` → reason). */
export function reconcileRepairQueue(
  queue: Pick<QueueStore, 'read' | 'take' | 'requeue'> & { transact?: (update: (before: string) => string | undefined) => boolean },
  updates: readonly RepairQueueUpdate[],
): number {
  if (!updates.length) return 0;
  const byPr = new Map(updates.map((u) => [u.pr, u]));
  // REPAIR-LANE-STOP-AFTER-N: a needs-rebuild head parks its line even when the line was not repair-parked yet (the train would
  // otherwise board a head the lane gave up on) — unless the line names another head (the author pushed a new one).
  const touches = (note: string, u: RepairQueueUpdate): boolean => {
    if (u.kind === 'repaired' || /\bparked:\s*repair-lane\b/i.test(note)) return true;
    if (u.kind !== 'unrepairable' || u.label !== 'needs-rebuild') return false;
    const h = repairParkedHead(note);
    return !h || u.head.startsWith(h) || h.startsWith(u.head);
  };
  const nextNote = (existing: string, u: RepairQueueUpdate): string | null => {
    const p0 = isP0Line({ pr: u.pr, note: existing });
    const stackParent = stackParentOf(existing) ?? undefined;
    const memo = operatorMemo(existing);
    if (u.kind === 'repaired') {
      const parked = repairParkedHead(existing);
      if (parked && parked !== u.oldHead && !u.oldHead.startsWith(parked) && !parked.startsWith(u.oldHead)) return null;
      if (!isRepairParkedNote(existing) && parked === u.newHead) return null;
      return retryNote(`requeued: repaired head=${u.newHead}`, stackParent, p0, memo);
    }
    if (u.kind === 'retry-after') {
      const parked = repairParkedHead(existing);
      if (!parked || (!u.head.startsWith(parked) && !parked.startsWith(u.head))) return null;
      if (/\bparked:\s*repair-lane\s+(?:unrepairable|needs-rebuild):/i.test(existing)) return null;
      if (/\bretry-after=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z(?:\s|$)/.test(existing)) return null;
      const at = Date.parse(u.at);
      if (!Number.isFinite(at) || new Date(at).toISOString() !== u.at) return null;
      const desired = formatRepairParkedNote(u.head, '', { stackParent, p0, memo: memo?.slice(0, 60) }) + ` retry-after=${u.at}`;
      return existing === desired ? null : desired;
    }
    const desired = formatRepairParkedNote(u.head, u.why, { stackParent, p0, memo, unrepairable: u.why, ...(u.label ? { label: u.label } : {}) });
    return existing === desired ? null : desired;
  };
  let updated = 0;
  if (queue.transact) {
    queue.transact((before) => {
      let changed = false;
      const out = before.split('\n').map((raw) => {
        const line = raw.trim();
        if (!line) return raw;
        const idx = line.indexOf('|');
        const pr = Number(idx >= 0 ? line.slice(0, idx) : line);
        const u = Number.isSafeInteger(pr) ? byPr.get(pr) : undefined;
        if (!u) return raw;
        const note = idx >= 0 ? line.slice(idx + 1) : '';
        if (!touches(note, u)) return raw;
        const replacement = nextNote(note, u);
        if (replacement === null) return raw;
        changed = true;
        updated++;
        return `${pr}|${replacement}`;
      });
      return changed ? out.join('\n') : undefined;
    });
    return updated;
  }
  const current = queue.read();
  const replacements: QueueLine[] = [];
  for (const row of current) {
    const u = byPr.get(row.pr);
    if (!u || !touches(row.note, u)) continue;
    const replacement = nextNote(row.note, u);
    if (replacement === null) continue;
    replacements.push({ pr: row.pr, note: replacement });
  }
  if (!replacements.length) return 0;
  queue.take(replacements.map((r) => r.pr));
  queue.requeue(replacements);
  return replacements.length;
}

/** A `PR|p0…` line: the operator's «land this first» mark. */
export const isP0Line = (q: QueueLine): boolean => /^p0\b/u.test(q.note.trim());
/** `PR|note` lines (a bare `PR` is fine); anything else is kept but never taken.
 *  TRAIN-QUEUE-P0-FIRST (12-07 08:2x 실측: 182 lines · window 24 · a `|p0` line appended at the tail waited behind ~150 older
 *  lines, and every unpark requeue went to the head ahead of it): p0 lines come first (file order kept inside each class), and
 *  a PR listed twice rides once with its p0 line if it has one (else its first line). A take removes every line of it. */
export function parseQueue(text: string): QueueLine[] {
  const all = text.split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => { const [n, ...rest] = l.split('|'); return { pr: Number(n), note: rest.join('|') }; })
    .filter((q) => Number.isSafeInteger(q.pr) && q.pr > 0);
  const pick = new Map<number, QueueLine>();
  for (const q of all) { const had = pick.get(q.pr); if (!had || (!isP0Line(had) && isP0Line(q))) pick.set(q.pr, q); }
  const reboarding = new Set(all.filter(q => q.note.includes('reboard-wait:')).map(q => q.pr));
  const one = all.filter((q) => pick.get(q.pr) === q).map(q =>
    reboarding.has(q.pr) && !q.note.includes('reboard-wait:') ? { ...q, note: `${q.note} · reboard-wait:` } : q);
  return [...one.filter(isP0Line), ...one.filter((q) => !isP0Line(q))];
}

function linesByPr(text: string): Map<number, string> {
  const by = new Map<number, string>();
  for (const line of text.split('\n').filter(l => { const t = l.trim(); return Boolean(t) && !t.startsWith('#'); })) {
    const pr = Number(line.split('|', 1)[0]);
    by.set(pr, by.has(pr) ? `${by.get(pr)}\n${line}` : line);
  }
  return by;
}

const QUEUE_GEN_PREFIX = '# hq-lease-generation:';

function stampQueueGeneration(text: string, generation: number): string {
  const body = text.split('\n').filter(line => !line.startsWith(QUEUE_GEN_PREFIX)).join('\n');
  const trimmed = body.replace(/^\n+/, '');
  return `${QUEUE_GEN_PREFIX} ${generation}\n${trimmed}`;
}

export interface QueueFenceOptions {
  readonly stateRoot?: string;
  readonly fencePath?: string;
  readonly generation?: number;
  readonly hqDeps?: HqDeps;
  /** QUEUE-WRITE-BOUND: seconds a take/requeue write may wait on the queue flock before refusing into the retry (default 5). */
  readonly writeLockWaitSec?: number;
}

/** The queue file and its flock — the IO edge (sims use a fake). */
export interface QueueStore {
  read(): QueueLine[];
  /** Remove these PRs' lines (atomic under the queue lock). */
  take(prs: readonly number[]): void;
  /** Every line of the file as it is, by PR: one PR may have several. */
  rawLines?(): ReadonlyMap<number, string>;
  /** Remove this PR's lines if they are still exactly `lines`. false = one was added or changed since · null = the queue is locked. */
  takeSame?(pr: number, lines: string): boolean | null;
  /** Replace an admitted batch under the queue lock after rechecking authority. */
  settle?(prs: readonly number[], back: readonly QueueLine[], allowed: () => boolean): boolean;
  /** Put lines back at the queue head (atomic under the queue lock). */
  requeue(lines: readonly QueueLine[]): void;
  /** Inspect and update the queue under its writer lock (used by restart reconciliation). */
  transact?(update: (before: string) => string | undefined): boolean;
}

export const canonicalDoorCommand = 'land-enqueue.sh <PR> <tree> [--review <path>]';

export function refuseLegacyQueueWrite(): { ok: false; reason: string } {
  return { ok: false, reason: `land-queue.tsv is read-only; use ${canonicalDoorCommand}` };
}

/** Replace all rows for a PR while holding both train writer flocks. */
export function enqueueCanonical(
  file: string,
  line: QueueLine,
  opts?: QueueFenceOptions,
): { ok: boolean; reason: string } {
  const refusal = `canonical queue unavailable or locked; use ${canonicalDoorCommand}`;
  if (basename(file) === 'land-queue.tsv') return refuseLegacyQueueWrite();
  if (!Number.isSafeInteger(line.pr) || line.pr <= 0 || /[\r\n]/u.test(line.note)) return { ok: false, reason: refusal };
  if (![file, `${file}.lk`, `${file}.lock`].every(existsSync)) return { ok: false, reason: refusal };
  let fenceRejection: string | undefined;
  try {
    const changed = fileQueueStore(file, `${file}.lk`, opts).transact(before => {
      const rows = before.split('\n').filter(row => row !== '' && !row.startsWith('#') && !new RegExp(`^${line.pr}(?:\\||$)`).test(row));
      rows.push(`${line.pr}|${line.note}`);
      return `${rows.join('\n')}\n`;
    }, {
      ...(opts?.generation !== undefined ? { generation: opts.generation } : {}),
      onReject: reason => { fenceRejection = reason; },
    });
    if (fenceRejection) return { ok: false, reason: fenceRejection };
    return changed ? { ok: true, reason: 'queued' } : { ok: false, reason: refusal };
  } catch { return { ok: false, reason: fenceRejection ?? refusal }; }
}

export function fileQueueStore(file: string, lock = `${file}.lk`, opts?: QueueFenceOptions) {
  const locked = (script: string, args: string[], input = ''): void => {
    const command = ['sh', '-c', script, 'land-train-queue', file, ...args];
    // QUEUE-WRITE-BOUND (12-26 TRAIN-SERVE-RESTART-DRAIN-ONLY-REST-U1): this write runs synchronously on the serve
    // loop's only thread, so a lock that never frees (a wedged writer · a fork-starved host) froze the whole worker
    // mid-park — the ledger had already said `train.parked`, the file never got the line, and no requeue-refused row
    // ever fired (the thread was stuck inside the write, past the stall watchdog's own clock). Bound the wait: a
    // stuck write refuses into the loop's giveBack retry — the no-car-lost design — instead of freezing every tick.
    const waitSec = opts?.writeLockWaitSec ?? 5;
    const r = spawnSync('flock', ['-w', String(waitSec), lock, ...command], { input, encoding: 'utf8', timeout: waitSec * 1_000 + 5_000 });
    if (r.status !== 0) throw new Error(`queue ${file}: ${(r.stderr ?? '').trim() || `rc=${r.status}`}`);
  };
  const snapshot = (): string => {
    try { return readFileSync(file, 'utf8'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw e; }
  };
  const fenceFile = opts?.fencePath ?? (opts?.stateRoot ? controlPlaneFencePath(opts.stateRoot) : undefined);
  const checkFence = (writeOpts?: { generation?: number; onReject?: (reason: string) => void }) => {
    const active = Boolean(
      writeOpts?.generation !== undefined
      || opts?.generation !== undefined
      || opts?.hqDeps
      || opts?.fencePath
      || (fenceFile && existsSync(fenceFile)),
    );
    if (!active) return null;
    const explicitGen = writeOpts?.generation !== undefined ? writeOpts.generation : opts?.generation;
    const generation = resolveWriteGeneration(opts?.hqDeps, explicitGen);
    const res = fenceControlPlaneWrite({
      kind: 'queue-file',
      generation,
      stateRoot: opts?.stateRoot,
      fencePath: opts?.fencePath,
      hqDeps: opts?.hqDeps,
    });
    if (!res.ok) writeOpts?.onReject?.(res.reason);
    return res;
  };
  const store = {
    snapshot,
    /** Inspect and update the file under both queue writer locks. */
    transact(
      update: (before: string) => string | undefined,
      writeOpts?: { generation?: number; onReject?: (reason: string) => void },
    ): boolean {
      const release = tryAdvisoryFileLock(lock);
      if (!release) return false;
      try {
        const extra = `${file}.lock`;
        const legacy = extra !== lock && existsSync(extra);
        const releaseLegacy = legacy ? tryAdvisoryFileLock(extra) : null;
        if (legacy && !releaseLegacy) return false;
        try {
          const next = update(snapshot());
          if (next !== undefined) {
            const fenced = checkFence(writeOpts);
            if (fenced && !fenced.ok) return false;
            const payload = fenced?.ok ? stampQueueGeneration(next, fenced.generation) : next;
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(`${file}.intake`, payload);
            renameSync(`${file}.intake`, file);
          }
          return true;
        } finally { releaseLegacy?.(); }
      } finally { release(); }
    },
    settle(prs: readonly number[], back: readonly QueueLine[], allowed: () => boolean, writeOpts?: { generation?: number }) {
      let applied = false;
      const drop = new Set(prs);
      const locked = store.transact(before => {
        const remaining = before.split('\n').filter(line => !line.startsWith('#') && !drop.has(Number(line.split('|', 1)[0]))).join('\n');
        const replacement = back.map(line => `${line.pr}|${line.note.replace(/\n/g, ' ')}\n`).join('');
        if (!allowed()) return;
        applied = true;
        return replacement + remaining;
      }, writeOpts);
      return locked && applied;
    },
    read: () => parseQueue(snapshot()),
    rawLines: () => linesByPr(snapshot()),
    takeSame(pr: number, lines: string, writeOpts?: { generation?: number }) {
      let same = false;
      const locked = store.transact(before => {
        same = linesByPr(before).get(pr) === lines;
        return same ? before.split('\n').filter(l => !l.startsWith('#') && Number(l.split('|', 1)[0]) !== pr).join('\n') : undefined;
      }, writeOpts);
      return locked ? same : null;
    },
    take(prs: readonly number[], writeOpts?: { generation?: number }) {
      if (!prs.length) return;
      const fenced = checkFence(writeOpts);
      if (fenced && !fenced.ok) throw new ControlPlaneFenceError(fenced);
      if (fenced?.ok) {
        const drop = new Set(prs);
        store.transact(before => before.split('\n').filter(l => !l.startsWith('#') && !drop.has(Number(l.split('|', 1)[0]))).join('\n'), { generation: fenced.generation });
        return;
      }
      locked('grep -vE "^($2)(\\||$)" "$1" > "$1.take" || true; mv "$1.take" "$1"', [prs.join('|')]);
    },
    requeue(lines: readonly QueueLine[], writeOpts?: { generation?: number }) {
      if (!lines.length) return;
      const fenced = checkFence(writeOpts);
      if (fenced && !fenced.ok) throw new ControlPlaneFenceError(fenced);
      if (fenced?.ok) {
        const prefix = lines.map((l) => `${l.pr}|${l.note.replace(/\n/g, ' ')}`).join('\n');
        store.transact(before => {
          const rest = before.split('\n').filter(l => !l.startsWith('#')).join('\n');
          return rest ? `${prefix}\n${rest}` : `${prefix}\n`;
        }, { generation: fenced.generation });
        return;
      }
      locked('cat - "$1" > "$1.requeue" && mv "$1.requeue" "$1"', [], lines.map((l) => `${l.pr}|${l.note.replace(/\n/g, ' ')}`).join('\n') + '\n');
    },
  };
  return store;
}

function settleQueue(queue: QueueStore, prs: readonly number[], back: readonly QueueLine[], allowed: () => boolean): boolean {
  if (queue.settle) return queue.settle(prs, back, allowed);
  if (!allowed()) return false;
  queue.take(prs);
  if (back.length) queue.requeue(back);
  return true;
}

function parseRawQueueLine(raw: string): QueueLine | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  const [n, ...rest] = trimmed.split('|');
  const pr = Number(n);
  return Number.isSafeInteger(pr) && pr > 0 ? { pr, note: rest.join('|') } : null;
}

function refusedDropCounts(
  rawLinesForPr: string | undefined,
  evaluated: QueueLine | undefined,
): Map<string, number> {
  const counts = new Map<string, number>();
  if (!rawLinesForPr) return counts;
  const entries = rawLinesForPr.split('\n').filter(Boolean)
    .map(raw => ({ raw, parsed: parseRawQueueLine(raw) }))
    .filter((entry): entry is { raw: string; parsed: QueueLine } => entry.parsed !== null);
  if (!entries.length) return counts;
  let picked = entries[0]!;
  for (const entry of entries) {
    if (!isP0Line(picked.parsed) && isP0Line(entry.parsed)) picked = entry;
  }
  const hasReboard = Boolean(evaluated?.note.includes('reboard-wait:')) && !picked.parsed.note.includes('reboard-wait:');
  for (const entry of entries) {
    if (entry.parsed.note === picked.parsed.note || (hasReboard && entry.parsed.note.includes('reboard-wait:'))) {
      counts.set(entry.raw, (counts.get(entry.raw) ?? 0) + 1);
    }
  }
  return counts;
}

/** TRAIN-CULPRIT-REBOARD-POSTLAND-CORE: settle refused queue rows under the writer lock while preserving concurrent pushes (replacements or appends). */
function settleRefusedRows(
  queue: QueueStore,
  prs: readonly number[],
  canTake: () => boolean,
  rawBefore: ReadonlyMap<number, string> | undefined,
  queueBefore: readonly QueueLine[],
  byQueuePr: ReadonlyMap<number, QueueLine>,
): boolean {
  const uniquePrs = [...new Set(prs)];
  if (!uniquePrs.length) return true;
  if (queue.transact) {
    let allowed = false;
    const baseDrops = new Map<number, Map<string, number>>();
    for (const pr of uniquePrs) {
      if (rawBefore) {
        const counts = refusedDropCounts(rawBefore.get(pr), byQueuePr.get(pr));
        if (counts.size) baseDrops.set(pr, counts);
      } else {
        const line = byQueuePr.get(pr);
        if (line) baseDrops.set(pr, new Map([[`${pr}|${line.note}`, 1]]));
      }
    }
    const locked = queue.transact(before => {
      if (!canTake()) return undefined;
      allowed = true;
      if (!baseDrops.size) return undefined;
      const dropByPr = new Map([...baseDrops].map(([pr, counts]) => [pr, new Map(counts)]));
      const hasTrailingNewline = before.endsWith('\n');
      const body = hasTrailingNewline ? before.split('\n').slice(0, -1) : before.split('\n');
      let changed = false;
      const kept: string[] = [];
      for (const raw of body) {
        const parsed = parseRawQueueLine(raw);
        if (parsed && dropByPr.has(parsed.pr)) {
          const counts = dropByPr.get(parsed.pr)!;
          const left = counts.get(raw) ?? 0;
          if (left > 0) {
            counts.set(raw, left - 1);
            changed = true;
            continue;
          }
          if (!rawBefore) {
            const normalized = `${parsed.pr}|${parsed.note}`;
            const normLeft = counts.get(normalized) ?? 0;
            if (normLeft > 0) {
              counts.set(normalized, normLeft - 1);
              changed = true;
              continue;
            }
          }
        }
        kept.push(raw);
      }
      if (!changed) return undefined;
      return kept.length ? `${kept.join('\n')}${hasTrailingNewline ? '\n' : ''}` : '';
    });
    return locked && allowed;
  }
  const beforeNotes = new Map<number, string[]>();
  for (const pr of uniquePrs) {
    beforeNotes.set(pr, queueBefore.filter(line => line.pr === pr).map(line => line.note));
  }
  const unchanged = (pr: number): boolean => {
    if (rawBefore && queue.rawLines) {
      const prev = rawBefore.get(pr);
      return prev !== undefined && queue.rawLines().get(pr) === prev;
    }
    const prev = beforeNotes.get(pr);
    if (!prev?.length) return false;
    const now = queue.read().filter(line => line.pr === pr).map(line => line.note);
    return now.length === prev.length && now.every((note, i) => note === prev[i]);
  };
  const toDrop = uniquePrs.filter(unchanged);
  if (queue.settle) {
    if (!toDrop.length) return canTake();
    return queue.settle(toDrop, [], () => canTake() && toDrop.every(unchanged));
  }
  if (!canTake()) return false;
  if (toDrop.length) queue.take(toDrop);
  return true;
}

export interface ServeDeps {
  individual?: Omit<ReturnType<typeof import('./individual.js').individualLane>, 'unmeasured' | 'roomBeside' | 'beside'>
    & Partial<Pick<ReturnType<typeof import('./individual.js').individualLane>, 'unmeasured' | 'roomBeside' | 'beside'>>;
  publishDemand?(waiting: number, oldestWaitMinutes: number | null, at: number): void;
  boardingVerdicts?: BoardingVerdicts;
  currentPolicy?(): LandTrainPolicy;
  mainRatchet?: { pin(): Promise<number | undefined> };
  /** ONLY-ITS-OWN-ARE-MEASURED: why this PR is not the system's to land now ('' = it is). It is asked before the car takes a check. */
  notOurs?(car: Car, urgent?: readonly { pr: number; head: string }[]): string;
  /** LOOKS-AT-ITS-OWN: the hand line lands this PR, by its number alone. It takes no place in the look; it is seen again once the share reaches it. */
  outside?(pr: number, head: string | undefined, policy: LandTrainPolicy): boolean;
  /** ONLY-WHAT-CAN-BOARD: of these, the ones that no look can board now: held, a draft, or no longer open. They keep their line and its place. */
  cannotBoard?(prs: readonly number[]): ReadonlySet<number>;
  /** READ-HEAD-WAKES: DIRECTOR's reading and a clear review of this very head are on file now. */
  readNow?(car: Pick<Car, 'pr' | 'head'>): boolean;
  /** The heads as the shared snapshot has them, without git (WAKES-READ-WHAT-CHANGED). A PR that is not in it is read as before. */
  headsNow?(prs: readonly number[]): ReadonlyMap<number, string>;
  /** The PRs with a land hold in the book, without git. A held one is read when its hold is gone, and not before (its head being the same). */
  heldPrs?(): ReadonlySet<number>;
  /** LAND-RELEASE-MUST-FIRST: ordered PRs for the current release; throwing keeps the usual order and logs. */
  mustLandList?(): readonly number[] | null;
  urgentList?(): readonly { pr: number; head: string }[];
  urgentReady?(cars: readonly { pr: number; head: string }[], at: number, observed?: readonly number[]): void;
  /** Current release board version; a must-land list for another release does not apply. */
  currentRelease?(): string | null;
  queue: QueueStore;
  workers?(): number;
  departureLease?(): DepartureLease;
  /** Atomically exclude single-lane claims and publish the take. */
  claimTake?(cars: Car[], take: (cars: Car[]) => void): Car[];
  dropForRepair?(repair: import('./regate-repair.js').Repair): boolean | Promise<boolean>;
  resolve(prs: readonly number[]): Promise<{ cars: Car[]; skipped: { repair?: import('./regate-repair.js').Repair; pr: number; why: string; /** GitHub / git unreadable now — stays queued */ transient?: boolean;
    /** TRAIN-INTAKE-REVIEW-PARK: a review hold of this head (review FAIL · hold mark) — stays queued, parked until the admission lifts */
    hold?: { head: string };
    /** TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY: a named wait (e.g. 'receipt-regate') — stays queued, not struck, logged as a defer */
    wait?: string;
    /** ONLY-WHAT-CAN-BOARD: the check that a `receipt-regate` waits for. The PR takes no place in a look until it ends. */
    regate?: { head: string; jobKey: string } }[] }>;
  /** `hooks.onCarLeft` (TRAIN-CAR-LEFT-FREES-FILES): the run calls it once per car the moment that car has its outcome · optional. */
  runTrain(cars: readonly Car[], hooks?: { checking?(active: boolean, failed?: boolean): void; pickPolicy?: LandTrainPolicy; onCarLeft?(pr: number, outcome: CarOutcome): void; signal?: AbortSignal; beforeLand?(): boolean; /** a new worker waits for this one: land no further car, give them back */ retiring?(): boolean; drillAdmission?: DepartureLease }): Promise<TrainRunResult>;
  previousDrillTakeovers?(): ReadonlySet<string>;
  rememberDrillCase?(card: TrainAutopsyCard): Promise<void> | void;
  ledger(event: Record<string, unknown>): void;
  /** REVIEW-HOLD-PARK-DEDUPE: pr → `head|why` of the intake review holds the previous serve process left parked (lastIntakeHolds
   *  over the train ledger tail) — a restart re-reading the same hold on the same head writes `train.park-renew`, not `train.parked`. */
  recentHolds?(): ReadonlyMap<number, string>;
  /** Job-backed parks recovered from the train ledger at restart. */
  recentCheapParks?(): ReadonlyMap<number, { jobKey: string; head: string; why: string; until?: number }>;
  /** Timed holds recorded by a previous serve, reconciled with the durable queue at startup. */
  recentTimedParks?(): ReadonlyMap<number, TimedPark>;
  /** TRAIN-WAKES-WHILE-IT-PICKS: the PRs that stand aside for their check, each time the train has gone through them. */
  asides?(state: TrainAsides): void;
  /** TRAIN-PARKED-AGE-REASON-KPI: the parked cars as they are — age and reason first, written every wake and tick (live: parked-kpi.json). */
  parkedKpi?(state: TrainParkedKpi): void;
  wait(ms: number): Promise<void>;
  /** clock for park backoffs (sims) · live = Date.now */
  now?(): number;
  greenIntake?(busy: ReadonlySet<number>, parked: ReadonlyMap<number, string>): Promise<ReadonlySet<number> | undefined>;
  greenDeparture?(pr: number, head: string, at: number, leverage?: Car['leverage']): void;
  /** Stack release (code node): children whose base landed go to repair, then into the queue on a GREEN receipt. */
  stacks?(reservedPrs: ReadonlySet<number>): void;
  /** Needs-merge repair (the smart-merge graph): bring a parked car onto main. The new head returns through unpark (it needs a
   *  GREEN receipt — the smart-merge receipt over the old head's GREEN counts, see resolveCars). Absent = parked cars only wait. */
  repair?(car: { pr: number; head: string }): Promise<{ outcome: string; head?: string; detail?: string }>;
  /** LAND-TRAIN-BATCH-RESTORE: a stacked child rides without its parent only once the parent landed on main (true) · null/false/absent = not shown. */
  landed?(pr: number): boolean | null;
  /** Request review for a receipt-admitted car before it boards. The review ledger owns deduplication. */
  reviewAskAhead?(car: Car, now: Date): Promise<TrainReviewDispatch>;
  /** A settled review on this head brings parked cars forward and gives security cars boarding priority. */
  cheapPending?(key: string): boolean;
  reviewSettled?(pr: number, head: string): boolean | null;
  sameIdentity?(pr: number, oldHead: string, newHead: string): boolean;
  /** Optional stateRoot for independent DB-free watchdog-plane heartbeats. */
  stateRoot?: string;
  /** The train manager's last «measure again on other servers» (recheck.ts): cars held before it for a server's fault come due once. */
  recheckAsked?(): { at: number; hosts: readonly string[] } | null;
  /** Stop once nothing is in flight and this says so (tests · sims); live = never. */
  stop?(): boolean;
  /** LAND-NO-SPIN (b): the loop breaker (graphs/policies/land-no-spin.yaml loop_breaker) — a car sent back / skipped for the same
   *  cause N times in a row is parked with exponential backoff and ONE card goes to `card`. Absent = the old immediate requeue. */
  breaker?: LoopBreaker;
  /** The ONE loop card (owner · body · subject) — live = the land mail door. */
  card?(to: string, body: string, subject: string): void;
  /** Who gets the loop card (loop_breaker.card_owner). */
  loopOwner?(): string;
  /** Transfer check reservations to the successor. Merges and repairs retain intake until safe. */
  handoff?: {
    reserve(): TrainReservations;
    release(upgrade: { from: string; to: string }, reservations: TrainReservations): Promise<boolean>;
    /** TRAIN-DRAIN-RELEASE: while draining, what this retiring scheduler still holds (absent = the release snapshot holds). */
    update?(live: TrainReservations): void;
    intake(read?: BoardingVerdicts): void;
    composed(): void;
    /** Snapshot recovery data before a synchronous intake can block the worker. */
    scanStart?(back: readonly QueueLine[], repairing: readonly number[]): void;
    scanEnd?(): void;
    wake: Promise<void>;
  };
  /** At a tick or pick boundary, a pending upgrade retires this scheduler.
   * Without a managed handoff, the caller restarts after the drain. */
  upgrade?: { pending(): { from: string; to: string } | null; restart(extra?: Record<string, unknown>): void };
  /** RAIL-WAIT-TRAIN-MERGE-IDLE: the OP composition hold — non-null stops BOARDING NEW trains only. In-flight trains · lands · repairs ·
   *  the upgrade release/drain run on (their checks sit before it). Not `traffic.json.hold` (traffic-hold.sh · a different door). */
  compositionHold?(): { reason: string; until?: string } | null;
  /** TRAIN-SERVE-STALL-WATCHDOG: after the `train.serve-stall` row and the requeue · live (absent) = exit 75 (launchd KeepAlive restarts). */
  onStall?(row: Record<string, unknown>): void;
  /** TRAIN-STALE-PR-EVICT: once per tick (the port throttles) — old PRs refused for the same cause N× leave the queue → BRD disposition.
   *  `busy` = cars in flight / under repair (never evicted). Returns the evicted PRs · absent = the old retry loop. */
  staleEvict?(busy: ReadonlySet<number>): Promise<readonly number[]> | readonly number[];
  /** TRAIN-ENDED-PRS-LEAVE: the ones merged or closed elsewhere leave the queue and the ledger's waiting ones. Returns them. */
  endedPrs?(busy: ReadonlySet<number>): readonly number[];
}

/** LAND-NO-SPIN (b): one strike for car `pr` · past repeat_n a `train.loop-backoff` row · the ONE card at repeat_n. Returns the
 *  backoff deadline (epoch ms) or 0 when the car may go straight back. */
export function strikeLoop(deps: Pick<ServeDeps, 'breaker' | 'card' | 'loopOwner' | 'ledger'>, pr: number, why: string, now: number): number {
  if (!deps.breaker) return 0;
  const subject = `car:${pr}`;
  const s = deps.breaker.strike(subject, loopCause(why), now);
  if (!s.backoff) return 0;
  const owner = (() => { try { return deps.loopOwner?.() ?? 'TRAIN-MANAGER'; } catch { return 'TRAIN-MANAGER'; } })();
  const next = { owner, action: `fix the repeated cause, or leave it: ${why.slice(0, 120)}` };
  deps.ledger({ event: 'train.loop-backoff', pr, strikes: s.count, until: new Date(s.until).toISOString(), cause: loopCause(why), next });
  if (s.cardNow) {
    deps.ledger({ event: 'train.loop-card', pr, to: owner, strikes: s.count, cause: loopCause(why), next });
    try { deps.card?.(owner, `[land-train · loop] #${pr} — the same cause ${s.count}× in a row: ${why.slice(0, 200)} · backoff until ${new Date(s.until).toISOString()} · next: ${next.action}`, subject); } catch { /* the ledger row stays */ }
  }
  return s.until;
}

function departureDecision(deps: ServeDeps): DepartureLease | undefined {
  const decision = deps.departureLease?.();
  if (!decision) return;
  const { releaseDrill: _releaseDrill, pulseDrill: _pulseDrill, ...evidence } = decision;
  if (!decision.run) deps.ledger({ event: 'train.serve-fenced', ...evidence });
  else if (decision.drill_run_id) deps.ledger({ event: 'train.serve-authorized', ...evidence });
  return decision;
}

/** TRAIN-PASSED-OVER-GOES-FIRST: how often each queued head was put back for a file it shares with another car. Kept per queue, in this process:
 *  after a restart a PR starts again at nothing, three picks. */
const passedOver = new WeakMap<object, Map<number, { head: string; n: number }>>();
const FOR_A_FILE = new Set(['overlap', 'busy-files', 'waits-its-turn']);

/** TRAIN-WAKES-WHILE-IT-PICKS: how many woken PRs boarded since the last one that was not. */
const wokenRun = new WeakMap<object, number>();
type OneRead = Awaited<ReturnType<ServeDeps['resolve']>>;
/** Reads of one PR each. A read that takes longer than its look is not started again while it runs (a hung device is not spawned on every pick).
 *  A-LATE-ANSWER-IS-KEPT (12-25 12:15 to 13:49 KST: 138 reads passed the 30 s of their look on the busy HQ; each answered a little later, the answer
 *  was thrown away, and the next look asked the same head from the start): the answer waits here for the next look of that PR. It is used once, for the
 *  same head, and not when it is older than the rest of a failed read. What boards is checked again before it lands, as every car is. */
class SingleReads {
  private readonly kept = new Map<number, { read: Promise<OneRead>; started: number; head?: string; answered?: number }>();
  /** How many run now; one that has answered takes nobody's place. */
  get size(): number { return [...this.kept.values()].filter(r => r.answered === undefined).length; }
  has(pr: number): boolean { return this.kept.has(pr); }
  answered(pr: number): boolean { return this.kept.get(pr)?.answered !== undefined; }
  get oldest(): number { return Math.min(...[...this.kept.values()].filter(r => r.answered === undefined).map(r => r.started)); }
  take(pr: number, head: string | undefined, keepMs: number, ask: () => Promise<OneRead>, wallMs: number, late: string): Promise<OneRead> {
    for (const [n, r] of this.kept) if (r.answered !== undefined && (Date.now() - r.answered >= keepMs || (n === pr && r.head !== head))) this.kept.delete(n);
    let one = this.kept.get(pr);
    if (!one) {
      const mine: NonNullable<ReturnType<typeof this.kept.get>> = one = { read: Promise.resolve().then(ask), started: Date.now(), ...(head ? { head } : {}) };
      this.kept.set(pr, mine);
      const gone = (): void => { if (this.kept.get(pr) === mine) this.kept.delete(pr); };
      // «could not be read» is no answer to keep: the PR is asked again after its rest
      void mine.read.then(r => { if (r.cars.some(c => c.pr === pr) || r.skipped.some(s => s.pr === pr && !s.transient)) mine.answered = Date.now(); else gone(); }, gone);
    }
    const mine = one;
    let timer: ReturnType<typeof setTimeout> | undefined, here = true;
    return Promise.race([mine.read.then(r => {
        if (here && this.kept.get(pr) === mine) this.kept.delete(pr);
        if (here && mine.head !== head) throw new Error('the head moved while it was read');
        return r;
      }),
      // the look goes on without a read that takes too long; the read itself runs to its end
      new Promise<never>((_, reject) => { timer = setTimeout(() => { here = false; reject(new Error(late)); }, wallMs); })]).finally(() => clearTimeout(timer));
  }
}
const singleReads = new WeakMap<object, SingleReads>();
/** One book for the pick and the waking: a PR that a waking gave back to the line unread finds its answer at the pick. */
const readsOf = (queue: object): SingleReads => { const reads = singleReads.get(queue) ?? new SingleReads(); singleReads.set(queue, reads); return reads; };
const headNow = (deps: Pick<ServeDeps, 'headsNow'>, pr: number): string | undefined => { try { return deps.headsNow?.([pr])?.get(pr); } catch { return undefined; } };
/** FEW-UNREAD-AT-ONCE (12-25 06:40: 24 to 47 PRs that nobody could read took 20 of the 24 places of every look; each was read in a process of its own, all at
 *  once, so all passed the 30 s and were read again a minute later. One train left in 50 minutes). */
/** A hold that only a new head ends. */
const NEEDS_A_HEAD = /^review fail by |^goal-floor-miss|^merge conflict with main|this head to the repair lane/;
const SINGLE_READS = 4; // not-policy: how many processes read one PR each at the same time
const unknownTried = new WeakMap<object, Map<number, number>>();
const isUnknownRead = (l: { note: string }): boolean => l.note.includes('expired; read unknown');
/** The look with at most a few unread PRs in it, those that failed longest ago first; one that failed a moment ago rests. */
function fewUnread<T extends { pr: number; note: string }>(lines: readonly T[], places: number, running: Pick<SingleReads, 'has' | 'size' | 'answered'> | undefined, tried: ReadonlyMap<number, number>, now: number, restMs: number): T[] {
  const rested = lines.filter(l => isUnknownRead(l) && (running?.answered(l.pr) || now - (tried.get(l.pr) ?? -Infinity) >= restMs));
  const chosen = [...rested.filter(l => running?.has(l.pr)), // another look asked for it: this one takes the same answer
    ...rested.filter(l => !running?.has(l.pr)).sort((a, b) => (tried.get(a.pr) ?? 0) - (tried.get(b.pr) ?? 0)).slice(0, Math.max(0, SINGLE_READS - (running?.size ?? 0)))].slice(0, Math.min(SINGLE_READS, places));
  const ready = lines.filter(l => !isUnknownRead(l)).slice(0, places - chosen.length), kept = new Set<T>([...chosen, ...ready]);
  return lines.filter(l => kept.has(l));
}
/** The woken ones first, and after `inARow` of them one of the others, so that a steady stream of woken ones starves nobody. */
export function wokenFirst<T>(woken: readonly T[], others: readonly T[], inARow: number, run = 0): T[] {
  const out: T[] = [], rest = [...others];
  for (const one of woken) {
    if (run >= inARow && rest.length) { out.push(rest.shift()!); run = 0; }
    out.push(one); run++;
  }
  return [...out, ...rest];
}

/** FRESH-GREEN-FIRST (12-24 12:07: of the 24 PRs at the head of the queue 22 conflicted with main, GREEN for 27 h at the median; of the last 40 none did).
 *  The line carries when the check of its head ended (`green=`), however often it is queued again. So many of the newest go first, then one of the
 *  oldest, and so on. A line without the time counts as old. The order of the file decides among those.
 *  `run` = how many of the newest boarded since one of the oldest did. A stacked PR brings the parents it rides behind. */
export const greenMark = (at: number): string => Number.isFinite(at) ? ` green=${new Date(at).toISOString().slice(0, 16)}Z` : '';
const greenAt = (note: string): number | undefined => { const at = Date.parse(/(?:^|\s)green=(\d{4}-\d\d-\d\dT\d\d:\d\dZ)(?=\s|$)/u.exec(note)?.[1] ?? ''); return Number.isFinite(at) ? at : undefined; };
const headOf = (note: string): string | undefined => /(?:^|\s)head=([0-9a-f]{12,40})(?=\s|$)/u.exec(note)?.[1];
const sameHead = (note: string, head: string): boolean => { const h = headOf(note); return !!h && head.startsWith(h); };
const freshRun = new WeakMap<object, number>();
export function freshFirst<T extends QueueLine>(lines: readonly T[], inARow: number, parentOf: ReadonlyMap<number, number | null | undefined>, run = 0): { order: T[]; old: Set<number> } {
  const byPr = new Map(lines.map(l => [l.pr, l])), out = new Set<T>(), known = lines.flatMap(l => { const at = greenAt(l.note); return at === undefined ? [] : [{ l, at }]; }).sort((a, b) => a.at - b.at).map(x => x.l);
  const newest = [...known].reverse(), oldest = [...lines.filter(l => !known.includes(l)), ...known], old = new Set<number>();
  const next = (from: T[]): T | undefined => { while (from.length) { const l = from.shift()!; if (!out.has(l)) return l; } return undefined; };
  while (out.size < lines.length) {
    const chain: T[] = [], turn = run >= inARow; run = turn ? 0 : run + 1;
    for (let l = (turn ? undefined : next(newest)) ?? next(oldest); l && !out.has(l) && !chain.includes(l);) { chain.push(l); const parent = parentOf.get(l.pr); l = parent == null ? undefined : byPr.get(parent); }
    for (const l of chain.reverse()) { out.add(l); if (turn) old.add(l.pr); }
  }
  return { order: [...out], old };
}

/** HAND-LINE-WAITS-SHOW (12-29 05:16 to 05:42: the train found nothing to board in 35 of 85 looks while 46 PRs that merged cleanly stood in this queue as the
 *  hand line's, some since 12-26, and no row said so). One row when who waits changed, and at least every ten minutes while anybody does. */
const theirsNoted = new WeakMap<object, { key: string; at: number }>();
const THEIRS_AGAIN_MS = 600_000; // not-policy: how often an unchanged list is written again
function noteTheirs(deps: Pick<ServeDeps, 'queue' | 'ledger'>, lines: readonly QueueLine[], now: number): void {
  const prs = lines.map(l => l.pr).sort((a, b) => a - b), key = prs.join(), last = theirsNoted.get(deps.queue);
  if (last?.key === key && (!prs.length || now - last.at < THEIRS_AGAIN_MS) || (!last && !prs.length)) return;
  theirsNoted.set(deps.queue, { key, at: now });
  const greens = lines.map(l => greenAt(l.note)).filter((at): at is number => at !== undefined);
  deps.ledger({ event: 'train.hand-line-waits', count: prs.length, waiting: prs, ...(greens.length ? { oldestGreen: new Date(Math.min(...greens)).toISOString() } : {}) });
}

/**
 * One pick: read the queue head window, resolve the cars not in flight, compose a train whose files are disjoint from every train
 * in flight, take exactly those lines from the queue. Skipped PRs (closed · draft · no same-head GREEN receipt · conflict markers)
 * leave the queue with a ledger line — the lane re-appends them after a new pregate.
 */
export async function pickTrain(deps: ServeDeps, policy: LandTrainPolicy, busyFiles: ReadonlySet<string>, busyPrs: ReadonlySet<number>,
  onHold?: (s: { pr: number; why: string; head: string; jobKey?: string }) => void,
  onTake?: (lines: readonly QueueLine[]) => void,
  beforeTake?: () => boolean, retainBoarded = false, peers: ReadonlyMap<number, Car> = new Map(), choose?: (free: Car[]) => Car[],
  /** The PRs of the windows before this one that wait for their files and go first: what stands behind them does not board either. */
  owedBefore: readonly Car[] = [],
  /** PRs whose check has just ended (TRAIN-WAKES-WHILE-IT-PICKS) */
  woken: ReadonlySet<number> = new Set(),
  /** The cars that have no check for today's main; asked for one, they are set aside already (MEASURED-BEFORE-IT-BOARDS) */
  measured?: (free: Car[]) => ReadonlySet<number>): Promise<Car[]> {
  const canTake = () => beforeTake ? beforeTake() : departureDecision(deps)?.run !== false;
  const t = deps.now?.() ?? Date.now();
  // A PR in loop backoff or parked in the repair lane waits out of the window so unrelated cars can board.
  const pin = await deps.mainRatchet?.pin();
  let mustPrs: readonly number[] = [];
  try {
    mustPrs = deps.mustLandList?.() ?? [];
  } catch (error) {
    deps.ledger({ event: 'train.must-land-unreadable', error: String(error).slice(0, 200) });
  }
  const mustRank = new Map<number, number>();
  mustPrs.forEach((pr, idx) => { if (!mustRank.has(pr)) mustRank.set(pr, idx); });
  const urgent = policy.urgentFirst?.on && policy.systemSharePct > 0 ? deps.urgentList?.() ?? [] : [];
  const urgentRank = new Map(urgent.map((row, i) => [row.pr, { head: row.head, rank: i }]));
  const urgentHead = (pr: number, head?: string) => { const row = urgentRank.get(pr); return !!row && (!head || row.head.startsWith(head)); };
  const rawBefore = deps.queue.rawLines?.();
  const queueBefore = deps.queue.read();
  const eligible = queueBefore.filter((q) => !busyPrs.has(q.pr) && !isRepairParkedNote(q.note, t) && !deps.breaker?.blockedUntil(`car:${q.pr}`, t));
  let theirs: QueueLine[] = [];
  if (deps.outside && onHold && !retainBoarded) { // LOOKS-AT-ITS-OWN (12-24: of 24 PRs in a look up to 13 were the hand line's)
    const own = eligible.filter(l => { if ((mustRank.has(l.pr) && policy.systemSharePct > 0) || urgentHead(l.pr, headOf(l.note))) return true; try { return !deps.outside!(l.pr, headOf(l.note), policy); } catch { return true; } });
    const mine = new Set(own); theirs = eligible.filter(l => !mine.has(l));
    eligible.splice(0, eligible.length, ...own);
  }
  // ONLY-WHAT-CAN-BOARD (12-24 14:32: of 420 lines 121 were of ended PRs and 38 held; a look has 24 places).
  if (deps.cannotBoard && onHold && !retainBoarded) {
    let not: ReadonlySet<number> = new Set(); try { not = deps.cannotBoard([...eligible, ...theirs].map(l => l.pr)); } catch { /* each is read in its turn, as before */ }
    if (not.size) { eligible.splice(0, eligible.length, ...eligible.filter(l => !not.has(l.pr))); theirs = theirs.filter(l => !not.has(l.pr)); }
  }
  if (deps.outside && onHold && !retainBoarded) noteTheirs(deps, theirs, t);
  const byQueuePr = new Map(eligible.map((line) => [line.pr, line]));
  const parentOf = new Map(eligible.map((line) => [line.pr, stackParentOf(line.note)]));
  const p0 = new Set<number>();
  const priorityLines: QueueLine[] = [];
  const pushWithParents = (line: QueueLine): void => {
    const chain: QueueLine[] = [];
    for (let next: QueueLine | undefined = line; next && !p0.has(next.pr);) {
      p0.add(next.pr);
      chain.push(next);
      const parent = parentOf.get(next.pr);
      next = parent == null ? undefined : byQueuePr.get(parent);
    }
    priorityLines.push(...chain.reverse());
  };
  for (const row of urgent) {
    const line = byQueuePr.get(row.pr);
    if (line && urgentHead(line.pr, headOf(line.note))) pushWithParents(line);
  }
  if (pin !== undefined) {
    const pinLine = byQueuePr.get(pin);
    if (pinLine) pushWithParents(pinLine);
  }
  for (const pr of mustPrs) {
    const line = byQueuePr.get(pr);
    if (line) pushWithParents(line);
  }
  for (const line of eligible.filter(isP0Line)) {
    // A p0 child gives its queued ancestors the same priority and must follow them into the window.
    pushWithParents(line);
  }
  const stood = eligible.filter((line) => !p0.has(line.pr)), fresh = policy.train.freshFirst ? freshFirst(stood, policy.train.freshFirst, parentOf, freshRun.get(deps.queue)) : undefined, plain = fresh?.order ?? stood, turns = policy.train.wokenInARow;
  const tried = unknownTried.get(deps.queue) ?? new Map<number, number>(); unknownTried.set(deps.queue, tried);
  const window = fewUnread([...priorityLines, ...(turns === undefined ? plain
    : wokenFirst(plain.filter(l => woken.has(l.pr)), plain.filter(l => !woken.has(l.pr)), turns, wokenRun.get(deps.queue) ?? 0))], policy.intake.window, readsOf(deps.queue), tried, t, policy.intake.holdBackoffSec * 1000);
  if (!window.length) {
    deps.ledger({ event: 'train.leverage-refused', reason: 'empty-window' });
    return [];
  }
  const reads = readsOf(deps.queue);
  const read = (async () => {
    if (window.length === 1 && !isUnknownRead(window[0]!)) return [await deps.resolve([window[0]!.pr])];
    const readGroup = async (group: typeof window) => {
    const parts: Awaited<ReturnType<ServeDeps['resolve']>>[] = [];
    for (const { pr } of group) {
      if (parts.some(part => part.cars.some(car => car.pr === pr) || part.skipped.some(skip => skip.pr === pr))) continue;
      const part = await (async () => {
      try {
        // Each PR has its own bounded read, so a hung intake cannot stall unrelated cars.
        const result = await reads.take(pr, headNow(deps, pr), policy.intake.holdBackoffSec * 1000, () => deps.resolve([pr]),
          Math.max(10, Math.min(30_000, (policy.intake.stallSec || 60) * 500)), 'intake read timed out');
        if (!result.cars.some(c => c.pr === pr) && !result.skipped.some(s => s.pr === pr)) throw new Error('resolver returned no result for PR');
        // PARKED-BY-ITS-PARENT-RESTS (12-26: two PRs stacked on a blocked one were read alone 108 times in an hour, 5 s of CPU each, for the same answer): the parent
        // has to board first, so the child rests as after a failed read.
        if (result.skipped.some(s => s.pr === pr && s.wait === 'stacked-base')) tried.set(pr, deps.now?.() ?? Date.now()); else tried.delete(pr);
        return result;
      } catch (error) {
        tried.set(pr, deps.now?.() ?? Date.now());
        deps.ledger({ event: 'train.intake-unreadable', pr, error: String(error).slice(0, 300) });
        return { cars: [], skipped: [{ pr, why: 'intake read unknown', transient: true }] };
      }
      })();
      parts.push(part);
    }
    return parts;
    };
    const groups = await Promise.all([
      ...window.filter(isUnknownRead).map(line => readGroup([line])),
      readGroup(window.filter(line => !isUnknownRead(line))),
    ]);
    return groups.flat();
  })();
  // A draining worker leaves all reads without taking anything from the queue.
  const parts = deps.handoff ? await Promise.race([read, deps.handoff.wake.then(() => null)]) : await read;
  if (!parts) {
    read.catch(() => undefined);
    deps.ledger({ event: 'train.drain-left-read', at_pick: true, prs: window.map(q => q.pr) });
    return [];
  }
  const result = { cars: parts.flatMap(p => p.cars), skipped: parts.flatMap(p => p.skipped) };
  for (const skip of result.skipped) if (skip.repair && await deps.dropForRepair?.(skip.repair)) {
    skip.wait = 'dropped-for-repair';
    deps.breaker?.clear(`car:${skip.pr}`);
  }
  const resolved = { cars: result.cars.map(car => {
    const missionCell = byQueuePr.get(car.pr)?.note.match(/\bmission-harvest ([A-Za-z0-9_-]+)/u)?.[1];
    return missionCell ? { ...car, missionCell } : car;
  }), skipped: [...result.skipped] };
  // Check the resolved head, including retries with no head token and stale lines left by a crash.
  const verdict = () => {
    try { return deps.boardingVerdicts?.(); }
    catch (error) {
      deps.ledger({ event: 'train.verdict-unreadable', error: String(error).slice(0, 200) });
      return null; // defer the pick, leave the queue intact
    }
  };
  const blocked = verdict();
  if (blocked === null) return [];
  const identity = (car: Car) => boardingIdentity(car.head, byQueuePr.get(car.pr)?.note);
  if (blocked) {
    resolved.cars = resolved.cars.filter(car => {
      const why = blocked(car.pr, identity(car));
      if (!why) return true;
      resolved.skipped.push({ pr: car.pr, why: `${why} @${car.head}` });
      return false;
    });
  }
  if (deps.reviewAskAhead) {
    for (const car of resolved.cars) {
      if (!car.reviewRequired) continue;
      const { state } = await deps.reviewAskAhead(car, new Date(t));
      deps.ledger({ event: 'train.review-ask-ahead', pr: car.pr, head: car.head, state });
    }
  }
  const byPr = new Map(resolved.cars.map((car) => [car.pr, car]));
  const cars = window.flatMap(({ pr }) => {
    const car = byPr.get(pr);
    const parent = parentOf.get(pr);
    return car ? [parent ? { ...car, stackParent: parent } : car] : [];
  });
  for (const car of cars) if (urgentRank.has(car.pr) && urgentRank.get(car.pr)!.head !== car.head && car.pr !== pin && !mustRank.has(car.pr) && !isP0Line(byQueuePr.get(car.pr)!)) p0.delete(car.pr);
  const skipped = resolved.skipped;
  // A definitive skip (closed · draft · base · no receipt · conflict markers) leaves the queue; a transient one (GitHub or git
  // unreadable right now) stays queued for the next pick.
  // TRAIN-INTAKE-REVIEW-PARK (12-06 P0): a review hold (a review FAIL · an explicit hold mark) can lift WITHOUT a new head — a
  // CROWN/OP or delegated waiver row, a reader fix, a policy change. It stays in the queue file (survives a train restart) and is
  // parked in memory (out of the window, re-read every hold backoff by unpark) — never dropped like closed · draft · no receipt.
  const holds = onHold ? skipped.filter((s) => !s.transient && s.hold) : [];
  for (const s of holds) onHold!({ pr: s.pr, why: s.why, head: s.hold!.head });
  if (onHold && !retainBoarded) for (const s of skipped) if (s.regate) onHold({ pr: s.pr, why: s.why, ...s.regate });
  const reboarding = new Set(window.filter(q => q.note.includes('reboard-wait:')).map(q => q.pr));
  const gone = skipped.filter((s) => !s.transient && !s.wait && !(onHold && s.hold) && !(reboarding.has(s.pr) && s.why.startsWith('no same-head GREEN receipt')));
  if (gone.length) {
    // A concurrent push can replace or append a queue row while resolve runs.
    // Settle under the writer lock and drop only the pre-resolve refused row(s).
    if (!settleRefusedRows(deps.queue, gone.map(s => s.pr), canTake, rawBefore, queueBefore, byQueuePr)) return [];
  }
  for (const s of gone) deps.breaker?.clear(`car:${s.pr}`);
  // TRAIN-INFRA-OUTAGE-NOT-PR-STRIKE: many transient reads failing with nothing readable = one outage (no PR strike · no card);
  // the first readable pick after it releases the cars a transient-read backoff still holds.
  const transientSkips = skipped.filter((s) => s.transient);
  if (isInfraOutage(transientSkips.map((s) => s.pr), cars.length, policy.verify?.outageMinPrs)) {
    noteOutage(deps, transientSkips.map((s) => s.pr), transientSkips[0]?.why ?? '', t, 'intake');
  } else {
    if (cars.length) releaseAfterOutage(deps, deps.queue.read().map((q) => q.pr), t);
    for (const s of transientSkips) strikeLoop(deps, s.pr, `intake-skip: ${s.why}`, t);
  }
  // a stacked child carries its parent's changes: it rides with its parent (same train · composeTrain keeps the order) or after the
  // parent landed — never while the parent is in another train in flight or parked, never ahead of it
  const exclusions = new Map<number, (typeof skipped)[number] & {
    kind?: 'defer'; reason?: string; with?: number[]; pushedBack?: boolean;
  }>(skipped.map((skip) => [skip.pr, skip.wait ? { pr: skip.pr, kind: 'defer', reason: skip.wait, why: skip.why } : skip]));
  // TRAIN-BOARD-REVIEW-GATE-FIRST (0.4.13 P0 · 12-12 13:17Z~14:34Z: 6 trains · 3 landed 0 · 19 cars sent back — every PR needs a
  // clearing review since the absence delegation expired, the cars boarded on admission lane 'review' while their review ran, the
  // bundle check (ratchet · tsc · isolation on 3 hosts) went green and only then the land verify read «review fail on this head»;
  // #45744 landed 14:05:33Z with its review still running — FAIL at 14:06:14Z). The intake's own admission (reviewAdmission via
  // resolve: lane 'review' = review required · no clearing review) decides here, before a car takes a check: it parks like a review
  // hold (stays queued · one `train.parked`, then `train.park-renew` · the settled-review readback unparks it early) and the review
  // asked ahead above runs meanwhile. A FAIL never gets this far (resolve already holds it). Policy off = the old race.
  const reviewWait = new Set<number>();
  if (policy.intake.boardReviewClearedOnly) {
    for (const car of cars) {
      if (!car.reviewRequired || car.reviewCleared) continue;
      const why = `review pending before boarding: ${car.boarding && 'reviewWhy' in car.boarding && car.boarding.reviewWhy ? car.boarding.reviewWhy : 'no clearing review on this head'}`;
      reviewWait.add(car.pr);
      if (onHold) onHold({ pr: car.pr, why, head: car.head });
      // FAIL-STRUCT-4AC7E14C3E1DB9224873-637: both shapes carry the named reason. The kindless hold shape folded to the
      // event-name fallback code in the refusal readers and its pile was promoted as «unclassified refusal
      // train.intake-skip» (46×/38PR · blocker «review pending before boarding: release-cut» · 12-22) — one omission
      // reason per cause, like every other exclusion path (TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY).
      exclusions.set(car.pr, { pr: car.pr, kind: 'defer', reason: 'review-wait', why, ...(onHold ? { hold: { head: car.head } } : {}) });
    }
  }
  // LAND-OVERLAP-ASKS-ONCE: candidates × cars in flight, each from the whole tree, stopped the serve for minutes. Asked ahead one by
  // one; the filter below is unchanged. A car that departs or leaves meanwhile is seen before the last question.
  if (busyFiles.size) await answerAhead(cars.filter(c => c.files && c.repo && !reviewWait.has(c.pr)
    && landOverlap({ files: c.files }, { files: [...busyFiles] }).verdict === 'disjoint').map(c => ({ files: c.files!, head: c.head, git: gitAt(c.repo!) })),
  () => [...peers.values()].filter(p => p.files).map(p => ({ files: p.files!, head: p.head })));
  // ONLY-ITS-OWN-ARE-MEASURED (12-24: of six PRs the system found GREEN, three were the hand line's; it measured them for ten minutes each and could
  // not land one). The door that refuses them after the check is asked before it. A PR it cannot read goes on: the check's own door asks again.
  const others = new Map<number, string>();
  if (onHold && !retainBoarded) for (const car of cars) {
    if (reviewWait.has(car.pr)) continue;
    let why = ''; try { why = deps.notOurs?.(car, urgent) ?? ''; } catch { /* asked again after the check */ }
    if (why.startsWith('proof only:')) {
      const dropped = await deps.dropForRepair?.({ pr: car.pr, head: car.head, cls: why, core: [why] });
      others.set(car.pr, why);
      if (!dropped) onHold({ pr: car.pr, why, head: car.head });
      exclusions.set(car.pr, { pr: car.pr, kind: 'defer', reason: 'dropped-for-repair', why });
      continue;
    }
    if (!judgedWhy(why)) continue;
    others.set(car.pr, why); onHold({ pr: car.pr, why, head: car.head });
    exclusions.set(car.pr, { pr: car.pr, kind: 'defer', reason: 'not-ours', why });
  }
  const boardable = cars.filter((car) => {
    if (reviewWait.has(car.pr) || others.has(car.pr)) return false;
    const seen = !busyFiles.size || !car.files || !car.repo ? [] : [...peers.values()].filter(peer => peer.files).map(peer => ({ pr: peer.pr,
      is: landOverlap({ files: car.files!, head: car.head }, { files: peer.files!, head: peer.head }, gitAt(car.repo!)) })).filter(p => p.is.verdict !== 'disjoint');
    const reason = car.files === null ? 'files-unknown'
      : seen.length || (busyFiles.size && landOverlap({ files: car.files }, { files: [...busyFiles] }).verdict !== 'disjoint') ? 'busy-files' : null;
    if (!reason) return true;
    // 12-24 08:38: one PR in flight emptied eight windows, and no row named it or said that its imports could not be read.
    exclusions.set(car.pr, { pr: car.pr, kind: 'defer', reason, ...(seen.length ? { with: seen.map(p => p.pr) } : {}),
      why: reason === 'files-unknown' ? 'changed files unavailable' : seen.length && seen.every(p => onlyUnread(p.is)) ? 'overlap with an in-flight train could not be read' : 'files overlap an in-flight train' });
    return false;
  });
  // TRAIN-PASSED-OVER-GOES-FIRST: a PR whose files are in flight keeps them after enough picks: nobody who shares one boards before it.
  const counts = passedOver.get(deps.queue) ?? new Map<number, { head: string; n: number }>(); passedOver.set(deps.queue, counts);
  const place = new Map(deps.queue.read().map((q, i) => [q.pr, i])); for (const pr of counts.keys()) if (policy.train.passedOverMax === undefined || (!place.has(pr) && !busyPrs.has(pr))) counts.delete(pr);
  const passes = (car: Car): number => { const c = counts.get(car.pr); return c?.head === car.head ? c.n : 0; };
  const top = (car: Car): boolean => p0.has(car.pr) || car.leverage?.p0 === true;
  /** Put back more often first; as often, the one that stands earlier in the queue. */
  const before = (a: Car, b: Car): number => passes(b) - passes(a) || (place.get(a.pr) ?? 0) - (place.get(b.pr) ?? 0);
  const first = (car: Car): boolean => policy.train.passedOverMax !== undefined && passes(car) >= policy.train.passedOverMax;
  const countPasses = (boarded: ReadonlySet<number>) => { for (const car of cars) {
    if (boarded.has(car.pr)) counts.delete(car.pr);
    else if (FOR_A_FILE.has(exclusions.get(car.pr)?.reason ?? '')) counts.set(car.pr, { head: car.head, n: passes(car) + 1 });
  } };
  const owed = [...owedBefore, ...cars.filter(car => exclusions.get(car.pr)?.reason === 'busy-files' && first(car))].sort(before);
  const turn = (car: Car): boolean => {
    if (top(car) || !car.files) return true;
    const ahead = owed.find(o => before(o, car) < 0 && landOverlap({ files: car.files!, head: car.head }, { files: o.files!, head: o.head }, car.repo ? gitAt(car.repo) : undefined).verdict !== 'disjoint');
    if (ahead) exclusions.set(car.pr, { pr: car.pr, kind: 'defer', reason: 'waits-its-turn', why: `#${ahead.pr} shares a file and was put back ${passes(ahead)} times: it goes first`, with: [ahead.pr] });
    return !ahead;
  };
  // a parent counts only if it can board this pick itself (in the window AND boardable) — else only a landed parent lets the child go;
  // walked to a fixpoint so a chain whose root cannot board holds all of it
  let free = owed.length ? boardable.filter(turn) : boardable;
  for (let changed = true; changed;) {
    const here = new Set(free.map((c) => c.pr));
    const next = free.filter((car) => {
      const parent = car.stackParent;
      if (parent === undefined || (!busyPrs.has(parent) && (here.has(parent) || deps.landed?.(parent) === true))) return true;
      exclusions.set(car.pr, { pr: car.pr, kind: 'defer', reason: 'stack-wait', why: `waiting for stack parent #${parent}`, with: [parent] });
      return false;
    });
    changed = next.length !== free.length; free = next;
  }
  if (policy.urgentFirst?.on && urgent.length && !free.length && eligible.length > window.length)
    deps.urgentReady?.(cars.filter(car => urgentRank.get(car.pr)?.head === car.head), t, window.map(q => q.pr));
  // Nothing of this window can board now (files in flight · unreadable reads · holds): the cars behind it get the slot, not an idle lane.
  if (!free.length && eligible.length > window.length) {
    const waiting = window.map(q => q.pr); countPasses(new Set());
    deps.ledger({ event: 'train.window-next', skipped: waiting.map(pr => exclusions.get(pr) ?? { pr, kind: 'defer', reason: 'resolution-missing' }) });
    return pickTrain(deps, policy, busyFiles, new Set([...busyPrs, ...waiting]), onHold, onTake, beforeTake, retainBoarded, peers, choose, owed, woken, measured);
  }
  const pushedBack = new Set<number>();
  if (deps.reviewSettled) {
    // Keep plain cars in their slots and preserve queue order for in-window stack members.
    const freePrs = new Set(free.map((car) => car.pr));
    const stacked = new Set<number>();
    for (const car of free) {
      if (car.stackParent !== undefined && freePrs.has(car.stackParent)) {
        stacked.add(car.pr);
        stacked.add(car.stackParent);
      }
    }
    for (const priority of [true, false]) {
      const slots: number[] = [];
      const settled: Car[] = [];
      const waiting: Car[] = [];
      const originalSlots = new Map<number, number>();
      for (const [index, car] of free.entries()) {
        if (p0.has(car.pr) !== priority || stacked.has(car.pr) || mustRank.has(car.pr) || (!car.reviewRequired && !car.reviewCleared)) continue;
        slots.push(index);
        originalSlots.set(car.pr, index);
        let ready = false;
        try { ready = deps.reviewSettled(car.pr, car.head) === true; } catch { /* keep the car in the waiting group */ }
        (ready ? settled : waiting).push(car);
      }
      const ordered = [...settled, ...waiting];
      slots.forEach((slot, index) => {
        const car = ordered[index]!;
        if (slot > originalSlots.get(car.pr)!) pushedBack.add(car.pr);
        free[slot] = car;
      });
    }
  }
  if (pin !== undefined || mustRank.size > 0 || urgentRank.size > 0 || free.some(c => c.leverage)) {
    // Stable ties keep reviewed-first order. A high-value child brings its ancestors with it.
    for (const car of free) {
      if (car.leverage && p0.has(car.pr)) car.leverage = { ...car.leverage, p0: true };
    }
    const tier = (c: Car) => urgentRank.get(c.pr)?.head === c.head ? 4 : c.pr === pin ? 3 : mustRank.has(c.pr) ? 2 : Number(p0.has(c.pr) || c.leverage?.p0 === true);
    const pending = new Map(free.map(c => [c.pr, c]));
    const ordered: Car[] = [];
    const board = (car: Car) => {
      if (!pending.delete(car.pr)) return;
      const parent = car.stackParent && pending.get(car.stackParent);
      if (parent) board(parent);
      ordered.push(car);
    };
    free.sort((a, b) => {
      const td = tier(b) - tier(a);
      if (td) return td;
      if (tier(a) === 4) return urgentRank.get(a.pr)!.rank - urgentRank.get(b.pr)!.rank;
      if (mustRank.has(a.pr) && mustRank.has(b.pr)) return mustRank.get(a.pr)! - mustRank.get(b.pr)!;
      return (b.leverage?.score ?? 0) - (a.leverage?.score ?? 0);
    }).forEach(board);
    free = ordered;
  }
  if (free.some(first)) {
    // Honor passed-over fairness within P0 without moving operator priorities or stack members.
    const tied = new Set(free.flatMap(car => car.stackParent === undefined ? [] : [car.pr, car.stackParent]));
    const slots = free.flatMap((car, index) => top(car) && car.pr !== pin && !mustRank.has(car.pr) &&
      urgentRank.get(car.pr)?.head !== car.head && !tied.has(car.pr) ? [index] : []);
    const p0Cars = slots.map(index => free[index]!);
    [...p0Cars.filter(first).sort(before), ...p0Cars.filter(car => !first(car))].forEach((car, i) => { free[slots[i]!] = car; });
    const ahead: Car[] = [], byFree = new Map(free.map(car => [car.pr, car]));
    // a stacked child brings the parents it rides behind
    const lead = (car: Car): void => {
      if (top(car) || ahead.includes(car)) return;
      const parent = car.stackParent === undefined ? undefined : byFree.get(car.stackParent); if (parent) lead(parent);
      ahead.push(car);
    };
    free.filter(first).sort(before).forEach(lead);
    free = [...free.filter(top), ...ahead, ...free.filter(car => !top(car) && !ahead.includes(car))];
  }
  // Freshness selects the window; leverage orders cars inside it.
  if (turns !== undefined && !free.some(car => car.leverage) && free.some(car => woken.has(car.pr))) {
    // The check of a woken PR is fresh now and grows old while it stands: it boards next, and every so often the PR that waits longest does.
    const byFree = new Map(free.map(car => [car.pr, car])), plainCars = free.filter(car => !top(car));
    const rest = plainCars.filter(car => !woken.has(car.pr));
    const oldest = rest.filter(car => !first(car)).sort((a, b) => (place.get(a.pr) ?? 0) - (place.get(b.pr) ?? 0));
    const fair = [...rest.filter(first), ...oldest], mixed: Car[] = [];
    const put = (car: Car): void => { // a stacked child brings the parents it rides behind
      if (top(car) || mixed.includes(car)) return;
      const parent = car.stackParent === undefined ? undefined : byFree.get(car.stackParent); if (parent) put(parent);
      mixed.push(car);
    };
    const wokenCars = plainCars.filter(car => woken.has(car.pr)), lead = wokenFirst(wokenCars, fair, turns, wokenRun.get(deps.queue) ?? 0);
    lead.slice(0, lead.indexOf(wokenCars.at(-1)!) + 1).forEach(put); rest.forEach(put);
    // The order of the pin and of the must-land PRs is the operator's: a woken PR passes no one there. Among the other p0 ones the woken go first,
    // in the places these held, and one that rides behind a parent or carries a child keeps its own.
    const ahead = free.filter(top), tied = new Set(ahead.flatMap(car => car.stackParent === undefined ? [] : [car.pr, car.stackParent]));
    const openPlaces = ahead.flatMap((car, i) => car.pr === pin || mustRank.has(car.pr) || urgentRank.get(car.pr)?.head === car.head || tied.has(car.pr) ? [] : [i]), others = openPlaces.map(i => ahead[i]!);
    [...others.filter(car => woken.has(car.pr)), ...others.filter(car => !woken.has(car.pr))].forEach((car, k) => { ahead[openPlaces[k]!] = car; });
    free = [...ahead, ...mixed];
  }
  // Within the already-resolved window, prefer known product files to proof-only work.
  // Leave unknowns, stack members and existing priority/fairness reservations in their places.
  if (policy.systemLands?.kinds.length && !free.some(car => car.leverage)) {
    const tied = new Set(free.flatMap(car => car.stackParent === undefined ? [] : [car.pr, car.stackParent]));
    const slots: number[] = [], product: Car[] = [], proof: Car[] = [];
    for (const [index, car] of free.entries()) {
      // The first free car is the composition anchor: composeTrain uses its class and must keep it first.
      // Product-first only reorders the remaining cars in the already-resolved window.
      if (index === 0 || top(car) || first(car) || tied.has(car.pr) || woken.has(car.pr) || fresh?.old.has(car.pr) || !car.files?.length) continue;
      const kinds = kindsOf(car.files.map(path => ({ path, removed: '0' })), policy.systemLands.kinds, () => false);
      const isProduct = kinds.some(kind => kind === 'source' || kind === 'desktop');
      const isProof = kinds.every(kind => kind === 'tests' || kind === 'docs');
      if (!isProduct && !isProof) continue;
      slots.push(index);
      (isProduct ? product : proof).push(car);
    }
    const ordered = [...product, ...proof];
    slots.forEach((slot, index) => { free[slot] = ordered[index]!; });
  }
  const waits = measured?.(free);
  if (waits?.size) {
    for (const pr of waits) exclusions.set(pr, { pr, kind: 'defer', reason: 'check-wait', why: 'no check for the main of now: it is asked for before the ride' });
    const behind = new Set(waits); // and whoever rides behind one of them
    for (let before = 0; before !== behind.size;) { before = behind.size; for (const car of free) if (behind.has(car.stackParent ?? 0)) behind.add(car.pr); }
    free = free.filter(car => !behind.has(car.pr));
  }
  if (policy.urgentFirst?.on && urgent.length) deps.urgentReady?.(cars.filter(car => urgentRank.get(car.pr)?.head === car.head), t, window.map(q => q.pr));
  const selected = choose ? choose(free) : free;
  for (const car of free) if (selected !== free && !selected.includes(car)) exclusions.set(car.pr, {
    pr: car.pr, kind: 'defer', reason: 'train-only', why: 'Waiting for a regular train departure',
  });
  const { train, deferred, unread } = composeTrain(selected, policy, selected !== free); // `choose` returns another list only for the lane that checks each car alone
  for (const { pr, reason, with: withPrs } of deferred) {
    const reordered = pushedBack.has(pr);
    exclusions.set(pr, { pr, kind: 'defer', reason,
      why: `${reordered ? 'settled-reorder push-back; ' : ''}train composition: ${reason}`,
      ...(withPrs ? { with: withPrs } : {}), ...(reordered ? { pushedBack: true } : {}) });
  }
  let accepted: Car[] = [];
  // TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY: one omission reason per cause (12-18: «did not return a result or claim was busy» was the
  // landing audit's #1 refusal and hid three different things — a busy claim lock, a single-lane claim at the take, a fenced departure).
  const composed = new Set(train.map((car) => car.pr));
  let takeCalled = false; let takeOffered = new Set<number>(); let fenced = false;
  const omission = (pr: number) => !composed.has(pr)
    ? { pr, kind: 'defer' as const, reason: 'resolution-missing', why: 'queue resolution did not return a result' }
    : !takeCalled ? { pr, kind: 'defer' as const, reason: 'claim-busy', why: 'lane claim lock busy at the take · next pick' }
    : !takeOffered.has(pr) ? { pr, kind: 'defer' as const, reason: 'lane-claimed', why: 'claimed by the single-PR land graph at the take' }
    : fenced ? { pr, kind: 'defer' as const, reason: 'fenced', why: 'departure fenced at the take · next pick' }
    : { pr, kind: 'defer' as const, reason: 'resolution-missing', why: 'queue resolution did not return a result' };
  const logSkipped = (cars: Car[]) => {
    const boarded = new Set(cars.map((car) => car.pr));
    const omitted = window.filter(({ pr }) => !boarded.has(pr)).map(({ pr }) => exclusions.get(pr) ?? omission(pr));
    if (omitted.length) deps.ledger({ event: 'train.intake-skip', skipped: omitted });
    countPasses(boarded);
  };
  const take = (cars: Car[]) => {
    takeCalled = true; takeOffered = new Set(cars.map((car) => car.pr));
    if (!cars.length) return;
    if (!canTake()) { fenced = true; return; }
    // A verdict can arrive during review or claim acquisition. Recompose next tick
    // rather than detaching a stacked child from a newly blocked parent.
    const latest = verdict();
    if (latest === null || cars.some(car => latest?.(car.pr, identity(car)))) { fenced = true; return; }
    logSkipped(cars);
    const prs = cars.map(c => c.pr);
    const deferred = cars.filter(c => c.receipt.startsWith('opwaiver-')).map(c => c.pr);
    deps.ledger({ event: 'train.take', prs, ...(deferred.length ? { pregate: 'post-land', deferredPregate: deferred } : {}),
      ...(cars.some(c => c.leverage) ? { leverage: cars.map(c => ({ pr: c.pr, ...c.leverage })) } : {}), ...(retainBoarded ? { retained: true } : {}) });
    if (!retainBoarded) deps.queue.take(prs);
    if (unread.length) deps.ledger({ event: 'train.overlap-unread', rides: unread, why: 'they share no file, and git could not read whether one imports what the other changes' });
    onTake?.(window.filter(({ pr }) => prs.includes(pr)));
    if (turns !== undefined) for (const car of cars) if (!top(car)) wokenRun.set(deps.queue, woken.has(car.pr) ? (wokenRun.get(deps.queue) ?? 0) + 1 : 0);
    if (fresh) for (const { pr } of cars) if (!p0.has(pr)) freshRun.set(deps.queue, fresh.old.has(pr) ? 0 : (freshRun.get(deps.queue) ?? 0) + 1);
    accepted = cars;
  };
  if (train.length && deps.claimTake) deps.claimTake(train, take); else take(train);
  if (!accepted.length) logSkipped([]);
  return accepted;
}

const HOLD_PREFIX = 'review hold (queued): ';
/** The train ledger (text, a tail is enough) → pr → `head|why` of each PR's last intake review hold still standing: a
 *  `train.parked`/`train.park-renew` row with the hold prefix sets it · a `train.unpark` on another head or a `train.unpark-drop` clears it. */
export function lastIntakeHolds(ledgerText: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of ledgerText.split('\n')) {
    if (!line.includes('"train.park') && !line.includes('"train.unpark')) continue;
    let r: Record<string, unknown>;
    try { r = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (typeof r.pr !== 'number') continue;
    // a backoff re-read unparks on the same head (the hold may stand again → renew) · a new head or a drop ends it
    if (r.event === 'train.unpark-drop' || (r.event === 'train.unpark' && !(out.get(r.pr) ?? '').startsWith(`${String(r.head)}|`))) { out.delete(r.pr); continue; }
    if ((r.event === 'train.parked' || r.event === 'train.park-renew') && typeof r.head === 'string' && typeof r.why === 'string'
      && r.why.startsWith(HOLD_PREFIX)) out.set(r.pr, `${r.head}|${r.why.slice(HOLD_PREFIX.length)}`);
  }
  return out;
}

/** Recover only the latest active job-backed park for each car. */
export function lastCheapParks(ledgerText: string): Map<number, { jobKey: string; head: string; why: string; until?: number }> {
  const parks = new Map<number, { jobKey: string; head: string; why: string; until?: number }>();
  for (const line of ledgerText.split('\n')) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line) as Record<string, unknown>; }
    catch { throw new Error('Cannot recover cheap parks from a malformed train ledger'); }
    if (row.event === 'train.take' && Array.isArray(row.prs)) for (const pr of row.prs) if (typeof pr === 'number') parks.delete(pr);
    if (row.event === 'train.serve-done') for (const list of [row.landed, row.refused, row.culprits]) {
      if (Array.isArray(list)) for (const pr of list) if (typeof pr === 'number') parks.delete(pr);
    }
    if (typeof row.pr !== 'number' || !Number.isSafeInteger(row.pr) || row.pr <= 0) continue;
    if (['train.unpark', 'train.unpark-drop', 'train.stale-evict', 'train.landed', 'train.landed-by-other', 'individual.landed'].includes(String(row.event))) parks.delete(row.pr);
    if (row.event !== 'train.parked' && row.event !== 'train.park-renew') continue;
    parks.delete(row.pr);
    if (typeof row.jobKey !== 'string' || !row.jobKey || typeof row.head !== 'string' || !row.head) continue;
    const until = typeof row.until === 'string' ? Date.parse(row.until) : NaN;
    parks.set(row.pr, { jobKey: row.jobKey, head: row.head, why: typeof row.why === 'string' ? row.why.replace(/^hold:\s*/u, '') : row.jobKey, ...(Number.isFinite(until) ? { until } : {}) });
  }
  return parks;
}

export interface TimedPark { head: string; why: string; until: number; at?: number }

/** Reconstruct finite hold backoffs, and what was set aside for a person or the hand line (LOOKS-AT-ITS-OWN: `until` Infinity, for that very head; the
 *  wake-up still asks for a new head, a larger share and a read of DIRECTOR). Unknown and job-backed parks need their own recovery. */
export function lastTimedParks(ledgerText: string): Map<number, TimedPark> {
  const parks = new Map<number, TimedPark>();
  for (const line of ledgerText.split('\n')) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line) as Record<string, unknown>; }
    catch { throw new Error('Cannot recover timed parks from a malformed train ledger'); }
    if (row.event === 'train.take' && Array.isArray(row.prs)) for (const pr of row.prs) if (typeof pr === 'number') parks.delete(pr);
    if (row.event === 'train.serve-done' && Array.isArray(row.landed)) for (const pr of row.landed) if (typeof pr === 'number') parks.delete(pr);
    if (typeof row.pr !== 'number' || !Number.isSafeInteger(row.pr) || row.pr <= 0) continue;
    if (row.event === 'train.unpark' || row.event === 'train.unpark-drop') parks.delete(row.pr);
    if (row.event !== 'train.parked' && row.event !== 'train.park-renew') continue;
    const previous = parks.get(row.pr);
    parks.delete(row.pr);
    const until = typeof row.until === 'string' ? Date.parse(row.until) : NaN;
    const at = row.event === 'train.parked' && typeof row.at === 'string' ? Date.parse(row.at) : NaN;
    const why = typeof row.why === 'string' && row.why.startsWith('hold: ') ? row.why.slice(6) : row.why;
    const since = Number.isFinite(at) ? at : row.event === 'train.park-renew' && previous !== undefined && previous.head === row.head && previous.why === why ? previous.at : undefined;
    if (typeof row.head === 'string' && row.head && typeof row.why === 'string' && row.why.startsWith('hold: ')
      && !row.jobKey && Number.isFinite(until)) parks.set(row.pr, { head: row.head, why: row.why.slice(6), until, ...(since !== undefined ? { at: since } : {}) });
    else if (typeof row.head === 'string' && row.head && typeof row.why === 'string' && judgedWhy(row.why)) parks.set(row.pr, { head: row.head, why: row.why, until: Infinity, ...(since !== undefined ? { at: since } : {}) });
  }
  return parks;
}

/** Recover cars whose serve process ended between `train.take`/`train.parked` and a durable outcome.
 * Every serve boot is a restart boundary: the queue transaction makes this safe for two boots at once, and an absent or
 * malformed ledger is a hard failure rather than an empty recovery (zero lost cars is not a best-effort claim). */
export class RestartQueueUnavailableError extends Error {
  constructor() { super('Cannot reconcile serve restart: queue lock unavailable'); }
}

export const RESTART_RECOVERY_WINDOW_MS = 4 * 60 * 60 * 1000;   // not-policy: the look-back the restart recovery already had, now under one name for both readers

export function reconcileRestartQueue(
  queue: QueueStore,
  ledgerText: string,
  now = Date.now(),
  windowMs = RESTART_RECOVERY_WINDOW_MS,
): { requeued: number[]; alreadyQueued: number[]; windowMs: number } {
  const candidates = new Map<number, QueueLine>();
  const cutoff = now - windowMs;
  for (const line of ledgerText.split('\n')) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line) as Record<string, unknown>; }
    catch { throw new Error('Cannot reconcile serve restart: malformed train ledger'); }
    const at = typeof row.at === 'number' ? row.at : typeof row.at === 'string' ? Date.parse(row.at) : NaN;
    if (!Number.isFinite(at) || at < cutoff || at > now) continue;
    if (row.event === 'train.take' && Array.isArray(row.prs)) {
      for (const pr of row.prs) if (typeof pr === 'number' && Number.isSafeInteger(pr) && pr > 0) {
        candidates.set(pr, { pr, note: 'restart-recovered: in-flight train' });
      }
      continue;
    }
    if ((row.event === 'train.parked' || row.event === 'train.park-renew') && typeof row.pr === 'number' && Number.isSafeInteger(row.pr) && row.pr > 0
      && typeof row.head === 'string' && row.head) {
      candidates.set(row.pr, { pr: row.pr, note: `restart-recovered: parked @${row.head.slice(0, 12)}` });
      continue;
    }
    if ((row.event === 'train.landed' || row.event === 'train.landed-by-other')
      && typeof row.pr === 'number' && Number.isSafeInteger(row.pr)) candidates.delete(row.pr);
    if (row.event === 'train.serve-done') {
      for (const outcome of [row.landed, row.refused, row.culprits]) {
        if (Array.isArray(outcome)) for (const pr of outcome) if (typeof pr === 'number' && Number.isSafeInteger(pr)) candidates.delete(pr);
      }
    }
  }

  const requeued: number[] = [];
  const alreadyQueued: number[] = [];
  const update = (before: string): string | undefined => {
    const existing = new Set(parseQueue(before).map(line => line.pr));
    const missing = [...candidates].filter(([pr]) => {
      if (existing.has(pr)) { alreadyQueued.push(pr); return false; }
      return true;
    }).map(([, line]) => line);
    requeued.push(...missing.map(line => line.pr));
    if (!missing.length) return undefined;
    const prefix = missing.map(line => `${line.pr}|${line.note}`).join('\n');
    return `${prefix}\n${before}`;
  };
  if (queue.transact) {
    if (!queue.transact(update)) throw new RestartQueueUnavailableError();
  } else if (candidates.size) {
    // Test doubles from older callers have no transaction primitive; the live fileQueueStore always does.
    const existing = new Set(queue.read().map(line => line.pr));
    const missing = [...candidates].filter(([pr]) => !existing.has(pr)).map(([, line]) => line);
    requeued.push(...missing.map(line => line.pr));
    alreadyQueued.push(...[...candidates.keys()].filter(pr => existing.has(pr)));
    if (missing.length) queue.requeue(missing);
  }
  return { requeued, alreadyQueued, windowMs };
}

export function recordedDrillTakeovers(ledgerText: string): Set<string> {
  const keys = new Set<string>();
  for (const line of ledgerText.split('\n')) {
    if (!line.includes('train.dr-drill-release-missing-takeover')) continue;
    try {
      const row = JSON.parse(line);
      if (row?.event === 'train.dr-drill-release-missing-takeover' && typeof row.drill_run_id === 'string'
        && Number.isSafeInteger(row.generation)) keys.add(JSON.stringify([row.generation, row.drill_run_id]));
    } catch { /* a partial line does not establish a prior takeover */ }
  }
  return keys;
}

/** Keep up to intake.workers trains in flight until stop() (live: forever). */
export async function serveQueue(deps: ServeDeps, policy: LandTrainPolicy): Promise<{ trains: number; landed: number[]; culprits: number[]; requeued: number[]; parked: number[]; cards: number[]; upgrade?: { from: string; to: string } }> {
  // Record the policy owner and stable reason code alongside finite hold expiries.
  // Unknown holds remain explicitly unknown; they must not be assigned a false owner.
  const waits = loadAuditPolicy().waits;
  const ledger = deps.ledger;
  deps = { ...deps, ledger: row => {
    if ((row.event === 'train.parked' || row.event === 'train.park-renew') && typeof row.why === 'string' && typeof row.until === 'string' && Number.isFinite(Date.parse(row.until))) {
      const rule = waitOf(null, row.why, waits);
      ledger({ ...row, owner: rule?.owner ?? 'unknown', reasonCode: rule?.id ?? 'unknown' });
    } else ledger(row);
  } };
  const peers = new Map<number, Car>();
  const busyFiles = new Set<string>(); const busyPrs = new Set<number>();
  const checking = new Map<Car[], string>();
  const inFlight = new Set<Promise<void>>();
  const drillRuns = new Set<{ lease: DepartureLease; abort(): void }>();
  let takeoverCases: Set<string> | undefined;
  const noteTakeover = (lease: DepartureLease) => {
    const key = JSON.stringify([lease.generation, lease.drill_run_id]);
    takeoverCases ??= new Set(deps.previousDrillTakeovers?.());
    if (takeoverCases.has(key)) return;
    takeoverCases.add(key);
    const card = {
      title: 'DR train resumed without release',
      situation: `Drill ${lease.drill_run_id}, generation ${lease.generation}: holder ${lease.holder} resumed with ${lease.reason}.`,
      prescription: 'TRAIN-MANAGER: verify the designated host stopped and reconcile any stranded cars.',
    };
    deps.ledger({ event: 'train.dr-drill-release-missing-takeover', ...lease, owner: 'TRAIN-MANAGER', ...card });
    void Promise.resolve().then(() => deps.rememberDrillCase?.(card)).catch(error => {
      deps.ledger({ event: 'train.dr-drill-case-error', drill_run_id: lease.drill_run_id, error: String(error) });
    });
  };
  // Parked cars remain in the queue, excluded from picks until their hold expires or a new head is resolved.
  const completed = new Map<number, { head: string; key: string }>();
  const parked = new Map<number, { jobKey?: string; /** `jobKey` is the check of its head, not of its car */ regate?: boolean; infra?: boolean; head: string; why: string; until?: number; transport?: boolean; stackParent?: number; p0?: boolean; memo?: string; /** still a line in the queue file (an intake review hold) */ queued?: boolean; intakeHold?: boolean; at?: number }>();
  if (deps.recentTimedParks) {
    const recorded = deps.recentTimedParks();
    for (const line of deps.queue.read()) {
      const park = recorded.get(line.pr);
      if (park && (/(?:^|\s)parked:/.test(line.note) || (park.until === Infinity && sameHead(line.note, park.head)))) parked.set(line.pr, { ...park, queued: true });
    }
  }
  if (deps.recentCheapParks) {
    const recorded = deps.recentCheapParks();
    for (const line of deps.queue.read()) {
      const park = recorded.get(line.pr);
      if (!park) continue;
      const memo = operatorMemo(line.note);
      parked.set(line.pr, { ...park, queued: true, stackParent: stackParentOf(line.note) ?? undefined, p0: isP0Line(line), ...(memo ? { memo } : {}) });
    }
  }
  /** Lines of taken cars the queue file refused (file lock · full disk): kept here and tried again on every tick and with every
   *  train that ends (a long queue may keep the loop off the tick top), so no car is lost. */
  const unwritten: QueueLine[] = [];
  const giveBack = (lines: readonly QueueLine[]): boolean => {
    unwritten.unshift(...lines);
    if (!unwritten.length) return true;
    try { deps.queue.requeue(unwritten); unwritten.length = 0; return true; } catch (e) {
      deps.ledger({ event: 'train.requeue-refused', prs: unwritten.map((l) => l.pr), error: String(e).slice(0, 300) }); return false;
    }
  };
  /** pr → servers its next check asks for last */
  const recheckAway = new Map<number, readonly string[]>();
  const transportHolds = new Map<number, number>();
  /** pr → `head|why` of its last intake review hold (the same hold re-read after a backoff is a renew, not a new park) */
  const intakeHeld = new Map<number, string>(deps.recentHolds?.() ?? []);
  const earlyReadback = new Set<string>();
  const readWoken = new Set<string>();   // READ-HEAD-WAKES: PR@head
  // MUST-IS-THE-SYSTEMS: set aside as the hand line's, then put on the must-land list = the system's now
  let must: { at: number; prs: ReadonlySet<number>; urgent: ReadonlyMap<number, string> } | undefined;   // asked for each parked PR: one reading serves a pass
  const shareFor = (pr: number, head?: string): number => {
    if (policy.systemSharePct <= 0) return policy.systemSharePct;
    if (!must || Date.now() - must.at > 1_000) { let prs: readonly number[] = [], urgent: readonly { pr: number; head: string }[] = []; try { prs = deps.mustLandList?.() ?? []; if (policy.urgentFirst?.on) urgent = deps.urgentList?.() ?? []; } catch { /* by number */ } must = { at: Date.now(), prs: new Set(prs), urgent: new Map(urgent.map(row => [row.pr, row.head])) }; } // not-policy: a pass is shorter
    return must.prs.has(pr) || policy.urgentFirst?.on && !!head && must.urgent.get(pr) === head ? 100 : policy.systemSharePct;
  };
  const now = deps.now ?? (() => Date.now());
  // Smart-merge runs in flight (not trains: they hold no worker) · the head each PR was last sent with (one try per head).
  const repairing = new Set<number>(); const repairedHead = new Map<number, string>();
  const aboardHeads = new Map<number, BoardingIdentity>();
  const reservations = (): TrainReservations => {
    const prs = [...new Set([...busyPrs, ...repairing, ...parked.keys(), ...unwritten.map((l) => l.pr)])];
    const identities: Record<number, BoardingIdentity> = {};
    for (const pr of prs) {
      const car = aboardHeads.get(pr);
      const head = parked.get(pr)?.head ?? repairedHead.get(pr);
      if (car) identities[pr] = car;
      else if (head) identities[pr] = { head };
    }
    return remainingReservations({ files: [...busyFiles], prs, identities }, deps.boardingVerdicts);
  };
  const kickRepairs = (): void => {
    if (!deps.repair) return;
    for (const [pr, p] of parked) {
      if (repairing.size >= policy.intake.repairWorkers) return;
      if (p.jobKey || p.until !== undefined || p.transport || repairing.has(pr) || repairedHead.get(pr) === p.head) continue;
      repairing.add(pr); repairedHead.set(pr, p.head);
      deps.ledger({ event: 'train.repair', pr, head: p.head, why: p.why });
      deps.repair({ pr, head: p.head })
        .then((r) => deps.ledger({ event: 'train.repaired', pr, outcome: r.outcome, ...(r.head ? { head: r.head } : {}), ...(r.detail ? { detail: r.detail.slice(0, 300) } : {}) }),
          (e: unknown) => deps.ledger({ event: 'train.repair-error', pr, error: String(e).slice(0, 300) }))
        .finally(() => repairing.delete(pr));
    }
  };
  /** TRAIN-WAKES-WHILE-IT-PICKS (12-23: from 10:50 to 13:12 KST 106 PRs stood aside for their check and none was called back; at night, with a
   *  short queue, 60 an hour were). Waking stood at the top of the tick alone, and a long queue keeps the loop picking and never there. So it is
   *  asked between two picks too: those whose check ended or whose wait is over, and every hold backoff all of them (a new head · closed). */
  let wokeAllAt = now(), calledAt: number | null = null, asidesNoted = '', asidesAt = -Infinity;
  const noteAsides = (): void => {
    const waiting = [...parked].flatMap(([pr, p]) => p.jobKey && p.at !== undefined ? [{ pr, since: new Date(p.at).toISOString() }] : []);
    const called = calledAt === null ? null : new Date(calledAt).toISOString(), key = JSON.stringify([called, waiting]);
    if (key === asidesNoted && now() - asidesAt < 60_000) return;
    try { deps.asides?.({ at: new Date(now()).toISOString(), called, waiting }); asidesNoted = key; asidesAt = now(); } catch { /* written the next time */ }
  };
  /** TRAIN-PARKED-AGE-REASON-KPI: every parked car with its age and why, written as it is — a fresh age every time, so the file says now. */
  const noteParkedKpi = (): void => {
    const cars = [...parked].map(([pr, p]) => ({ pr, ageMs: p.at !== undefined ? now() - p.at : null, why: p.why }));
    try { deps.parkedKpi?.({ at: new Date(now()).toISOString(), cars }); } catch { /* written the next time */ }
  };
  /** Asked between two picks too: a long queue seldom comes to the top of the tick, and no ended line had left for five hours (12-24). */
  const endedLeave = (): void => {
    try { for (const pr of deps.endedPrs?.(new Set([...busyPrs, ...repairing])) ?? []) parked.delete(pr); }
    catch (e) { deps.ledger({ event: 'train.ended-prs-error', error: String(e).slice(0, 300) }); }
  };
  const wakeBetweenPicks = async (): Promise<void> => {
    try {
      const all = now() - wokeAllAt >= policy.intake.holdBackoffSec * 1000;
      let held: ReadonlySet<number> | null = null; try { held = deps.heldPrs?.() ?? null; } catch { /* asked again at the next look */ }
      const due = new Set([...parked].filter(([pr, p]) => all || (held && byHold(p.why) && !held.has(pr)) || (p.until !== undefined && now() >= p.until) || (p.jobKey && !deps.cheapPending?.(p.jobKey))).map(([pr]) => pr));
      for (const pr of unparkLeft) if (parked.has(pr)) due.add(pr);
      if (due.size) await watchedUnpark(due);
      endedLeave();
      kickRepairs();
    } catch (e) { deps.ledger({ event: 'train.unpark-error', error: String(e).slice(0, 300) }); } // the train goes on without them
    noteAsides();
    noteParkedKpi();
  };
  // A timed-out read remains in flight until it settles; never multiply a hung child on each tick.
  const unparkReads = readsOf(deps.queue);
  /** WAKES-READ-WHAT-CHANGED (12-24: each look first read all that stand aside, some 150 at two seconds each; 13 looks an hour): the same head whose wait
   *  is not over, whose check still waits and for whom nobody decided anything stays aside without being read. When in doubt it is read. */
  const unparkLeft = new Set<number>(); // due, but its turn did not come in the last look
  const ruled = new Set<string>(); // DIRECTOR's ruling on a held head wakes it once
  const settledAsked = new Set<string>(); // a finished review wakes its head once: one that failed keeps it aside
  /** HELD-HEAD-RESTS (12-25: in two hours 28 heads that a failed review, a missing scene or a clash holds were read 108 times, each in a process of its own
   *  that takes 17 to 30 s on the busy HQ, and nothing had changed; 38 of the reads passed their time): such a head changes by a new head. It is read again
   *  at once when its head, its hold, its review or its ruling changed, and otherwise after a few rests, for what no one of these tells. */
  const readAt = new Map<number, { head: string; at: number }>();
  const REST_READS = 3;   // not-policy: a waiver or a new body is seen within half an hour
  const rests = (pr: number, head: string): boolean => { const p = parked.get(pr)!, last = readAt.get(pr); return !!p.intakeHold && NEEDS_A_HEAD.test(p.why) && last?.head === head && now() - last.at < REST_READS * policy.intake.holdBackoffSec * 1000; };
  const byHold = (why: string): boolean => /\bheld: hold by /.test(why);
  const staysAside = (pr: number, head: string | undefined, askedAt: number | undefined, held: ReadonlySet<number> | null, asking: Set<string>): boolean => {
    const p = parked.get(pr)!; if (!head || head !== p.head) return false;
    if (held && byHold(p.why)) return held.has(pr);
    if (p.jobKey) return deps.cheapPending?.(p.jobKey) === true && (p.until === undefined || now() < p.until);
    if (p.until === undefined || (now() >= p.until && !rests(pr, head)) || (p.infra && askedAt !== undefined)) return false;
    if (shadowWakes(p.why, pr, shareFor(pr, head), policy.systemLands?.named, policy.systemLands?.left, policy.systemLands?.fleet?.left)) return false;
    try {
      if (deps.reviewSettled && !settledAsked.has(`${pr}@${head}`) && deps.reviewSettled(pr, head) === true) { asking.add(`${pr}@${head}`); return false; }
      if (p.intakeHold && !readWoken.has(`${pr}@${head}`) && deps.readNow?.({ pr, head }) === true) { ruled.add(`${pr}@${head}`); return false; }
      return !(p.why.includes(PERSON_WHY) && !readWoken.has(`${pr}@${head}`) && deps.readNow?.({ pr, head }) === true);
    } catch { return false; }
  };
  let draining = false;
  const unpark = async (only?: ReadonlySet<number>): Promise<void> => {
    if (!only || only.size === parked.size) wokeAllAt = now();
    // The check it waited for ended, whatever it said: the next look reads the PR again, in its own place.
    for (const [pr, p] of parked) if (p.regate && !busyPrs.has(pr) && (!deps.cheapPending?.(p.jobKey!) || now() >= p.until!)) parked.delete(pr);
    if (!parked.size) return;
    let asked: ReturnType<NonNullable<ServeDeps['recheckAsked']>> = null;
    try { asked = deps.recheckAsked?.() ?? null; } catch (e) { deps.ledger({ event: 'train.recheck-unread', error: String(e).slice(0, 200) }); }
    let prs = [...parked.keys()].filter((n) => !busyPrs.has(n) && !parked.get(n)!.regate && (!only || only.has(n)));
    const snapshot = new Map(prs.map(pr => [pr, parked.get(pr)]));
    const valid = (pr: number) => !draining && !!snapshot.get(pr) && parked.get(pr) === snapshot.get(pr) && !busyPrs.has(pr);
    const asking = new Set<string>(); let held: ReadonlySet<number> | null = null; try { held = deps.heldPrs?.() ?? null; } catch { /* an unreadable book wakes nobody and hides nobody */ }
    try { const heads = deps.headsNow?.(prs); if (heads) prs = prs.filter(pr => !staysAside(pr, heads.get(pr), asked?.at, held, asking)); } catch { /* all of them are read, as before */ }
    unparkLeft.clear();
    if (!prs.length) return;
    const wallMs = Math.max(10, Math.min(30_000, (policy.intake.stallSec || 60) * 500));
    // A few at a time, those that wait longest first. Whoever has no turn within the time of one read stays aside and is first in the next look.
    const wait = prs.sort((a, b) => (parked.get(a)!.until ?? 0) - (parked.get(b)!.until ?? 0)), began = Date.now();
    prs = [];
    const readOne = async (pr: number) => {
      try {
        // Bound each unpark read so a hung PR cannot block other expired holds.
        const result = await unparkReads.take(pr, headNow(deps, pr), policy.intake.holdBackoffSec * 1000, () => deps.resolve([pr]), wallMs, `unpark read timed out after ${wallMs}ms`);
        if (!valid(pr)) return undefined;
        for (const s of result.skipped) if (s.transient) deps.ledger({ event: 'train.unpark-error', pr: s.pr, error: s.why });
        if (!result.cars.some(c => c.pr === pr) && !result.skipped.some(s => s.pr === pr)) {
          deps.ledger({ event: 'train.unpark-error', pr, error: 'resolver returned no result for PR' });
        }
        return result;
      } catch (e) {
        if (valid(pr)) deps.ledger({ event: 'train.unpark-error', pr, error: String(e).slice(0, 300) });
        return undefined;
      }
    };
    const got = new Map<number, Awaited<ReturnType<typeof readOne>>>(), turn = async (): Promise<void> => {
      for (let pr = wait.shift(); pr !== undefined; pr = wait.shift()) {
        prs.push(pr); got.set(pr, await readOne(pr));
        if (Date.now() - began >= wallMs) return;
      }
    };
    const read = Promise.all(Array.from({ length: Math.min(Math.max(0, SINGLE_READS - unparkReads.size), wait.length) }, turn)).then(() => { for (const pr of wait) unparkLeft.add(pr); return prs.map(pr => got.get(pr)); });
    // A draining worker leaves the reads without changing parked cars; the drain returns them to the queue.
    const separate = deps.handoff ? await Promise.race([read, deps.handoff.wake.then(() => null)]) : await read;
    if (!separate) { read.catch(() => undefined); deps.ledger({ event: 'train.drain-left-read', prs }); return; }
    if (draining) return;
    const results = separate.map((r, i) => valid(prs[i]!) ? r : undefined);
    const cars = results.flatMap(r => r?.cars ?? []).filter(c => valid(c.pr)), skipped = results.flatMap(r => r?.skipped ?? []).filter(s => valid(s.pr));
    // An expired timer is not extended by an unreadable PR. Return it to intake,
    // which must resolve it again; an unknown read is never a green verdict.
    for (const [i, pr] of prs.entries()) {
      const p = parked.get(pr), result = results[i];
      if (!valid(pr)) continue;
      const unknown = !result || (!result.cars.some(c => c.pr === pr) &&
        (!result.skipped.some(s => s.pr === pr) || result.skipped.some(s => s.pr === pr && s.transient)));
      if (!p || p.until === undefined || now() < p.until || !unknown) continue;
      const line = { pr, note: retryNote(`unparked: expired; read unknown (was: ${p.why})`, p.stackParent, p.p0, p.memo) };
      if (p.queued) {
        if (!deps.queue.settle || !deps.queue.settle([pr], [line], () => true)) {
          deps.ledger({ event: 'train.unpark-error', pr, error: 'could not atomically return expired unknown PR to intake' });
          continue;
        }
      } else deps.queue.requeue([line]);
      parked.delete(pr);
      deps.ledger({ event: 'train.unpark', pr, head: p.head, why: 'expired; read unknown' });
    }
    for (const one of ruled) {
      const pr = Number(one.split('@')[0]), r = results[prs.indexOf(pr)];
      if (!r) continue;
      ruled.delete(one);
      if (r.skipped.some(s => s.pr === pr && !s.transient)) readWoken.add(one);
    }
    for (const one of asking) {
      const pr = Number(one.split('@')[0]);
      const result = results[prs.indexOf(pr)];
      if (result && !result.skipped.some(s => s.pr === pr && s.transient) &&
          (result.cars.some(c => c.pr === pr) || result.skipped.some(s => s.pr === pr))) settledAsked.add(one);
    }
    for (const car of cars) {
      if (!valid(car.pr)) continue;
      const p = parked.get(car.pr)!;
      let sameCar = car.head === p.head;
      // SYSTEM-LANDS-NAMED-KINDS: a car that waits for a person has no end time, so a new head is a new car even with the same diff.
      if (!sameCar && !p.jobKey && !p.why.startsWith(PERSON_WHY) && deps.sameIdentity) {
        try { sameCar = deps.sameIdentity(car.pr, p.head, car.head); } catch { sameCar = false; }
      }
      // TRAIN-REVIEW-READBACK-EARLY (12-07 00:3x P0 · lands 3/h): a held car waited the full hold backoff (600 s) after its review
      // had already settled — every security-4 car paid one extra backoff. A backoff hold on the same head whose review settled is due now.
      let settled = false;
      // once per head: a car held again after its settled review waits the normal backoff (no hot re-board loop)
      const alreadyRead = [...earlyReadback].some(k => {
        const prefix = `${car.pr}@`;
        if (!k.startsWith(prefix)) return false;
        const oldHead = k.slice(prefix.length);
        if (oldHead === p.head) return true;
        try { return deps.sameIdentity?.(car.pr, oldHead, p.head) === true; } catch { return false; }
      });
      if (!p.infra && p.until !== undefined && sameCar && now() < p.until && deps.reviewSettled && !alreadyRead) {
        try { settled = deps.reviewSettled(car.pr, car.head) === true; } catch { settled = false; }
        if (settled) earlyReadback.add(`${car.pr}@${p.head}`);
      }
      if (p.jobKey) {
        const pending = sameCar && deps.cheapPending?.(p.jobKey);
        if (pending && (p.until === undefined || now() < p.until)) continue;
        parked.delete(car.pr); calledAt = now();
        if (sameCar && !pending) completed.set(car.pr, { head: car.head, key: p.jobKey });
        deps.ledger({ event: 'train.unpark', pr: car.pr, head: car.head, jobKey: p.jobKey, why: !sameCar ? 'new head' : pending ? 'cheap-check wait expired' : 'cheap-check ended' });
        continue;
      }
      const recheck = !!asked && !!p.infra && p.at !== undefined && asked.at > p.at;
      // READ-HEAD-WAKES (DIRECTOR 12-24): the reading nearly always comes after the PR was set aside for a person, some parks for good. Once per head: one
      // that stays with a person all the same is not asked in a circle.
      let read = false;
      if (sameCar && p.why.includes(PERSON_WHY) && !readWoken.has(`${car.pr}@${car.head}`)) {
        try { read = deps.readNow?.(car) === true; } catch { /* asked again on the next round */ }
        if (read) readWoken.add(`${car.pr}@${car.head}`);
      }
      const lifted = !!held && byHold(p.why) && !held.has(car.pr);
      const due = read || lifted || p.until !== undefined && (now() >= p.until || settled || recheck || shadowWakes(p.why, car.pr, shareFor(car.pr, car.head), policy.systemLands?.named, policy.systemLands?.left, policy.systemLands?.fleet?.left));
      if (sameCar && !due) continue;
      parked.delete(car.pr);
      if (!sameCar) transportHolds.delete(car.pr);
      if (recheck) recheckAway.set(car.pr, asked!.hosts);
      // an intake review hold never left the queue file: unparking is just letting the window see it again
      const sameWhy = read ? 'its reading is on file' : lifted ? 'hold lifted' : settled ? 'review settled' : 'backoff';
      if (p.queued) { deps.ledger({ event: 'train.unpark', pr: car.pr, head: car.head, why: !sameCar ? (p.intakeHold ? 'new identity' : 'new head') : read ? sameWhy : settled ? 'review settled' : p.intakeHold ? 'review hold lifted' : recheck ? 'recheck asked' : 'backoff' }); continue; }
      const note = !sameCar ? `unparked: new head ${car.head.slice(0, 12)} with a GREEN receipt (was: ${p.why})` : `unparked: ${sameWhy === 'backoff' ? 'backoff over' : sameWhy} (was: ${p.why})`;
      deps.queue.requeue([{ pr: car.pr, note: retryNote(note, p.stackParent, p.p0, p.memo) }]);
      deps.ledger({ event: 'train.unpark', pr: car.pr, head: car.head, why: !sameCar ? 'new head' : sameWhy });
    }
    // TRAIN-BOARD-REVIEW-GATE-FIRST: a parked intake hold whose reason changed on re-read (review pending → review FAIL) gets one
    // `train.parked` row with the new reason — the ledger never keeps saying «pending» for a head that failed. Same reason = no row.
    for (const s of skipped) {
      if (!valid(s.pr)) continue;
      if (s.repair && await deps.dropForRepair?.(s.repair)) {
        if (valid(s.pr)) parked.delete(s.pr);
        continue;
      }
      if (!valid(s.pr)) continue;
      const p = parked.get(s.pr);
      if (s.transient || !s.hold || !p?.intakeHold) continue;
      readAt.set(s.pr, { head: s.hold.head, at: now() });
      const key = `${s.hold.head}|${s.why.slice(0, 160)}`;
      if (intakeHeld.get(s.pr) === key) { p.until = now() + policy.intake.holdBackoffSec * 1000; continue; } // read once a backoff, not at each look
      intakeHeld.set(s.pr, key);
      p.head = s.hold.head; p.why = s.why.slice(0, 120); p.until = now() + policy.intake.holdBackoffSec * 1000;
      deps.ledger({ event: 'train.parked', pr: s.pr, head: s.hold.head, why: `${HOLD_PREFIX}${s.why.slice(0, 160)}`, until: new Date(p.until).toISOString() });
    }
    // closed · merged · base changed → nothing to wait for (a missing receipt on a new head keeps it parked)
    for (const s of skipped) if (valid(s.pr) && !s.transient && /^state |^base /.test(s.why)) {
      if (parked.get(s.pr)?.queued) deps.queue.take([s.pr]);
      parked.delete(s.pr);
      for (const k of earlyReadback) if (k.startsWith(`${s.pr}@`)) earlyReadback.delete(k); // the serve process is long-lived
      deps.ledger({ event: 'train.unpark-drop', pr: s.pr, why: s.why });
    }
  };
  const sum = { trains: 0, landed: [] as number[], culprits: [] as number[], requeued: [] as number[], parked: [] as number[], cards: [] as number[] };
  const riding = new Set<Car[]>(); // rides of the individual lane
  const laneFull = () => riding.size > 0 && !(deps.individual?.roomBeside?.([...riding], policy) ?? false);
  const launch = (train: Car[], pickPolicy: LandTrainPolicy, priority: ReadonlySet<number>, memos: ReadonlyMap<number, string>, lease?: DepartureLease, individual = false): boolean => {
    const unlock = lease?.drillLockPath ? tryAdvisoryFileLock(lease.drillLockPath) : undefined;
    if (unlock === null) return false;
    if (unlock) {
      const current = departureDecision(deps);
      if (!current?.run || current.reason !== 'dr-drill-designated' || !sameDrill(lease, current)) {
        unlock();
        return false;
      }
      lease = current;
    }
    train = train.map(car => {
      const done = completed.get(car.pr);
      completed.delete(car.pr);
      return done?.head === car.head ? { ...car, cheapJob: done.key } : car;
    });
    const away = train.flatMap(c => recheckAway.get(c.pr) ?? []);
    for (const c of train) recheckAway.delete(c.pr);
    const files = train.flatMap((c) => c.files ?? []);
    const byPr = new Map(train.map((c) => [c.pr, c]));
    for (const f of files) busyFiles.add(f);
    for (const c of train) { busyPrs.add(c.pr); peers.set(c.pr, c); }
    // TRAIN-CAR-LEFT-FREES-FILES: the files this run still holds. A car with its outcome (landed · diverted · held · culprit) gives back
    // the files no car still aboard shares — another train may take them while this run isolates the rest. The PR stays busy until the
    // run ends (its queue line comes back only then). `held` is what the run-end release deletes: never a file already handed on.
    const held = new Set(files);
    const aboard = new Set(train.map((c) => c.pr));
    const onCarLeft = (pr: number, outcome: CarOutcome): void => {
      if (!aboard.delete(pr)) return;
      peers.delete(pr);
      const still = new Set([...aboard].flatMap((n) => byPr.get(n)?.files ?? []));
      const freed = (byPr.get(pr)?.files ?? []).filter((f) => held.has(f) && !still.has(f));
      for (const f of freed) { held.delete(f); busyFiles.delete(f); }
      // the next pick (≤ intake.idle_sec) sees them · a draining serve hands the shrunk set to its successor on its next drain tick ·
      // Only actual releases get a row; a shared-only departure still updates aboard above.
      if (freed.length) deps.ledger({ event: 'train.car-left', pr, outcome, reason: outcome, freed: freed.length, aboard: [...aboard] });
    };
    sum.trains++;
    deps.handoff?.composed();
    // TRAIN-SERVE-RUN-DEADLINE (FAIL-STRUCT-3298): the controller was drill-only — a plain run had `signal: undefined` below and
    // no deadline, so one never-settling await held busyFiles forever and every later sweep deferred its overlapping PRs as
    // busy-files (the stall watchdog skips ticks with a train in flight by design). Every run gets a controller now; the armed
    // deadline is the drill's drain budget when designated, else intake.run_deadline_sec (0/absent = off). First fire aborts —
    // the run body honours the signal at its gates and settles through the run-end finally. A run that ignores even the abort
    // (an await nothing will ever resolve) is force-collected one budget later: the exact crash-path bookkeeping (giveBack every
    // car, release every held file), one `train.run-deadline-force` row, and a late result is dropped, not double-processed.
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let forced = false;
    const drain = lease && lease.drillDrainMs !== undefined ? {
      lease,
      abort() {
        if (controller.signal.aborted) return;
        controller.abort();
        deps.ledger({ event: 'train.dr-drill-drain-abort', drill_run_id: lease.drill_run_id, generation: lease.generation, cars: train.map(car => car.pr) });
      },
    } : undefined;
    const runDeadlineSec = drain ? undefined : policy.intake.runDeadlineSec;
    const forceCollect = () => {
      forced = true;
      deps.ledger({ event: 'train.run-deadline-force', deadline_sec: runDeadlineSec, cars: train.map(car => car.pr) });
      if (!designated) giveBack(train.map((c) => ({ pr: c.pr, note: retryNote(`requeued: land train run exceeded intake.run_deadline_sec (${runDeadlineSec}s) without settling after abort`, c.stackParent, priority.has(c.pr), memos.get(c.pr)) })));
      if (!designated) sum.requeued.push(...train.map((c) => c.pr));
      for (const f of held) busyFiles.delete(f);
      for (const c of train) { busyPrs.delete(c.pr); peers.delete(c.pr); aboardHeads.delete(c.pr); }
      riding.delete(train);
      checking.delete(train);
      inFlight.delete(p); // TRAIN-SERVE-RUN-DEADLINE: the collected run leaves in flight so the loop (and the stall watchdog) can move on — a late settle is dropped by the forced guards above, and its finally only repeats idempotent deletes.
    };
    const plainTick = () => {
      if (controller.signal.aborted) { forceCollect(); return; }
      controller.abort();
      deps.ledger({ event: 'train.run-deadline-abort', deadline_sec: runDeadlineSec, cars: train.map(car => car.pr) });
      deadline = setTimeout(plainTick, runDeadlineSec! * 1000);
    };
    // Arm from the last successful admission read. Arbiter loss and upgrade draining cannot disarm it.
    if (drain) deadline = setTimeout(drain.abort, lease?.drillDrainMs);
    else if (runDeadlineSec) deadline = setTimeout(plainTick, runDeadlineSec * 1000);
    if (drain) drillRuns.add(drain);
    const designated = lease?.reason === 'dr-drill-designated' ? lease : undefined;
    const beforeLand = designated && (() => {
      const current = departureDecision(deps);
      return !controller?.signal.aborted && current?.run === true
        && current.reason === 'dr-drill-designated' && sameDrill(current, designated);
    });
    let pulseTimer: ReturnType<typeof setTimeout> | undefined;
    const pulse = () => {
      if (!designated?.drillHeartbeatMs) return;
      try {
        const current = deps.departureLease?.();
        if (current && sameDrill(current, designated)) current.pulseDrill?.(process.pid);
      } catch (error) {
        deps.ledger({ event: 'train.dr-drill-heartbeat-error', error: String(error) });
      }
      pulseTimer = setTimeout(pulse, designated.drillHeartbeatMs);
    };
    pulse();
    if (individual) riding.add(train);
    const run = individual ? deps.individual!.runner(deps.dropForRepair) : deps.runTrain.bind(deps);
    const p = Promise.resolve().then(() => run(train, {
      checking: (active: boolean, failed?: boolean) => {
        if (active) checking.set(train, crypto.randomUUID());
        else {
          if (!failed) deps.ledger({ event: 'train.check-ended', check: checking.get(train) });
          checking.delete(train);
        }
      },
      pickPolicy: away.length ? { ...pickPolicy, check: { ...pickPolicy.check, avoidHosts: [...new Set([...pickPolicy.check.avoidHosts, ...away])] } } : pickPolicy,
      ...(policy.intake.releaseLeftCars ? { onCarLeft } : {}),
      signal: controller?.signal,
      beforeLand,
      retiring: () => { try { return !!retirement || !!deps.upgrade?.pending(); } catch { return false; } }, // unreadable: the tick says so, the landings go on
      drillAdmission: designated,
    })).then(async (res) => {
      if (forced) return; // TRAIN-SERVE-RUN-DEADLINE: force-collect already requeued every car — a late result is dropped, not double-processed.
      // A run that did not finish (a handler threw mid-train) leaves cars with no outcome: they go back too.
      const decided = new Set([...res.landed.map((l) => l.pr), ...res.culprits.map((c) => c.pr), ...res.refused.map((r) => r.pr), ...res.sentBack.map((s) => s.pr), ...(res.staleDiverts ?? []).map((s) => s.pr)]);
      if (res.status !== 'done' || controller?.signal.aborted) for (const c of train) if (!decided.has(c.pr)) res.sentBack.push({ pr: c.pr, why: `land train run ${res.status} before this car had an outcome` });
      if (beforeLand && !beforeLand()) {
        deps.ledger({ event: 'train.serve-done', cars: train.map(car => car.pr), retained: true, landed: res.landed.map(car => car.pr) });
        sum.landed.push(...res.landed.map(car => car.pr));
        return;
      }
      const uniq = res.sentBack.filter((s, i, a) => a.findIndex((x) => x.pr === s.pr) === i);
      for (const s of uniq) if (!s.infra && !s.park?.jobKey) deps.greenDeparture?.(s.pr, s.park?.head ?? byPr.get(s.pr)!.head, now(), byPr.get(s.pr)?.leverage);
      const divertLines: QueueLine[] = [];
      for (const c of res.culprits) {
        if (individual || !deps.dropForRepair) continue; // The individual lane already handed its RED to repair.
        const repair = culpritRepair(c);
        try { if (await deps.dropForRepair(repair)) continue; }
        catch (error) { deps.ledger({ event: 'train.drop-error', pr: c.pr, head: c.head, error: String(error) }); }
        const car = byPr.get(c.pr);
        divertLines.push({ pr: c.pr, note: formatRepairParkedNote(c.head, repair.cls, {
          stackParent: car?.stackParent, p0: priority.has(c.pr), memo: memos.get(c.pr),
        }) });
        deps.ledger({ event: 'train.parked', pr: c.pr, head: c.head, why: 'repair-lane: train-culprit' });
      }
      for (const r of res.refused.filter(r => !individual && r.why.startsWith('proof only:'))) {
        const repair = { pr: r.pr, head: r.head, cls: r.why, core: [r.why] };
        if (await deps.dropForRepair?.(repair)) continue;
        const car = byPr.get(r.pr);
        divertLines.push({ pr: r.pr, note: formatRepairParkedNote(r.head, repair.cls, { stackParent: car?.stackParent, p0: priority.has(r.pr), memo: memos.get(r.pr) }) });
      }
      for (const s of res.staleDiverts ?? []) {
        deps.greenDeparture?.(s.pr, s.head, s.departedAt ?? now(), byPr.get(s.pr)?.leverage);
        if (s.why === 'pretsc-red' && await deps.dropForRepair?.({ pr: s.pr, head: s.head, cls: 'tsc-preflight', core: [s.detail] })) continue;
        const c = byPr.get(s.pr);
        divertLines.push({
          pr: s.pr,
          note: formatRepairParkedNote(s.head, s.why, {
            stackParent: c?.stackParent,
            p0: priority.has(s.pr),
            memo: memos.get(s.pr),
          }),
        });
        deps.ledger({ event: 'train.parked', pr: s.pr, head: s.head, why: `repair-lane: ${s.why} · ${s.detail.slice(0, 140)}` });
      }
      const designatedBack = [...divertLines];
      if (!designated) giveBack(divertLines);
      for (const s of uniq) {
        if (!s.park) continue;
        const until = s.park.until ?? (s.park.backoff || s.park.jobKey ? now() + policy.intake.holdBackoffSec * 1000 : undefined);
        const line = { pr: s.pr, note: retryNote(`parked: ${s.why}`, byPr.get(s.pr)?.stackParent, priority.has(s.pr), memos.get(s.pr)) };
        if (designated) designatedBack.push(line);
        else giveBack([line]);
        parked.set(s.pr, { at: now(), jobKey: s.park.jobKey, infra: s.infra, queued: true, head: s.park.head, why: s.why.slice(0, 120), stackParent: byPr.get(s.pr)?.stackParent, p0: priority.has(s.pr), memo: memos.get(s.pr), ...(until !== undefined ? { until } : {}), ...(s.park.transport ? { transport: true } : {}) });
        sum.parked.push(s.pr);
        deps.ledger({ event: 'train.parked', pr: s.pr, head: s.park.head, jobKey: s.park.jobKey, why: (judgedWhy(s.why) ? '' : s.park.backoff || s.park.jobKey ? 'hold: ' : 'needs-merge: ') + s.why.slice(0, 160), ...(until !== undefined ? { until: Number.isFinite(until) ? new Date(until).toISOString() : 'new-head-or-share' } : {}) });
        if (s.park.transport) {
          const n = (transportHolds.get(s.pr) ?? 0) + 1; transportHolds.set(s.pr, n);
          // the card once, when the transport holds reach the policy count
          if (n === policy.intake.cardAfterHolds) { sum.cards.push(s.pr); deps.ledger({ event: 'train.human', pr: s.pr, why: `${n} transport holds in a row: ${s.why.slice(0, 160)}` }); }
        } else transportHolds.delete(s.pr);
      }
      // LAND-NO-SPIN (b): a car sent back for the same cause N times in a row goes back to the queue file in loop backoff (12-05:
      // #42739 was rebuilt and re-checked 30× on one main because one shard stayed unmeasured) — the pick skips it until the
      // backoff ends (the breaker book is a file: a serve restart keeps both the queue line and the backoff).
      for (const l of res.landed) deps.breaker?.clear(`car:${l.pr}`);
      for (const c of [...res.culprits, ...res.refused]) deps.breaker?.clear(`car:${c.pr}`);
      // TRAIN-INFRA-OUTAGE-NOT-PR-STRIKE: a whole train sent back on transient reads (nothing landed) is one outage, not N defects.
      const readBacks = uniq.filter((s) => !s.park && isTransientRead(s.why)).map((s) => s.pr);
      const verifyOutage = isInfraOutage(readBacks, res.landed.length, policy.verify?.outageMinPrs);
      if (verifyOutage) noteOutage(deps, readBacks, uniq.find((s) => isTransientRead(s.why))?.why ?? '', now(), 'verify');
      for (const s of uniq) if (!controller?.signal.aborted && !s.park && !(verifyOutage && isTransientRead(s.why))) strikeLoop(deps, s.pr, s.why, now());
      const back = uniq.filter((s) => !s.park).map((s) => ({ pr: s.pr, note: retryNote(`requeued by land train: ${s.why}`, byPr.get(s.pr)?.stackParent, priority.has(s.pr), memos.get(s.pr)) }));
      const retained = beforeLand
        ? !settleQueue(deps.queue, train.map(car => car.pr), [...designatedBack, ...back], beforeLand)
        : false;
      if (!designated) giveBack(back);
      const requeued = retained ? [] : back.map(b => b.pr);
      sum.landed.push(...res.landed.map(l => l.pr));
      sum.culprits.push(...res.culprits.map(c => c.pr));
      sum.requeued.push(...requeued);
      // Preserve verdict boundaries for FED-AUDITOR without persisting raw failure details.
      const groups = new Map<string, number[]>();
      for (const s of uniq) if (requeued.includes(s.pr)) groups.set(s.why, [...(groups.get(s.why) ?? []), s.pr]);
      deps.ledger({ event: 'train.serve-done', ...(retained ? { retained } : {}), cars: train.map(c => c.pr),
        ...(groups.size > 1 ? { requeueGroups: [...groups.values()] } : {}),
        landed: res.landed.map(l => l.pr), culprits: res.culprits.map(c => c.pr), refused: res.refused.map(r => r.pr), requeued });
    }, (e: unknown) => {
      if (forced) return; // TRAIN-SERVE-RUN-DEADLINE: the late crash of a force-collected run is dropped the same way.
      // The run itself crashed (not a verdict): every car goes back to the queue head.
      if (!designated) giveBack(train.map((c) => ({ pr: c.pr, note: retryNote(`requeued: land train run crashed (${e instanceof Error ? e.message : String(e)})`, c.stackParent, priority.has(c.pr), memos.get(c.pr)) })));
      if (!designated) sum.requeued.push(...train.map((c) => c.pr));
      deps.ledger({ event: 'train.serve-crash', cars: train.map((c) => c.pr), error: String(e).slice(0, 300) });
    }).finally(() => {
      if (deadline) clearTimeout(deadline);
      if (pulseTimer) clearTimeout(pulseTimer);
      unlock?.();
      if (drain) drillRuns.delete(drain);
      for (const f of held) busyFiles.delete(f);
      for (const c of train) { busyPrs.delete(c.pr); peers.delete(c.pr); aboardHeads.delete(c.pr); }
      riding.delete(train);
      checking.delete(train);
      inFlight.delete(p);
    });
    inFlight.add(p);
    return true;
  };
  const intake = async () => {
    if (!deps.greenIntake) return;
    try {
      const start = new Set([...busyPrs, ...repairing, ...sum.landed, ...(deps.handoff?.reserve().prs ?? [])]);
      // Asked again right before a PR gets its line: one that boarded or landed while the receipts were read is not put back in the queue.
      const busy = Object.assign(new Set(start), { has: (pr: number) => start.has(pr) || busyPrs.has(pr) || repairing.has(pr) || sum.landed.includes(pr) });
      const handled = await deps.greenIntake(busy, new Map([...parked].filter(([, p]) => p.jobKey || p.until !== undefined).map(([pr, p]) => [pr, p.head])));
      for (const pr of handled ?? []) parked.delete(pr);
    } catch (e) { deps.ledger({ event: 'train.green-intake-error', error: String(e) }); }
  };
  // TRAIN-SERVE-STALL-WATCHDOG (12-10 05:47 KST HQ Wi-Fi drop: the worker sat 2h8m on one await that never settled — no socket · no
  // child · main thread idle in kevent · 0 lands · only a hand kill brought it back). Every await of the loop beats first (progress ⊕
  // the stage it now waits on); an unref'd timer outside the loop sees a beat older than intake.stall_sec with no train in flight →
  // cars held only in memory go back to the queue file (the upgrade-restart requeue) → one `train.serve-stall` row → exit 75 (launchd
  // KeepAlive). A refused requeue stays (exiting would lose those cars) and tries again on the next check.
  // 세 얼굴: 관측 = train.jsonl `train.serve-stall` (stage · quietSec) · 판단 근거 = beat age ⊕ intake.stall_sec ⊕ inFlight 0 ·
  //          수복과 인계 = requeue ⊕ exit 75 → a fresh serve re-reads the queue file · TRAIN-MANAGER reads the stage.
  let beatAt = Date.now(); let stage = 'start'; let stalled = false; let externalScan = false;
  // PICK-TIME: where the time between two trains went, by step, in the row of the next train.
  let spent: Record<string, number> = {};
  const beat = (at: string) => { const t = Date.now(); spent[stage] = (spent[stage] ?? 0) + t - beatAt; beatAt = t; stage = at; };
  const stallMs = (policy.intake.stallSec ?? 0) * 1000;
  // a one-shot timer re-armed per check (not a resident setInterval — SETINTERVAL-HIDDEN-SCHED-RATCHET) · unref'd · cleared on return
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const everyMs = Math.max(50, Math.min(stallMs / 4, 30_000));
  const arm = () => { watchdog = setTimeout(check, everyMs); (watchdog as { unref?: () => void }).unref?.(); };
  function check(): void {
    if (stalled) return;
    let quietMs = Date.now() - beatAt;
    // An isolated read may never settle while the loop continues to beat. Restart only when
    // no other queued car can make progress; otherwise the stuck PR must not stop the line.
    if (!externalScan && !inFlight.size && unparkReads.size) {
      try {
        const available = deps.queue.read().some(q => !parked.has(q.pr) && !busyPrs.has(q.pr));
        const oldest = unparkReads.oldest;
        if (!available && Date.now() - oldest >= stallMs) { quietMs = Date.now() - oldest; stage = 'unpark'; }
      } catch { /* an unreadable queue cannot prove the line is idle */ }
    }
    if (externalScan || inFlight.size || quietMs < stallMs) { arm(); return; }
    const back = [...parked].filter(([, p]) => !p.queued).map(([pr, p]) => ({ pr, note: retryNote(`requeued: serve stall-restart (was parked: ${p.why})`, p.stackParent, p.p0, p.memo) }));
    try { deps.queue.requeue([...unwritten, ...back]); unwritten.length = 0; } catch (e) {
      deps.ledger({ event: 'train.serve-stall-requeue-error', stage, prs: back.map((b) => b.pr), error: String(e).slice(0, 300) });
      arm();
      return;
    }
    for (const b of back) parked.delete(b.pr);
    stalled = true;
    const row = { event: 'train.serve-stall', stage, quietSec: Math.round(quietMs / 1000), stallSec: stallMs / 1000, requeued: back.map((b) => b.pr),
      repairing: [...repairing], next: { owner: 'TRAIN-MANAGER', action: `exit 75 → launchd restart · find the await at «${stage}» that never settled` } };
    deps.ledger(row);
    (deps.onStall ?? (() => process.exit(75)))(row);
  }
  let unparkReading = null as { at: number; done: Promise<void> } | null;
  // 12-26: unpark took up to 30 s before a 33 s pick; let one reading continue beside it.
  const watchedUnpark = async (due?: ReadonlySet<number>) => {
    beat('unpark');
    unparkReading ??= { at: Date.now(), done: unpark(due).catch(e => { deps.ledger({ event: 'train.unpark-error', error: String(e).slice(0, 300) }); }).finally(() => { unparkReading = null; }) };
    const { at, done } = unparkReading, waitSec = policy.intake.pickWaitsIntakeSec ?? 0;
    if (!(waitSec > 0) || (stallMs > 0 && Date.now() - at >= stallMs)) await done;
    else {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The pick waits for the parked PRs pick_waits_intake_sec in all, then goes without them.
      await Promise.race([done, new Promise<void>(r => { timer = setTimeout(r, Math.max(0, at + waitSec * 1000 - Date.now())); })]);
      clearTimeout(timer);
    }
  };
  let reading: { readonly at: number; readonly done: Promise<void> } | null = null;
  const watchedIntake = async () => {
    beat('intake');
    if (!inFlight.size && stallMs > 0 && deps.greenIntake) {
      const back = [...parked].filter(([, p]) => !p.queued).map(([pr, p]) => ({ pr, note: retryNote(`requeued: serve stall-restart (was parked: ${p.why})`, p.stackParent, p.p0, p.memo) }));
      externalScan = !!deps.handoff?.scanStart;
      deps.handoff?.scanStart?.([...unwritten, ...back], [...repairing]);
    }
    // PICK-NEED-NOT-WAIT-FOR-THE-INTAKE (12-24 15:12: the reading of the new receipts took 54-58 s of every pick, and one PR lands at a time): a
    // reading that is not ready after pick_waits_intake_sec goes on behind the pick, which takes from the line as it stands. One reading at a
    // time. One that is older than stall_sec is waited for again, so the watchdog sees it.
    const waitSec = policy.intake.pickWaitsIntakeSec ?? 0;
    reading ??= { at: Date.now(), done: intake().catch(() => {}).finally(() => { reading = null; }) };
    const { at, done } = reading;
    try {
      if (!(waitSec > 0) || (stallMs > 0 && Date.now() - at >= stallMs)) await done;
      else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        // One reading is waited for pick_waits_intake_sec in all, however many looks a round takes at it.
        await Promise.race([done, new Promise<void>(r => { timer = setTimeout(r, Math.max(0, at + waitSec * 1000 - Date.now())); })]);
        clearTimeout(timer);
      }
    } finally { deps.handoff?.scanEnd?.(); externalScan = false; }
    if (!deps.handoff?.scanStart && stallMs > 0 && !stalled && !inFlight.size && Date.now() - beatAt >= stallMs) check();
  };
  if (stallMs > 0) arm();
  let retirement: UpgradePending | null = null;
  let holdingComposition: string | null = null;
  let holdError: string | null = null;
  const firstSeen = new Map<number, number>();
  const publishDemand = () => {
    if (deps.publishDemand) {
      try {
        const at = now();
        const waiting = deps.queue.read().filter(q => !isRepairParkedNote(q.note, at) && !busyPrs.has(q.pr));
        const ids = new Set(waiting.map(q => q.pr));
        for (const pr of firstSeen.keys()) if (!ids.has(pr)) firstSeen.delete(pr);
        for (const pr of ids) if (!firstSeen.has(pr)) firstSeen.set(pr, at);
        const oldest = ids.size ? Math.max(...[...ids].map(pr => Math.max(0, at - firstSeen.get(pr)!))) / 60000 : null;
        deps.publishDemand(ids.size, oldest, at);
      } catch (e) { deps.ledger({ event: 'train.demand-error', error: String(e).slice(0, 300) }); }
    }
  };
  let parkKpiAt = -Infinity;
  try {
  for (;;) {
    if (parked.size && now() - parkKpiAt >= 60_000) {
      const observedAt = now();
      deps.ledger({ event: 'train.park-kpi', cars: [...parked].map(([pr, p]) => ({ pr, why: p.why, ageSec: p.at === undefined ? null : Math.max(0, Math.floor((observedAt - p.at) / 1000)) })) });
      parkKpiAt = observedAt;
    }
    if (deps.stateRoot) {
      (require('../../kit/watchdog-plane/index.js') as typeof import('../../kit/watchdog-plane/index.js'))
        .recordCoreLoopBeatSafe('train-serve', { stateRoot: deps.stateRoot, at: new Date(now()), saw: sum.trains });
    }
    beat('tick');
    noteAsides();
    noteParkedKpi();
    giveBack([]);
    publishDemand();
    let picked = false;
    // tick boundary (and between two picks, below): where an upgrade is noticed (a train · a land · a push · a repair is never cut)
    let upgrade: UpgradePending | null = retirement;
    try { upgrade ??= deps.upgrade?.pending() ?? null; } catch (e) { deps.ledger({ event: 'train.upgrade-error', error: String(e).slice(0, 300) }); }
    draining = !!upgrade;
    if (upgrade) {
      if (!deps.handoff && unparkReading) { beat('unpark'); await unparkReading.done; }
      if (deps.handoff && !retirement && inFlight.size === checking.size && !repairing.size) {
        // The successor reads the queue file: a car that is only in this memory would be in neither place.
        if (!giveBack([])) {
          beat('drain-requeue-wait');
          await deps.wait(policy.intake.idleSec * 1000);
          continue;
        }
        beat('handoff-release');
        const checks = [...checking.values()];
        const accepted = await deps.handoff.release(upgrade, reservations());
        if (!accepted) continue;
        deps.ledger({ event: 'train.upgrade-checks', ...upgrade, checks });
        retirement = upgrade;
      }
      if (!inFlight.size && !repairing.size) {
        // parked cars live in memory only — out of the queue file (an intake review hold never left it): put them back so the
        // new process sees them (it re-parks what still holds)
        const back = [...parked].filter(([, p]) => !p.queued).map(([pr, p]) => ({ pr, note: retryNote(`requeued: serve upgrade-restart (was parked: ${p.why})`, p.stackParent, p.p0, p.memo) }));
        let requeued = false;
        try { deps.queue.requeue([...unwritten, ...back]); unwritten.length = 0; requeued = true; } catch (e) { deps.ledger({ event: 'train.upgrade-requeue-error', prs: back.map((b) => b.pr), error: String(e).slice(0, 300) }); }
        if (requeued) {
          for (const b of back) parked.delete(b.pr);
          deps.upgrade!.restart({ requeued: back.map((b) => b.pr) });
          return { ...sum, upgrade };
        }
        // the queue file refused: exiting would lose these cars — stay draining, try again next tick
        beat('drain-requeue-wait');
        await deps.wait(policy.intake.idleSec * 1000);
        continue;
      }
      // TRAIN-DRAIN-RELEASE (12-09): a draining scheduler never unparks or boards, so a parked car whose backoff is over (or that
      // waits for a repair, which no longer starts here) goes back to the queue now — not at the last train's end — and the
      // successor's reservation shrinks with every finished train (a long drain no longer starves it into 1-car trains).
      if (deps.handoff?.update) {
        const due = [...parked].filter(([, p]) => p.until === undefined || now() >= p.until);
        const back = due.filter(([, p]) => !p.queued).map(([pr, p]) => ({ pr, note: retryNote(`requeued: serve upgrade drain (was parked: ${p.why})`, p.stackParent, p.p0, p.memo) }));
        let given = true;
        if (back.length) {
          try { deps.queue.requeue(back); } catch (e) { given = false; deps.ledger({ event: 'train.upgrade-requeue-error', prs: back.map((b) => b.pr), error: String(e).slice(0, 300) }); }
        }
        if (given && due.length) {
          for (const [pr] of due) parked.delete(pr);
          deps.ledger({ event: 'train.drain-release', prs: due.map(([pr]) => pr), requeued: back.map((b) => b.pr) });
        }
        deps.handoff.update(reservations());
      }
      // draining: no new boarding · no new repair · no stack release — wait for what is in flight
      beat('drain-wait');
      if (inFlight.size) await Promise.race([...inFlight, deps.wait(policy.intake.idleSec * 1000)]);
      else await deps.wait(policy.intake.idleSec * 1000);
      continue;
    }
    beat('departure-lease');
    const tickLease = departureDecision(deps);
    if (tickLease?.run === false) {
      if (tickLease.drillDrainMs === 0) {
        for (const drain of drillRuns) {
          if (drain.lease.drill_run_id === tickLease.drill_run_id && drain.lease.generation === tickLease.generation) drain.abort();
        }
      }
      if (tickLease.releaseReady && tickLease.releaseDrill
        && (tickLease.drillHeartbeatPid === undefined || tickLease.drillHeartbeatPid === process.pid) && !inFlight.size && !repairing.size && !deps.handoff?.reserve().prs.length) {
        try {
          tickLease.releaseDrill(process.pid);
          deps.ledger({ event: 'train.dr-drill-released', drill_run_id: tickLease.drill_run_id, generation: tickLease.generation });
        } catch (e) {
          deps.ledger({ event: 'train.dr-drill-release-error', drill_run_id: tickLease.drill_run_id, error: String(e) });
        }
      }
      if (!inFlight.size && deps.stop?.() && giveBack([])) return sum;
      await Promise.race([...inFlight, deps.wait(policy.intake.idleSec * 1000)]);
      continue;
    }
    deps.handoff?.intake(deps.boardingVerdicts);
    const designatedTick = tickLease?.reason === 'dr-drill-designated';
    if (!designatedTick) {
      await watchedIntake();
      if (deps.staleEvict) {
        beat('stale-evict');
        try {
          // an evicted car may sit parked in memory (a backoff hold): it leaves with its queue line
          for (const pr of await deps.staleEvict(new Set([...busyPrs, ...repairing]))) parked.delete(pr);
        } catch (e) { deps.ledger({ event: 'train.stale-evict-error', error: String(e).slice(0, 300) }); }
      }
      endedLeave();
      try { deps.stacks?.(new Set(deps.handoff?.reserve().prs)); } catch (e) { deps.ledger({ event: 'train.stack-error', error: String(e).slice(0, 300) }); }
      policy = deps.currentPolicy?.() ?? policy; // first: a waiting car wakes for the values as they are now
      await watchedUnpark();
      noteAsides();
      noteParkedKpi();
      try { kickRepairs(); } catch (e) { deps.ledger({ event: 'train.repair-error', error: String(e).slice(0, 300) }); }
    }
    const workers = deps.workers?.() ?? policy.intake.workers;
    let upgradeSeen = false;
    const askUpgrade = () => {
      try { upgradeSeen = (deps.upgrade?.pending() ?? null) !== null; } catch (e) { deps.ledger({ event: 'train.upgrade-error', error: String(e).slice(0, 300) }); }
      return upgradeSeen;
    };
    const extra = () => riding.size + (!laneFull() && deps.individual?.available(policy) ? 1 : 0);
    const noRoom = new Set<number>(); // PRs without a check while the desk is full: those behind them get the look until a train has left
    while (inFlight.size < (designatedTick ? 1 : workers + extra())) {
      // Let the event loop breathe before each pick (12-04 14:2x live: resolve is synchronous git and a conflict-only train
      // settles in microtasks, so back-to-back picks never yielded — finished shard children sat unreaped 6+ min, checks stalled).
      beat('pick-yield');
      await new Promise<void>((r) => setImmediate(r));
      await new Promise<void>((r) => setImmediate(r)); // the second turn reads what came in, such as «a new worker is ready»
      // SERVE-UPGRADE-PICK-LOOP (12-07 13:26 live: 10+ min after a new install, 0 upgrade rows): with a long queue, trains finish
      // while the next pick resolves, so inFlight never reaches `workers` and the pick loop never returned to the tick top — the
      // upgrade was never asked. Between two picks is a tick boundary too (nothing boarding · no land is cut): ask here as well.
      if (askUpgrade()) break;
      let compositionHold: { reason: string; until?: string } | null = null;
      try { compositionHold = deps.compositionHold?.() ?? null; holdError = null; } catch (e) {
        // An unreadable hold is unknown, not absent: stop boarding until it can be read.
        const error = String(e).slice(0, 300);
        if (holdError !== error) { holdError = error; deps.ledger({ event: 'train.composition-hold-error', error }); }
        break;
      }
      if (compositionHold) {
        if (holdingComposition !== compositionHold.reason) { holdingComposition = compositionHold.reason; deps.ledger({ event: 'train.composition-hold', reason: compositionHold.reason.slice(0, 200), ...(compositionHold.until ? { until: compositionHold.until } : {}), inFlight: inFlight.size }); }
        break;
      }
      if (holdingComposition !== null) { holdingComposition = null; deps.ledger({ event: 'train.composition-resume' }); }
      if (!designatedTick) { await watchedIntake(); if (picked) await wakeBetweenPicks(); }
      // UPGRADE-STOPS-BOARDING (12-23 15:12: the new install's worker was ready at once, the old one read its intake and picked for four more
      // minutes, boarded eight cars and held the queue six minutes longer): what became ready meanwhile stops this pick, here and at the take.
      if (askUpgrade()) break;
      const priority = new Set<number>(); const memos = new Map<number, string>();
      const reserved = deps.handoff?.reserve();
      const files = reserved?.files.length ? new Set([...busyFiles, ...reserved.files]) : busyFiles;
      // A busy queue may never return to the outer tick. Recheck capacity after the yield and intake.
      policy = deps.currentPolicy?.() ?? policy;
      if (!designatedTick && inFlight.size >= policy.intake.workers + extra()) break;
      // Completed trains may keep the loop below worker capacity for many signal periods.
      if (picked) publishDemand();
      beat('pick');
      const notes = new Map<number, string>();
      let boardingLease: DepartureLease | undefined;
      // DR needs a separate departure fence per PR. Keep any other cars in the queue.
      const pickPolicy = tickLease?.reason === 'dr-drill-designated'
        ? { ...policy, train: { ...policy.train, maxCars: 1, minCars: 1 },
          classes: { scene: { ...policy.classes.scene, maxCars: 1 }, hub: { ...policy.classes.hub, maxCars: 1 } } }
        : policy;
      let individual = false, stoodBack = false;
      const choose = (free: Car[]) => {
        if (designatedTick || laneFull() || !deps.individual) return free;
        const ready = deps.individual.select(free.filter(car => !car.missionCell), pickPolicy);
        // Beside a ride only the cars in front of the first one that goes alone: it gets the lane when the rides are over, not behind a stream of others.
        const lone = riding.size ? ready.findIndex(car => !(deps.individual!.beside?.(car, pickPolicy) ?? false)) : -1;
        if (lone >= 0) for (const car of ready.splice(lone)) { noRoom.add(car.pr); stoodBack = true; }
        if (ready.length) { individual = true; return ready; }
        return inFlight.size >= Math.min(workers, policy.intake.workers) ? [] : lone < 0 ? free : free.filter(car => !noRoom.has(car.pr));
      };
      // MEASURED-BEFORE-IT-BOARDS: a car without a check for today's main leaves its seat to another one, here and not after the ride.
      const measured = (free: Car[]): ReadonlySet<number> => {
        const waits = designatedTick ? undefined : deps.individual?.unmeasured?.(free, pickPolicy, laneFull());
        for (const car of free) {
          const jobKey = waits?.get(car.pr);
          if (jobKey === undefined) continue;
          stoodBack = true;
          if (!jobKey) { noRoom.add(car.pr); continue; } // the desk is full: it stands in the line and is asked for at a later pick
          const why = `cheap-check waits before boarding: ${jobKey}`, until = now() + policy.intake.holdBackoffSec * 1000;
          parked.set(car.pr, { at: now(), jobKey, queued: true, head: car.head, why, stackParent: car.stackParent, p0: priority.has(car.pr), memo: memos.get(car.pr), until });
          sum.parked.push(car.pr);
          deps.ledger({ event: 'train.parked', pr: car.pr, head: car.head, jobKey, why: `hold: ${why}`, until: new Date(until).toISOString() });
        }
        return new Set(waits?.keys());
      };
      const train = await pickTrain(deps, pickPolicy, files, new Set([...busyPrs, ...parked.keys(), ...noRoom, ...(reserved?.prs ?? [])]), (h) => {
        if (parked.has(h.pr)) return;
        if (judgedWhy(h.why)) { // it waits for the share, a named kind or a new head, not for a clock
          parked.set(h.pr, { at: now(), head: h.head, why: h.why, until: Infinity, queued: true });
          sum.parked.push(h.pr);
          deps.ledger({ event: 'train.parked', pr: h.pr, head: h.head, why: h.why.slice(0, 160) });
          return;
        }
        const until = now() + policy.intake.holdBackoffSec * 1000;
        if (h.jobKey) { parked.set(h.pr, { at: now(), head: h.head, why: h.why.slice(0, 120), until, queued: true, jobKey: h.jobKey, regate: true }); return; } // its row is written: train.receipt-regate
        parked.set(h.pr, { at: now(), head: h.head, why: h.why.slice(0, 120), until, queued: true, intakeHold: true }); readAt.set(h.pr, { head: h.head, at: now() });
        sum.parked.push(h.pr);
        // REVIEW-HOLD-PARK-DEDUPE (12-10): the backoff re-read finding the same hold on the same head is not a new refusal —
        // #44321 · #44630 wrote a fresh `train.parked` every 10 min for hours and the landing audit ranked «review-hold» #1.
        // The first park of a PR@head@why is `train.parked`; each re-read that finds it unchanged is `train.park-renew`.
        const key = `${h.head}|${h.why.slice(0, 160)}`;
        const renew = intakeHeld.get(h.pr) === key;
        intakeHeld.set(h.pr, key);
        deps.ledger({ event: renew ? 'train.park-renew' : 'train.parked', pr: h.pr, head: h.head, why: `${HOLD_PREFIX}${h.why.slice(0, 160)}`, until: new Date(until).toISOString() });
      }, (lines) => {
        for (const line of lines) {
          notes.set(line.pr, line.note);
          if (isP0Line(line)) priority.add(line.pr);
          const memo = operatorMemo(line.note);
          if (memo) memos.set(line.pr, memo);
        }
      }, () => {
        if (askUpgrade()) return false;
        // Intake and resolution can await; a composition hold may arrive before dequeue.
        try { if (deps.compositionHold?.()) return false; } catch (e) {
          const error = String(e).slice(0, 300);
          if (holdError !== error) { holdError = error; deps.ledger({ event: 'train.composition-hold-error', error }); }
          return false;
        }
        const current = boardingLease = departureDecision(deps);
        return !current || (current.run && current.drillDrainMs !== 0 && current.reason === tickLease?.reason
          && current.generation === tickLease.generation && current.drill_run_id === tickLease.drill_run_id
          && current.drillExpiresAt === tickLease.drillExpiresAt);
      }, designatedTick, peers, choose, [], new Set(completed.keys()), measured);
      if (!train.length) { if (stoodBack && !designatedTick) continue; break; } // the ones behind them get the look
      beat('launch');
      deps.ledger({ event: 'train.pick-time', prs: train.map(c => c.pr), ms: Object.fromEntries(Object.entries(spent).filter(([, ms]) => ms >= 1000)) });
      spent = {};
      if (!launch(train, pickPolicy, priority, memos, boardingLease, individual)) break;
      noRoom.clear();
      for (const car of train) aboardHeads.set(car.pr, boardingIdentity(car.head, notes.get(car.pr)));
      if (boardingLease?.reason.startsWith('dr-drill-takeover-')) noteTakeover(boardingLease);
      picked = true;
    }
    if (upgradeSeen) continue; // the tick top drains (waits for what is in flight)
    // stop() is asked only when nothing is in flight (a finishing train may requeue cars).
    if (!inFlight.size && deps.stop?.() && giveBack([])) return sum;
    if (picked && inFlight.size && inFlight.size < workers) {
      beat('in-flight');
      await Promise.race([...inFlight, new Promise<void>((r) => setImmediate(r))]);
      if (!inFlight.size && deps.stop?.() && giveBack([])) return sum;
    }
    const wake = deps.handoff ? [deps.handoff.wake] : [];
    // Even a full train must report unchanged waits while its checks are in flight.
    if (inFlight.size < workers || deps.handoff || deps.greenIntake || deps.asides) wake.push(deps.wait(policy.intake.idleSec * 1000));
    if (unparkReading) wake.push(unparkReading.done);
    if (reading) wake.push(reading.done); // what it found is looked at once it is there
    beat('idle-wait');
    if (inFlight.size || wake.length) await Promise.race([...inFlight, ...wake]);
  }
  } finally { draining = true; stalled = true; if (watchdog) clearTimeout(watchdog); }
}

if (import.meta.main) {
  const [file, pr, ...note] = process.argv.slice(2);
  const result = enqueueCanonical(file ?? '', { pr: Number(pr), note: note.join(' ') });
  console.log(result.reason);
  if (!result.ok) process.exitCode = 1;
}
