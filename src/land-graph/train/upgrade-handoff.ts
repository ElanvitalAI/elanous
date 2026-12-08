import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import type { UpgradePending } from '../../kit/serve-upgrade-watch/index.js';

export interface TrainReservations {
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
  | { kind: 'cancel' };

const emptyReservations = (): TrainReservations => ({ files: [], prs: [] });

/** One supervisor owns the scheduling baton. A warming worker cannot access the
 * queue. A retiring worker only finishes its existing trains and repairs. */
export async function superviseTrainServe(o: {
  lock: string;
  versions: string;
  runningDir: string;
  runningId: string;
  args: string[];
  startupTimeoutMs: number;
  handoffTimeoutMs: number;
  ledger: (row: Record<string, unknown>) => void;
}): Promise<number> {
  const unlock = tryAdvisoryFileLock(o.lock);
  if (!unlock) throw new Error('land train scheduler already holds the queue serve lock');
  let active: ChildProcess | undefined;
  let retiring: ChildProcess | undefined;
  let warming: ChildProcess | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  let offered = false;
  let exitCode = 1;
  let done!: () => void;
  const stopped = new Promise<void>(resolve => { done = resolve; });
  const send = (child: ChildProcess | undefined, message: ToWorker) => {
    if (child?.connected) child.send(message, error => {
      if (error) o.ledger({ event: 'train.upgrade-error', error: error.message });
    });
  };
  const stop = () => {
    stopping = true;
    for (const child of [warming, active, retiring]) child?.kill('SIGTERM');
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  const start = (versionDir: string, identity: string, upgrade?: UpgradePending) => {
    const entry = join(o.versions, versionDir, 'node_modules/elanous/src/land-graph/train/upgrade-worker.ts');
    const child = spawn(process.execPath, [entry, ...o.args], {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    warming = child;
    const fail = (error: string) => o.ledger({ event: 'train.upgrade-error', to: identity, error });

    timer = setTimeout(() => {
      fail('successor did not become ready before the startup deadline');
      child.kill('SIGKILL');
    }, o.startupTimeoutMs);
    child.on('error', error => fail(error.message));
    child.on('message', (value: unknown) => {
      if (stopping) return;
      const message = value as FromWorker;
      if (message.kind === 'ready' && child === warming) {
        if (message.identity !== identity) {
          fail('successor booted a different install');
          child.kill('SIGTERM');
          return;
        }
        o.ledger({ event: 'train.upgrade-worker-ready', identity, successor: Boolean(upgrade) });
        if (upgrade) send(active, { kind: 'retire', upgrade });
        else {
          clearTimeout(timer);
          active = child;
          warming = undefined;
          send(child, { kind: 'start' });
        }
      } else if (message.kind === 'prepare' && child === active) {
        if (retiring || warming) send(child, { kind: 'retry' });
        else start(message.versionDir, message.upgrade.to, message.upgrade);
      } else if (message.kind === 'cancel' && child === active) {
        warming?.kill('SIGTERM');
      } else if (message.kind === 'retiring' && child === active) {
        if (!warming?.connected || warming.exitCode !== null || warming.signalCode !== null) {
          send(child, { kind: 'retry' });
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
        offered = false;
        send(retiring, { kind: 'commit' });
      }
    });
    child.once('close', (code) => {
      if (warming === child) {
        if (!stopping) fail(`successor exited before activation (code ${code ?? 'signal'})`);
        clearTimeout(timer);
        warming = undefined;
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
        exitCode = code || 1;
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

export function trainWorker(o: {
  identity: string;
  installed: () => { id: string; versionDir: string } | undefined;
  retryMs: number;
  ledger: (row: Record<string, unknown>) => void;
}) {
  let retireFor: UpgradePending | undefined;
  let requested = false;
  let retryAt = 0;
  let reserved = emptyReservations();
  let transfer: Transfer | undefined;
  let outgoing: Transfer | undefined;
  let finishOffer: ((accepted: boolean) => void) | undefined;
  let firstIntake = false;
  let firstCompose = false;
  const send = (message: FromWorker) => process.send!(message);
  let wakeRetirement!: () => void;
  const newWake = () => new Promise<void>(resolve => { wakeRetirement = resolve; });
  let wake = newWake();
  const ready = new Promise<void>(resolve => {
    process.on('message', (value: unknown) => {
      const message = value as ToWorker;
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
    process.once('disconnect', () => process.exit(1));
    send({ kind: 'ready', identity: o.identity });
  });

  return {
    ready, get wake() { return wake; },
    reserve: () => reserved,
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
        inFlightPrs: reserved.prs, ...extra });
    },
    composed() {
      if (!transfer || firstCompose) return;
      firstCompose = true;
      const { from, to, releasedAt } = transfer;
      o.ledger({ event: 'train.upgrade-first-compose', from, to, releasedAt, elapsedSec: Math.max(0, Date.now() - releasedAt) / 1000 });
    },
    intake() {
      if (!transfer || firstIntake) return;
      firstIntake = true;
      const { from, to, releasedAt, reserved: old } = transfer;
      o.ledger({ event: 'train.upgrade-handoff', from, to, releasedAt, gapSec: Math.max(0, Date.now() - releasedAt) / 1000, inFlightPrs: old.prs });
    },
  };
}
