// GRID-OF-GRIDS: three (or more) captains on distinct servers with distinct subscriptions share one large job.
// Observe = shared job state + union-receipts.jsonl · judge = per-piece lease epoch, distinct hosts/subscriptions, 0 duplicate executions ·
// recover = explicit stop or lease expiry releases only unfinished leased pieces back to pending for surviving captains to finish.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withFileLockSync } from '../../storage/file-lock.js';
import { appendReceiptRow } from '../receipt/index.js';
import { runCaptain, sameFileGroups, type ChunkLease, type GridAnswer } from './captain.js';
import { envelopeId, type GridReceipt, type WorkEnvelope } from './envelope.js';

const PLAIN_NAME = /^[\w-]{1,80}$/u;

export interface SharedCaptainSlot {
  readonly captain: string;
  readonly host: string;
  readonly subscription: string;
  status: 'active' | 'stopped' | 'finished';
  stoppedAt?: number;
  stopReason?: string;
}

export interface SharedPieceState {
  readonly envelopeId: string;
  status: 'pending' | 'leased' | 'done' | 'stuck';
  captain?: string;
  host?: string;
  subscription?: string;
  leaseEpoch?: number;
  leaseUntil?: number;
  attempts: number;
  executions: number;
  completions: number;
  head?: string;
  settled?: string;
  why?: string;
}

export interface SharedGridJob {
  readonly schema: 'grid-shared-job@1';
  readonly jobId: string;
  readonly base: string;
  readonly until: number;
  readonly tries: number;
  readonly minHosts: number;
  readonly minSubscriptions: number;
  readonly envelopes: readonly WorkEnvelope[];
  readonly groups: readonly (readonly string[])[];
  epochSeq: number;
  readonly captains: Record<string, SharedCaptainSlot>;
  readonly pieces: Record<string, SharedPieceState>;
  receiptWritten?: boolean;
  receipt?: SharedGridReceipt;
}

export interface SharedGridReceipt {
  readonly kind: 'grid.shared-job';
  readonly jobId: string;
  readonly status: 'PASS';
  readonly piecesTotal: number;
  readonly piecesDone: number;
  readonly duplicateWork: number;
  readonly hosts: readonly string[];
  readonly subscriptions: readonly string[];
  readonly captains: readonly { readonly captain: string; readonly host: string; readonly subscription: string; readonly status: SharedCaptainSlot['status'] }[];
  readonly stoppedCaptains: readonly string[];
  readonly at: string;
}

export interface SharedJobSpec {
  readonly jobId: string;
  readonly base: string;
  readonly until: number;
  readonly tries: number;
  readonly minHosts: number;
  readonly minSubscriptions: number;
  readonly envelopes: readonly WorkEnvelope[];
}

export const sharedJobPath = (root: string, jobId: string): string => {
  if (!PLAIN_NAME.test(jobId)) throw new Error('shared jobId must be a plain name');
  return join(root, 'loop-agents', 'grid', 'shared', `${jobId}.json`);
};

function readJobUnlocked(file: string): SharedGridJob | null {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as SharedGridJob;
}

function writeJobAtomic(file: string, job: SharedGridJob): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(job));
  renameSync(tmp, file);
}

function withJobLock<T>(root: string, jobId: string, fn: (file: string) => T): T {
  const file = sharedJobPath(root, jobId);
  mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(`${file}.lock`, () => fn(file));
}

/** Initialize a shared job idempotently. Never resets an already-created job of the same jobId. */
export function initSharedJob(root: string, spec: SharedJobSpec): SharedGridJob {
  if (!PLAIN_NAME.test(spec.jobId)) throw new Error('shared jobId must be a plain name');
  if (!spec.envelopes.length) throw new Error('shared job requires at least one envelope');
  if (!Number.isSafeInteger(spec.tries) || spec.tries < 1) throw new Error('tries must be >= 1');
  if (!Number.isSafeInteger(spec.minHosts) || spec.minHosts < 1) throw new Error('minHosts must be >= 1');
  if (!Number.isSafeInteger(spec.minSubscriptions) || spec.minSubscriptions < 1) throw new Error('minSubscriptions must be >= 1');

  return withJobLock(root, spec.jobId, file => {
    const existing = readJobUnlocked(file);
    if (existing) {
      if (existing.base !== spec.base) throw new Error(`shared job ${spec.jobId} already exists with a different base`);
      return existing;
    }
    const seen = new Set<string>();
    const envelopes = spec.envelopes.filter(e => {
      const id = envelopeId(e);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    const groups = sameFileGroups(envelopes).map(g => g.map(e => envelopeId(e)));
    const pieces: Record<string, SharedPieceState> = {};
    for (const e of envelopes) {
      const id = envelopeId(e);
      pieces[id] = { envelopeId: id, status: 'pending', attempts: 0, executions: 0, completions: 0 };
    }
    const job: SharedGridJob = {
      schema: 'grid-shared-job@1',
      jobId: spec.jobId,
      base: spec.base,
      until: spec.until,
      tries: spec.tries,
      minHosts: spec.minHosts,
      minSubscriptions: spec.minSubscriptions,
      envelopes,
      groups,
      epochSeq: 0,
      captains: {},
      pieces,
    };
    writeJobAtomic(file, job);
    return job;
  });
}

export function readSharedJob(root: string, jobId: string): SharedGridJob | null {
  return withJobLock(root, jobId, file => readJobUnlocked(file));
}

/** Register a captain on a server with its subscription. Refuses duplicate active hosts. */
export function registerSharedCaptain(
  root: string,
  jobId: string,
  slot: { readonly captain: string; readonly host: string; readonly subscription: string },
): SharedCaptainSlot {
  if (!PLAIN_NAME.test(slot.captain)) throw new Error('captain must be a plain name');
  if (!slot.host.trim() || !slot.subscription.trim()) throw new Error('captain requires non-empty host and subscription');
  return withJobLock(root, jobId, file => {
    const job = readJobUnlocked(file);
    if (!job) throw new Error(`shared job ${jobId} not found`);
    const conflict = Object.values(job.captains).find(c => c.captain !== slot.captain && c.status === 'active' && c.host === slot.host);
    if (conflict) throw new Error(`host ${slot.host} is already held by active captain ${conflict.captain}`);
    const existing = job.captains[slot.captain];
    if (existing) return existing;
    const created: SharedCaptainSlot = {
      captain: slot.captain,
      host: slot.host,
      subscription: slot.subscription,
      status: 'active',
    };
    job.captains[slot.captain] = created;
    writeJobAtomic(file, job);
    return created;
  });
}

export interface ClaimResult {
  readonly claimed: readonly WorkEnvelope[];
  readonly leaseEpoch: number;
  readonly leaseUntil: number;
  readonly remainingPending: number;
  readonly expired?: boolean;
}

/** Atomically claim up to `maxGroups` pending same-file groups for an active captain. */
export function claimSharedWork(
  root: string,
  jobId: string,
  captain: string,
  opts: { readonly now: number; readonly leaseMs: number; readonly maxGroups?: number },
): ClaimResult {
  if (!(opts.leaseMs > 0)) throw new Error('leaseMs must be positive');
  const maxGroups = Math.max(0, Math.floor(opts.maxGroups ?? 1));
  return withJobLock(root, jobId, file => {
    const job = readJobUnlocked(file);
    if (!job) throw new Error(`shared job ${jobId} not found`);
    const slot = job.captains[captain];
    if (!slot || slot.status !== 'active') {
      return { claimed: [], leaseEpoch: 0, leaseUntil: 0, remainingPending: Object.values(job.pieces).filter(p => p.status === 'pending').length };
    }
    if (opts.now >= job.until) {
      return { claimed: [], leaseEpoch: 0, leaseUntil: 0, remainingPending: Object.values(job.pieces).filter(p => p.status === 'pending').length, expired: true };
    }

    // Expire any stale leases before claiming.
    let changed = false;
    for (const p of Object.values(job.pieces)) {
      if (p.status === 'leased' && (p.leaseUntil ?? 0) <= opts.now) {
        p.status = 'pending';
        delete p.captain;
        delete p.host;
        delete p.subscription;
        delete p.leaseEpoch;
        delete p.leaseUntil;
        changed = true;
      }
    }

    const claimedIds: string[] = [];
    const leaseUntil = Math.min(job.until, opts.now + opts.leaseMs);
    let groupsTaken = 0;
    const epoch = ++job.epochSeq;

    for (const group of job.groups) {
      if (groupsTaken >= maxGroups) break;
      if (group.every(id => job.pieces[id]?.status === 'pending')) {
        for (const id of group) {
          const piece = job.pieces[id]!;
          piece.status = 'leased';
          piece.captain = captain;
          piece.host = slot.host;
          piece.subscription = slot.subscription;
          piece.leaseEpoch = epoch;
          piece.leaseUntil = leaseUntil;
          claimedIds.push(id);
        }
        groupsTaken++;
        changed = true;
      }
    }

    if (changed) writeJobAtomic(file, job);
    const byId = new Map(job.envelopes.map(e => [envelopeId(e), e]));
    const claimed = claimedIds.map(id => byId.get(id)!);
    const remainingPending = Object.values(job.pieces).filter(p => p.status === 'pending').length;
    return { claimed, leaseEpoch: epoch, leaseUntil, remainingPending };
  });
}

/** Renew active leases held by `captain`. Returns the new leaseUntil, or null if stopped/expired. */
export function renewSharedLease(
  root: string,
  jobId: string,
  captain: string,
  leaseEpoch: number,
  now: number,
  leaseMs: number,
): number | null {
  return withJobLock(root, jobId, file => {
    const job = readJobUnlocked(file);
    if (!job) return null;
    const slot = job.captains[captain];
    if (!slot || slot.status !== 'active' || now >= job.until || !(leaseMs > 0)) return null;
    const nextUntil = Math.min(job.until, now + leaseMs);
    let renewed = false;
    for (const p of Object.values(job.pieces)) {
      if (p.status === 'leased' && p.captain === captain && p.leaseEpoch === leaseEpoch) {
        p.leaseUntil = nextUntil;
        renewed = true;
      }
    }
    if (renewed) writeJobAtomic(file, job);
    return renewed ? nextUntil : null;
  });
}

/** Record an execution attempt on a leased piece. Rejects duplicate execution if already done or lease is stale. */
export function recordSharedExecution(root: string, jobId: string, captain: string, id: string, leaseEpoch: number): boolean {
  return withJobLock(root, jobId, file => {
    const job = readJobUnlocked(file);
    if (!job) return false;
    const slot = job.captains[captain];
    const p = job.pieces[id];
    if (!slot || slot.status !== 'active' || !p || p.status !== 'leased' || p.captain !== captain || p.leaseEpoch !== leaseEpoch) {
      return false;
    }
    p.executions += 1;
    writeJobAtomic(file, job);
    return true;
  });
}

export type ReportStatus = 'accepted' | 'already-done' | 'late' | 'unknown' | 'retried' | 'stuck';

/** Settle a piece result from a captain. Late or duplicate reports never overwrite completed work. */
export function reportSharedPiece(
  root: string,
  jobId: string,
  report: {
    readonly captain: string;
    readonly envelopeId: string;
    readonly leaseEpoch: number;
    readonly settled: 'taken' | 'answered' | 'agreed' | 'again' | 'stuck' | 'lost' | 'said';
    readonly head?: string;
    readonly why?: string;
  },
): ReportStatus {
  return withJobLock(root, jobId, file => {
    const job = readJobUnlocked(file);
    if (!job) return 'unknown';
    const p = job.pieces[report.envelopeId];
    if (!p) return 'unknown';
    if (p.status === 'done') return 'already-done';
    const slot = job.captains[report.captain];
    if (!slot || slot.status !== 'active' || p.status !== 'leased' || p.captain !== report.captain || p.leaseEpoch !== report.leaseEpoch) {
      return 'late';
    }

    if (report.settled === 'taken' || report.settled === 'answered' || report.settled === 'agreed') {
      p.status = 'done';
      p.settled = report.settled;
      p.head = report.head;
      p.why = report.why;
      p.attempts += 1;
      p.completions += 1;
      delete p.leaseUntil;
      writeJobAtomic(file, job);
      return 'accepted';
    }

    if (report.settled === 'lost') {
      p.status = 'pending';
      delete p.captain;
      delete p.host;
      delete p.subscription;
      delete p.leaseEpoch;
      delete p.leaseUntil;
      writeJobAtomic(file, job);
      return 'retried';
    }

    p.attempts += 1;
    if (report.settled === 'stuck' || p.attempts >= job.tries) {
      p.status = 'stuck';
      p.settled = 'stuck';
      p.why = report.why ?? 'exhausted tries';
      delete p.leaseUntil;
      writeJobAtomic(file, job);
      return 'stuck';
    }

    p.status = 'pending';
    p.why = report.why;
    delete p.captain;
    delete p.host;
    delete p.subscription;
    delete p.leaseEpoch;
    delete p.leaseUntil;
    writeJobAtomic(file, job);
    return 'retried';
  });
}

/** Deliberately stop one captain and release only its unfinished leased pieces back to pending. */
export function stopSharedCaptain(root: string, jobId: string, captain: string, now: number, reason = 'stopped on purpose'): { readonly released: readonly string[] } {
  return withJobLock(root, jobId, file => {
    const job = readJobUnlocked(file);
    if (!job) throw new Error(`shared job ${jobId} not found`);
    const slot = job.captains[captain];
    if (!slot) throw new Error(`captain ${captain} is not registered on ${jobId}`);
    slot.status = 'stopped';
    slot.stoppedAt = now;
    slot.stopReason = reason;

    const released: string[] = [];
    for (const p of Object.values(job.pieces)) {
      if (p.status === 'leased' && p.captain === captain) {
        p.status = 'pending';
        delete p.captain;
        delete p.host;
        delete p.subscription;
        delete p.leaseEpoch;
        delete p.leaseUntil;
        released.push(p.envelopeId);
      }
    }
    writeJobAtomic(file, job);
    return { released };
  });
}

export interface SettleReceiptResult {
  readonly written: boolean;
  readonly alreadyWritten?: boolean;
  readonly reason?: string;
  readonly receipt?: SharedGridReceipt;
}

/** Write exactly one receipt to union-receipts.jsonl once all pieces are done with required host/subscription diversity. */
export function settleSharedJobReceipt(root: string, jobId: string, now: number): SettleReceiptResult {
  return withJobLock(root, jobId, file => {
    const job = readJobUnlocked(file);
    if (!job) return { written: false, reason: 'job not found' };
    if (job.receiptWritten && job.receipt) {
      return { written: false, alreadyWritten: true, receipt: job.receipt };
    }

    const pieces = Object.values(job.pieces);
    if (pieces.some(p => p.status === 'pending' || p.status === 'leased')) {
      return { written: false, reason: 'incomplete' };
    }
    if (pieces.some(p => p.status === 'stuck')) {
      return { written: false, reason: 'has stuck pieces' };
    }

    const duplicateWork = pieces.filter(p => p.completions !== 1).length;
    if (duplicateWork > 0) {
      return { written: false, reason: `duplicate or missing completions on ${duplicateWork} piece(s)` };
    }

    const hosts = [...new Set(pieces.map(p => p.host).filter((h): h is string => typeof h === 'string' && h.length > 0))].sort();
    const subscriptions = [...new Set(pieces.map(p => p.subscription).filter((s): s is string => typeof s === 'string' && s.length > 0))].sort();
    if (hosts.length < job.minHosts || subscriptions.length < job.minSubscriptions) {
      return {
        written: false,
        reason: `insufficient diversity: ${hosts.length}/${job.minHosts} hosts, ${subscriptions.length}/${job.minSubscriptions} subscriptions`,
      };
    }

    for (const c of Object.values(job.captains)) {
      if (c.status === 'active') c.status = 'finished';
    }

    const receipt: SharedGridReceipt = {
      kind: 'grid.shared-job',
      jobId: job.jobId,
      status: 'PASS',
      piecesTotal: pieces.length,
      piecesDone: pieces.filter(p => p.status === 'done').length,
      duplicateWork: 0,
      hosts,
      subscriptions,
      captains: Object.values(job.captains)
        .map(c => ({ captain: c.captain, host: c.host, subscription: c.subscription, status: c.status }))
        .sort((a, b) => a.captain.localeCompare(b.captain)),
      stoppedCaptains: Object.values(job.captains)
        .filter(c => c.status === 'stopped')
        .map(c => c.captain)
        .sort(),
      at: new Date(now).toISOString(),
    };

    appendReceiptRow(join(root, 'union-receipts.jsonl'), receipt as unknown as Record<string, unknown>);
    job.receiptWritten = true;
    job.receipt = receipt;
    writeJobAtomic(file, job);
    return { written: true, receipt };
  });
}

/** Drive one captain over a shared job using the real `runCaptain` loop on claimed slices. */
export async function runSharedCaptain(args: {
  readonly root: string;
  readonly jobId: string;
  readonly captain: string;
  readonly places: number;
  readonly leaseMs: number;
  readonly now: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  readonly execute: (group: readonly WorkEnvelope[], ctx: { readonly captain: string; readonly leaseEpoch: number }) => Promise<readonly GridAnswer[]>;
  readonly verify?: (receipt: GridReceipt, envelope: WorkEnvelope) => 'taken' | 'again' | 'stuck' | 'lost';
  readonly shouldStop?: () => boolean;
}): Promise<{ readonly done: number; readonly stopped: boolean }> {
  let done = 0;
  let sliceSeq = 0;
  // Avoid busy-polling while other captains finish work or their leases expire.
  const pause = args.wait ?? (ms => new Promise<void>(ok => { setTimeout(ok, ms); })); // wait between poll ticks while peers finish or leases expire

  for (;;) {
    if (args.shouldStop?.()) return { done, stopped: true };
    const job = readSharedJob(args.root, args.jobId);
    if (!job) return { done, stopped: false };
    const slot = job.captains[args.captain];
    if (!slot || slot.status !== 'active') return { done, stopped: true };

    const allSettled = Object.values(job.pieces).every(p => p.status === 'done' || p.status === 'stuck');
    if (allSettled || args.now() >= job.until) return { done, stopped: false };

    const claim = claimSharedWork(args.root, args.jobId, args.captain, {
      now: args.now(),
      leaseMs: args.leaseMs,
      maxGroups: Math.max(1, args.places),
    });

    if (!claim.claimed.length) {
      if (claim.expired) return { done, stopped: false };
      await pause(10);
      continue;
    }

    const lease: ChunkLease = {
      batch: `${args.jobId}-${args.captain}-${++sliceSeq}`,
      captain: args.captain,
      until: claim.leaseUntil,
      envelopes: claim.claimed,
    };

    const byId = new Map(claim.claimed.map(e => [envelopeId(e), e]));
    const result = await runCaptain({
      lease,
      places: args.places,
      now: args.now,
      renew: () => {
        if (args.shouldStop?.()) return null;
        return renewSharedLease(args.root, args.jobId, args.captain, claim.leaseEpoch, args.now(), args.leaseMs);
      },
      batch: async group => {
        if (args.shouldStop?.()) return [];
        const runnable: WorkEnvelope[] = [];
        for (const e of group) {
          if (recordSharedExecution(args.root, args.jobId, args.captain, envelopeId(e), claim.leaseEpoch)) {
            runnable.push(e);
          }
        }
        if (!runnable.length) return [];
        return args.execute(runnable, { captain: args.captain, leaseEpoch: claim.leaseEpoch });
      },
      settle: async receipt => {
        const env = byId.get(receipt.envelope)!;
        const outcome = args.verify
          ? args.verify(receipt, env)
          : receipt.complete
            ? 'taken'
            : 'again';
        const status = reportSharedPiece(args.root, args.jobId, {
          captain: args.captain,
          envelopeId: receipt.envelope,
          leaseEpoch: claim.leaseEpoch,
          settled: outcome,
          why: outcome === 'taken' ? undefined : 'verification did not prove all conditions',
        });
        if (status === 'late') return 'late';
        if (status === 'accepted') {
          done++;
          return 'taken';
        }
        if (status === 'already-done') return 'taken';
        if (status === 'stuck') return 'stuck';
        return 'again';
      },
    });

    if (result.stopped === 'lease-lost' && args.shouldStop?.()) {
      return { done, stopped: true };
    }
  }
}
