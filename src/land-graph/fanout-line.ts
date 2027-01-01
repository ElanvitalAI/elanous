export type FanoutLineTarget<T> = {
  target: string;
  carrier?: string;
  run: (signal?: AbortSignal) => Promise<T>;
  stop?: () => Promise<void> | void;
  restore?: () => Promise<FanoutRestore> | FanoutRestore;
  timeoutMs?: number;
};

export type FanoutRestore = { ok: boolean; state: string; unstuck?: string };

export type FanoutLineOptions = {
  limit: number;
  timeoutMs: number;
  signal?: AbortSignal;
};

export type FanoutLineStatus = 'completed' | 'did not answer' | 'not started' | 'stopped' | 'restore failed';

export type FanoutLineResult<T> = {
  target: string;
  carrier: string;
  status: FanoutLineStatus;
  value?: T;
  error?: string;
  restore?: FanoutRestore;
  ms: number;
};

type Running<T> = {
  index: number;
  target: FanoutLineTarget<T>;
  carrier: string;
  controller: AbortController;
  startedAt: number;
  settled: boolean;
};

const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

function carrierOf<T>(target: FanoutLineTarget<T>): string {
  if (target.carrier?.trim()) return target.carrier;
  const at = target.target.lastIndexOf('@');
  return at >= 0 ? target.target.slice(at + 1) : target.target;
}

async function restoreTarget<T>(target: FanoutLineTarget<T>): Promise<FanoutRestore | undefined> {
  if (!target.restore) return undefined;
  try {
    return await target.restore();
  } catch (error) {
    return { ok: false, state: `restore error: ${message(error).slice(0, 160)}` };
  }
}

async function stopTarget<T>(target: FanoutLineTarget<T>): Promise<FanoutRestore | undefined> {
  try {
    await target.stop?.();
  } catch (error) {
    return { ok: false, state: `stop error: ${message(error).slice(0, 160)}` };
  }
  return restoreTarget(target);
}

/** Bounded fan-out line: one global lane and one lane per carrier, with ordered rows. */
export async function runFanoutLine<T>(targets: readonly FanoutLineTarget<T>[], options: FanoutLineOptions): Promise< FanoutLineResult<T>[]> {
  if (!Number.isInteger(options.limit) || options.limit < 1) throw Error('fanout limit must be a positive integer');
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) throw Error('fanout timeout must be positive');

  const rows: Array<FanoutLineResult<T> | undefined> = Array.from({ length: targets.length });
  const pending = targets.map((_, index) => index);
  const running = new Map<number, Running<T>>();
  const activeByCarrier = new Map<string, number>();
  let active = 0;
  let stopped = options.signal?.aborted === true;
  let pumping = false;
  let wake!: () => void;
  let wakePromise = new Promise<void>(resolve => { wake = resolve; });

  const notify = () => {
    wake();
    wakePromise = new Promise<void>(resolve => { wake = resolve; });
  };
  const setRow = (index: number, row: FanoutLineResult<T>) => { rows[index] = row; };
  const finish = (index: number, row: FanoutLineResult<T>) => {
    const job = running.get(index);
    if (!job || job.settled) return;
    job.settled = true;
    running.delete(index);
    active -= 1;
    activeByCarrier.set(job.carrier, (activeByCarrier.get(job.carrier) ?? 1) - 1);
    setRow(index, row);
    notify();
  };

  const abortRunning = async () => {
    const jobs = [...running.values()];
    await Promise.all(jobs.map(async job => {
      job.controller.abort();
      const restore = await stopTarget(job.target);
      finish(job.index, {
        target: job.target.target, carrier: job.carrier, status: restore?.ok === false ? 'restore failed' : 'stopped',
        ...(restore ? { restore } : {}), ms: Date.now() - job.startedAt,
      });
    }));
  };

  const onAbort = () => {
    if (stopped) return;
    stopped = true;
    while (pending.length) {
      const index = pending.shift()!;
      const target = targets[index]!;
      setRow(index, { target: target.target, carrier: carrierOf(target), status: 'not started', error: 'stop requested before start', ms: 0 });
    }
    void abortRunning();
    notify();
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });

  const launch = (index: number) => {
    const target = targets[index]!;
    const carrier = carrierOf(target);
    const controller = new AbortController();
    const job: Running<T> = { index, target, carrier, controller, startedAt: Date.now(), settled: false };
    running.set(index, job);
    active += 1;
    activeByCarrier.set(carrier, (activeByCarrier.get(carrier) ?? 0) + 1);
    const timeoutMs = target.timeoutMs ?? options.timeoutMs;
    void (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          // Bound each target's run so an unresponsive machine cannot hold a fan-out lane indefinitely.
          timer = setTimeout(() => reject(new Error('target timeout')), timeoutMs);
        });
        const value = await Promise.race([target.run(controller.signal), timeout]);
        if (stopped || controller.signal.aborted) {
          const restore = await stopTarget(target);
          finish(index, { target: target.target, carrier, status: restore?.ok === false ? 'restore failed' : 'stopped', ...(restore ? { restore } : {}), ms: Date.now() - job.startedAt });
          return;
        }
        const restore = await restoreTarget(target);
        finish(index, {
          target: target.target, carrier, status: restore?.ok === false ? 'restore failed' : 'completed',
          ...(restore ? { restore } : {}), value, ms: Date.now() - job.startedAt,
        });
      } catch (error) {
        if (stopped || controller.signal.aborted) {
          const restore = await stopTarget(target);
          finish(index, { target: target.target, carrier, status: restore?.ok === false ? 'restore failed' : 'stopped', ...(restore ? { restore } : {}), ms: Date.now() - job.startedAt });
        } else if (message(error) === 'target timeout') {
          controller.abort();
          const restore = await stopTarget(target);
          finish(index, { target: target.target, carrier, status: restore?.ok === false ? 'restore failed' : 'did not answer', error: `did not answer within ${timeoutMs}ms`, ...(restore ? { restore } : {}), ms: Date.now() - job.startedAt });
        } else {
          finish(index, { target: target.target, carrier, status: 'completed', error: message(error).slice(0, 200), ms: Date.now() - job.startedAt });
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
  };

  const canLaunch = (index: number): boolean => {
    const carrier = carrierOf(targets[index]!);
    return active < options.limit && (activeByCarrier.get(carrier) ?? 0) < options.limit;
  };

  while (pending.length || running.size) {
    if (!stopped && !pumping) {
      pumping = true;
      for (let i = 0; i < pending.length && active < options.limit;) {
        const index = pending[i]!;
        if (!canLaunch(index)) { i += 1; continue; }
        pending.splice(i, 1);
        launch(index);
      }
      pumping = false;
    }
    if (stopped && pending.length) {
      while (pending.length) {
        const index = pending.shift()!;
        const target = targets[index]!;
        setRow(index, { target: target.target, carrier: carrierOf(target), status: 'not started', error: 'stop requested before start', ms: 0 });
      }
    }
    if (running.size) await wakePromise;
    else if (pending.length && !stopped) await wakePromise;
  }

  options.signal?.removeEventListener('abort', onAbort);
  return rows.map((row, index) => row ?? { target: targets[index]!.target, carrier: carrierOf(targets[index]!), status: 'not started', error: 'not started', ms: 0 });
}
