import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import type { UpgradePending } from '../../kit/serve-upgrade-watch/index.js';
import { remainingReservations, type BoardingIdentity, type BoardingVerdicts } from './boarding-verdict.js';
import type { QueueLine } from './queue.js';

export interface TrainReservations {
  identities?: Record<number, BoardingIdentity>;
  files: string[];
  prs: number[];
}

interface Transfer extends UpgradePending {
  releasedAt: number;
  reserved: TrainReservations;
}

type ToWorker =
  | { kind: 'start'; transfer?: Transfer }
  | { kind: 'retire'; upgrade: UpgradePending }
  | { kind: 'commit' }
  | { kind: 'released' }
  | { kind: 'retry' };

type FromWorker =
  | { kind: 'ready'; identity: string }
  | { kind: 'prepare'; upgrade: UpgradePending; versionDir: string }
  | { kind: 'retiring'; transfer: Transfer }
  | { kind: 'started' }
  | { kind: 'cancel' }
  | { kind: 'scan-start'; pid?: number; back: readonly QueueLine[]; repairing: readonly number[] }
  | { kind: 'scan-end' };

const emptyReservations = (): TrainReservations => ({ files: [], prs: [] });

/**
 * TRAIN-DRAIN-RELEASE (12-09): the transfer's reservation is the retiring worker's snapshot at release, held until it exits (12-08
 * drains 37–3947 s · the 18:06Z one held 27 PRs 2137 s → the successor composed 1-car trains). The retiring worker keeps a live row
 * next to the queue (`<queue>.handoff.json`) — what it still holds — through a file, because the supervisor that relays IPC is the
 * long-lived process an install never replaces. The successor takes the intersection: a live row only gives back, never reserves
 * a car or a file the transfer did not name. No row · another release's row · an unreadable row = the transfer (the old rule).
 */
type HandoffId = Pick<Transfer, 'from' | 'to' | 'releasedAt'>;
export function writeLiveReservations(file: string, id: HandoffId, reserved: TrainReservations): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ from: id.from, to: id.to, releasedAt: id.releasedAt, files: reserved.files, prs: reserved.prs }));
  renameSync(tmp, file);
}

export function liveReservations(transfer: HandoffId & { reserved: TrainReservations }, file: string): TrainReservations {
  let row: { from?: unknown; to?: unknown; releasedAt?: unknown; files?: unknown; prs?: unknown };
  try { row = JSON.parse(readFileSync(file, 'utf8')); } catch { return transfer.reserved; }
  if (!row || typeof row !== 'object' || row.from !== transfer.from || row.to !== transfer.to || row.releasedAt !== transfer.releasedAt
    || !Array.isArray(row.files) || !row.files.every(f => typeof f === 'string')
    || !Array.isArray(row.prs) || !row.prs.every(p => Number.isSafeInteger(p) && p > 0)) return transfer.reserved;
  const files = new Set(row.files); const prs = new Set(row.prs);
  return { files: transfer.reserved.files.filter((f) => files.has(f)), prs: transfer.reserved.prs.filter((p) => prs.has(p)) };
}

export type TrainMergeLockResult<T> = { ok: true; value: T } | { ok: false; reason: 'deadline' | 'aborted' };

/** Serialize landing across workers using the same kernel lock as the other landing lanes. */
export async function withTrainMergeLock<T>(file: string, run: (lockFd: number) => Promise<T>, options: {
  retryMs: number; timeoutMs: number; signal?: AbortSignal;
  now?: () => number; sleep?: (ms: number) => Promise<void>;
}): Promise<TrainMergeLockResult<T>> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const deadline = now() + options.timeoutMs;
  for (;;) {
    if (options.signal?.aborted) return { ok: false, reason: 'aborted' };
    const unlock = tryAdvisoryFileLock(file);
    if (unlock) {
      // A late acquire is not a grant: the deadline may have passed while this attempt was waiting.
      if (now() >= deadline) {
        unlock();
        return { ok: false, reason: 'deadline' };
      }
      try { return { ok: true, value: await run(unlock.fd) }; } finally { unlock(); }
    }
    const remaining = deadline - now();
    if (remaining <= 0) return { ok: false, reason: 'deadline' };
    await sleep(Math.min(options.retryMs, remaining));
  }
}

/** One supervisor owns the scheduling baton. A warming worker cannot access the
 * queue. A retiring worker only finishes its existing trains and repairs. */
export async function superviseTrainServe(o: {
  lock: string;
  versions: string;
  runningDir: string;
  runningId: string;
  /** Source-tree entry when there is no installed version to supervise. */
  directEntry?: string;
  /** Preserve the old direct-serve clean exit when supervision was not previously enabled. */
  preserveCleanExit?: boolean;
  args: string[];
  startupTimeoutMs: number;
  handoffTimeoutMs: number;
  stallSec?: number;
  requeueStalled?: (lines: readonly QueueLine[]) => void;
  ledger: (row: Record<string, unknown>) => void;
}): Promise<number> {
  const unlock = tryAdvisoryFileLock(o.lock);
  if (!unlock) throw new Error('land train scheduler already holds the queue serve lock');
  let active: ChildProcess | undefined;
  let retiring: ChildProcess | undefined;
  let warming: ChildProcess | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  let readyUpgrade: UpgradePending | undefined;
  let offered = false;
  let exitCode = 1;
  const stopScans = new Map<ChildProcess, () => boolean>();
  let done!: () => void;
  const stopped = new Promise<void>(resolve => { done = resolve; });
  const send = (child: ChildProcess | undefined, message: ToWorker) => {
    if (child?.connected) child.send(message, error => {
      if (error) o.ledger({ event: 'train.upgrade-error', error: error.message });
    });
  };
  const stop = () => {
    stopping = true;
    for (const child of [warming, active, retiring]) {
      if (child && !stopScans.get(child)?.()) child.kill('SIGTERM');
    }
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  const start = (versionDir: string, identity: string, upgrade?: UpgradePending) => {
    const entry = !upgrade && o.directEntry ? o.directEntry : join(o.versions, versionDir, 'node_modules/elanous/src/land-graph/train/upgrade-worker.ts');
    const child = spawn(process.execPath, [entry, ...o.args], {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    warming = child;
    let scanTimer: ReturnType<typeof setTimeout> | undefined;
    let timedOut: Extract<FromWorker, { kind: 'scan-start' }> | undefined;
    let scan: Extract<FromWorker, { kind: 'scan-start' }> | undefined;
    const fail = (error: string) => o.ledger({ event: 'train.upgrade-error', to: identity, error });
    const signalScan = (sig: NodeJS.Signals): boolean => {
      // New workers report the scheduler PID through the watchdog's IPC relay.
      // Older installed workers are still the supervisor's direct child.
      const pid = scan?.pid ?? child.pid;
      if (!pid || pid <= 1) return false;
      try { process.kill(pid, sig); return true; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        return false;
      }
    };
    const requeueScan = (): boolean => {
      if (!scan || !o.requeueStalled) return false;
      try { o.requeueStalled(scan.back); return true; }
      catch (error) {
        o.ledger({ event: 'train.serve-stall-requeue-error', stage: 'intake', prs: scan.back.map(b => b.pr), error: String(error) });
        return false;
      }
    };
    const stopScan = (): boolean => {
      if (process.platform === 'win32' || !scan?.back.length || !signalScan('SIGSTOP')) return false;
      const prs = scan.back.map(b => b.pr);
      if (!requeueScan()) {
        signalScan('SIGCONT');
        return false;
      }
      signalScan('SIGKILL');
      scan = undefined;
      o.ledger({ event: 'train.serve-shutdown-requeue', prs });
      return true;
    };
    stopScans.set(child, stopScan);

    timer = setTimeout(() => {
      fail('successor did not become ready before the startup deadline');
      child.kill('SIGKILL');
    }, o.startupTimeoutMs);
    child.on('error', error => fail(error.message));
    child.on('message', (value: unknown) => {
      const message = value as FromWorker;
      if (message.kind === 'scan-start' && child === active && o.requeueStalled) {
        clearTimeout(scanTimer);
        scan = message;
        if (stopping) {
          stopScan();
          return;
        }
        const expire = () => {
          if (stopping || active !== child || !signalScan('SIGSTOP')) return;
          if (requeueScan()) {
            timedOut = message;
            signalScan('SIGKILL');
            scan = undefined;
          } else {
            signalScan('SIGCONT');
            scanTimer = setTimeout(expire, o.stallSec! * 1000);
          }
        };
        if (o.stallSec) scanTimer = setTimeout(expire, o.stallSec * 1000);
      } else if (message.kind === 'scan-end' && child === active && !timedOut) {
        clearTimeout(scanTimer);
        scan = undefined;
      } else if (stopping) {
        return;
      } else if (message.kind === 'ready' && child === warming) {
        if (readyUpgrade) return;
        if (message.identity !== identity) {
          fail('successor booted a different install');
          child.kill('SIGTERM');
          return;
        }
        o.ledger({ event: 'train.upgrade-worker-ready', identity, successor: Boolean(upgrade) });
        clearTimeout(timer); // Ready workers may wait through a long merge or repair before the offer.
        if (upgrade) {
          readyUpgrade = upgrade;
          send(active, { kind: 'retire', upgrade });
        } else {
          active = child;
          warming = undefined;
          send(child, { kind: 'start' });
        }
      } else if (message.kind === 'prepare' && child === active) {
        if (retiring || warming) send(child, { kind: 'retry' });
        else start(message.versionDir, message.upgrade.to, message.upgrade);
      } else if (message.kind === 'cancel' && child === active) {
        readyUpgrade = undefined;
        offered = false;
        warming?.kill('SIGTERM');
      } else if (message.kind === 'retiring' && child === active) {
        if (!warming?.connected || warming.exitCode !== null || warming.signalCode !== null) {
          send(child, { kind: 'retry' });
          return;
        }
        // A connected successor is still warming until it identifies itself.
        if (offered || !readyUpgrade || message.transfer.from !== readyUpgrade.from || message.transfer.to !== readyUpgrade.to) {
          o.ledger({ event: 'train.upgrade-error', to: message.transfer.to, error: 'ignoring an offer outside the ready handoff' });
          return;
        }
        offered = true;
        clearTimeout(timer);
        timer = setTimeout(() => {
          fail('successor did not accept intake before the handoff deadline');
          warming?.kill('SIGKILL');
        }, o.handoffTimeoutMs);
        send(warming, { kind: 'start', transfer: message.transfer });
      } else if (message.kind === 'started' && child === warming && offered) {
        clearTimeout(timer);
        retiring = active;
        active = child;
        warming = undefined;
        readyUpgrade = undefined;
        offered = false;
        send(retiring, { kind: 'commit' });
      }
    });
    child.once('close', (code) => {
      clearTimeout(scanTimer);
      stopScans.delete(child);
      if (scan?.back.length && requeueScan()) {
        o.ledger({ event: 'train.serve-shutdown-requeue', prs: scan.back.map(b => b.pr) });
      }
      if (timedOut && active === child) {
        o.ledger({ event: 'train.serve-stall', stage: 'intake', quietSec: o.stallSec, stallSec: o.stallSec,
          requeued: timedOut.back.map(b => b.pr), repairing: timedOut.repairing,
          next: { owner: 'TRAIN-MANAGER', action: 'exit 75 → launchd restart · inspect the stalled GREEN sweep' } });
        code = 75;
      }
      if (warming === child) {
        if (!stopping) fail(`successor exited before activation (code ${code ?? 'signal'})`);
        clearTimeout(timer);
        warming = undefined;
        readyUpgrade = undefined;
        offered = false;
        if (active) send(active, { kind: 'retry' });
      }
      if (retiring === child) {
        retiring = undefined;
        if (code !== 0) fail('retiring worker exited before its existing work settled');
        send(active, { kind: 'released' });
      }
      if (active === child) {
        active = undefined;
        exitCode = code === 0 && o.preserveCleanExit ? 0 : code || 1;
        // A successor only starts after an explicit release of the baton.
        warming?.kill('SIGTERM');
      }
      if (!active && !retiring && !warming) done();
    });
  };

  try {
    start(o.runningDir, o.runningId);
    await stopped;
    return exitCode;
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    unlock();
  }
}

export interface WorkerChannel {
  send(message: FromWorker): void;
  listen(receive: (message: ToWorker) => void): void;
}

export function trainWorker(o: {
  channel?: WorkerChannel;
  identity: string;
  installed: () => { id: string; versionDir: string } | undefined;
  retryMs: number;
  ledger: (row: Record<string, unknown>) => void;
  /** TRAIN-DRAIN-RELEASE: the live reservation row both workers share (absent = the transfer snapshot only). */
  reserveFile?: string;
}) {
  let retireFor: UpgradePending | undefined;
  let requested = false;
  let retryAt = 0;
  let reserved = emptyReservations();
  let transfer: Transfer | undefined;
  let outgoing: Transfer | undefined;
  let finishOffer: ((accepted: boolean) => void) | undefined;
  let verdicts: BoardingVerdicts | undefined;
  let firstIntake = false;
  let firstCompose = false;
  const channel: WorkerChannel = o.channel ?? {
    send: message => process.send!(message),
    listen(receive) {
      process.on('message', value => receive(value as ToWorker));
      process.once('disconnect', () => process.exit(1));
    },
  };
  const send = (message: FromWorker) => channel.send(message);
  let wakeRetirement!: () => void;
  const newWake = () => new Promise<void>(resolve => { wakeRetirement = resolve; });
  let wake = newWake();
  const ready = new Promise<void>(resolve => {
    channel.listen(message => {
      if (message.kind === 'start') {
        transfer = message.transfer;
        reserved = transfer?.reserved ?? emptyReservations();
        if (transfer) send({ kind: 'started' });
        resolve();
      } else if (message.kind === 'retire') {
        retireFor = message.upgrade;
        wakeRetirement();
      } else if (message.kind === 'commit') {
        finishOffer?.(true);
        finishOffer = undefined;
      } else if (message.kind === 'released') reserved = emptyReservations();
      else if (message.kind === 'retry') {
        finishOffer?.(false);
        finishOffer = undefined;
        retireFor = undefined;
        outgoing = undefined;
        wake = newWake();
        requested = false;
        retryAt = Date.now() + o.retryMs;
      }
    });
    send({ kind: 'ready', identity: o.identity });
  });

  return {
    ready, get wake() { return wake; },
    reserve: (): TrainReservations => {
      const current = remainingReservations(reserved, verdicts);
      if (!o.reserveFile || !transfer || (!current.files.length && !current.prs.length)) return current;
      return liveReservations({ ...transfer, reserved: current }, o.reserveFile);
    },
    /** Retiring: what this worker still holds (a finished train · a car given back to the queue leaves it). */
    update(live: TrainReservations): void {
      if (!o.reserveFile || !outgoing) return;
      try { writeLiveReservations(o.reserveFile, outgoing, live); }
      catch (e) { o.ledger({ event: 'train.upgrade-error', error: `live reservation: ${String(e).slice(0, 200)}` }); }
    },
    pending(upgrade: UpgradePending | null): UpgradePending | null {
      if (retireFor) {
        if (o.installed()?.id === retireFor.to) return retireFor;
        retireFor = undefined;
        wake = newWake();
        send({ kind: 'cancel' });
      }
      if (upgrade && !requested && Date.now() >= retryAt) {
        const install = o.installed();
        if (install?.id === upgrade.to) {
          requested = true;
          send({ kind: 'prepare', upgrade, versionDir: install.versionDir });
        }
      }
      return null;
    },
    release(upgrade: UpgradePending, reservations: TrainReservations): Promise<boolean> {
      if (retireFor !== upgrade) return Promise.resolve(false);
      return new Promise(resolve => {
        finishOffer = resolve;
        outgoing = { ...upgrade, releasedAt: Date.now(), reserved: reservations };
        send({ kind: 'retiring', transfer: outgoing });
      });
    },
    retired(extra?: Record<string, unknown>) {
      if (!outgoing) return;
      const { from, to, releasedAt, reserved } = outgoing;
      o.ledger({ event: 'train.upgrade-restart', from, to, drainSec: (Date.now() - releasedAt) / 1000,
        ...extra, inFlightPrs: remainingReservations(reserved, verdicts).prs });
    },
    composed() {
      if (!transfer || firstCompose) return;
      firstCompose = true;
      const { from, to, releasedAt } = transfer;
      o.ledger({ event: 'train.upgrade-first-compose', from, to, releasedAt, elapsedSec: Math.max(0, Date.now() - releasedAt) / 1000 });
    },
    scanStart(back: readonly QueueLine[], repairing: readonly number[]) {
      send({ kind: 'scan-start', pid: process.pid, back, repairing });
    },
    scanEnd() {
      send({ kind: 'scan-end' });
    },
    intake(read?: BoardingVerdicts) {
      verdicts = read;
      if (!transfer || firstIntake) return;
      firstIntake = true;
      const { from, to, releasedAt, reserved: old } = transfer;
      o.ledger({ event: 'train.upgrade-handoff', from, to, releasedAt, gapSec: Math.max(0, Date.now() - releasedAt) / 1000, inFlightPrs: remainingReservations(old, verdicts).prs });
    },
  };
}
