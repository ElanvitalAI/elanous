/** OFFICE-FANOUT-JOB supplies run-bound handles. Both stop operations must be
 * idempotent, settle on transport loss and return true only after acknowledgement.
 * New work after unlatch starts fresh sessions. Never reactivate a stopped hand. */
export interface OfficeTarget {
  readonly handle: string;
  stopInputs(): Promise<boolean>;
  cancelJobs(): Promise<boolean>;
  onReconnect(recheck: () => void): () => void;
}

const telegramStops = new Set<(owner: string) => boolean>();
// The desktop app's human stop calls this. The app registers it, so this file loads without the app's source.
const nativeStops = new Set<() => Promise<unknown>>();
/** Subscribe an active office operation to the desktop person's stop. */
export function registerOfficeHumanStop(stop: () => void): () => void {
  const listener = async () => { stop(); };
  nativeStops.add(listener);
  return () => { nativeStops.delete(listener); };
}
export async function stopOfficeFromNativeHand(): Promise<void> {
  await Promise.allSettled([...nativeStops].map(stop => stop()));
}

/** Called only after the bot's owner gate. Match the verified principal of the run. */
export function stopOfficeFromTelegram(userId: number): boolean {
  let hit = false;
  for (const stop of telegramStops) if (stop(`telegram:${userId}`)) hit = true;
  return hit;
}

async function acknowledged(request: () => Promise<boolean>) {
  try { return await request() === true; }
  catch { return false; } // Never forward transport diagnostics containing host data.
}

/** One instance per live run. Bind dispatch when queueing each supervised input
 * or PS launch so queued work cannot cross a stop/unlatch boundary. */
export function openOfficeRun(owner: string, targets: readonly OfficeTarget[]) {
  const pcs = new Map(targets.map(pc => [pc.handle, pc]));
  if (!owner.trim() || !pcs.size || pcs.size !== targets.length || targets.some(pc => !pc.handle.trim()))
    throw new Error('Invalid office run identity or roster');

  let epoch = new AbortController();
  let closed = false;
  const pending = new Set<string>();
  const checking = new Map<string, Promise<void>>();
  const retry = new Set<string>();

  function recheck(handle: string): Promise<void> {
    const pc = pcs.get(handle);
    if (!pc || !pending.has(handle)) return Promise.resolve();
    const active = checking.get(handle);
    if (active) {
      retry.add(handle);
      return active;
    }
    // Reserve the slot before invoking either transport, including synchronous reconnects.
    const { promise, resolve } = Promise.withResolvers<void>();
    checking.set(handle, promise);
    void Promise.all([
      acknowledged(() => pc.stopInputs()),
      acknowledged(() => pc.cancelJobs()),
    ]).then(([inputs, jobs]) => {
      checking.delete(handle);
      if (inputs && jobs) pending.delete(handle);
      if (closed && !pending.size) detachAll();
      resolve(retry.delete(handle) ? recheck(handle) : undefined);
    });
    return promise;
  }

  async function stop() {
    if (closed) return;
    await stopTargets();
  }

  async function stopTargets() {
    if (!epoch.signal.aborted) {
      for (const handle of pcs.keys()) pending.add(handle);
      epoch.abort();
    }
    await Promise.all([...pending].map(recheck));
  }

  function telegram(principal: string) {
    if (principal !== owner) return false;
    void stop();
    return true;
  }

  const detach: (() => void)[] = [];
  function detachAll() {
    for (const off of detach.splice(0)) {
      try { off(); } catch { /* One lost transport must not strand other subscriptions. */ }
    }
  }
  try {
    for (const [handle, pc] of pcs) detach.push(pc.onReconnect(() => { void recheck(handle); }));
  } catch (error) {
    detachAll();
    throw error;
  }
  nativeStops.add(stop);
  detach.push(() => { nativeStops.delete(stop); });
  telegramStops.add(telegram);

  return {
    stop,
    rows() {
      return [...pcs.keys()].map(handle => ({
        handle, status: pending.has(handle) ? 'stop-pending' : epoch.signal.aborted ? 'stopped' : 'running',
      }));
    },
    bind(handle: string) {
      if (!pcs.has(handle)) throw new Error('Unknown office target');
      const { signal } = epoch;
      return (dispatch: (signal: AbortSignal) => void) => {
        if (closed || signal.aborted) return false;
        dispatch(signal);
        return true;
      };
    },
    unlatch(verifiedPrincipal: string) {
      if (closed || verifiedPrincipal !== owner || !epoch.signal.aborted || pending.size) return false;
      epoch = new AbortController();
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      void stopTargets();
      telegramStops.delete(telegram);
      // A cancelled runner may exit before an unreachable PC comes back.
      // Keep reconnect listeners until the last acknowledgement.
      if (!pending.size) detachAll();
    },
  };
}
