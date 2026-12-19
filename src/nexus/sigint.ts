import policy from '../../graphs/policies/nexus-sigint.yaml';

const { minMs, maxMs, budgetMs, stepMs } = policy as Record<string, number>;
const budget = Math.max(minMs, Math.min(maxMs, budgetMs));
export const sigintLimits = {
  budgetMs: budget,
  stepMs: Math.min(budget / 2, Math.max(minMs, stepMs)),
};

type Step = () => unknown;
interface Cleanup {
  clearState: Step;
  drains: Record<string, Step>;
  closeStores: Step;
  releaseLease: Step;
}

// Listen before HTTP becomes reachable. A signal during boot must still wake
// the headless wait, and boot time after that signal counts against the guard.
export function nexusSigint(
  exit: (code: number) => void,
  log: (line: string) => void = console.error,
  limits = sigintLimits,
) {
  const stop = new AbortController();
  // The guard can fire before runNexus has supplied any callbacks.
  const timings = new Map<string, string>(['state', 'watcher', 'supervisor', 'guardian', 'share', 'stores', 'lease']
    .map(name => [name, '0ms(not-started)'] as const));
  const pending = new Map<string, number>();
  let expire!: () => void;
  const expiredGuard = new Promise<void>(resolve => { expire = resolve; });
  let deadline = 0;
  let guard: ReturnType<typeof setTimeout>;
  let flushed = false;
  let finished = false;
  let warning = false;
  function finish(expired: boolean) {
    if (finished) return;
    finished = true;
    clearTimeout(guard);
    for (const [name, start] of pending) {
      timings.set(name, `${Math.round(performance.now() - start)}ms(pending)`);
    }
    const status = !flushed ? 'critical failure' : expired || warning ? 'warning' : 'ok';
    const elapsed = Math.round(performance.now() - (deadline - limits.budgetMs));
    const stages = [...timings].map(([name, value]) => `${name}=${value}`).join(' ');
    log(`elanous nexus: SIGINT cleanup ${status}${expired ? ' budget exceeded' : ''} ${elapsed}ms ${stages}`);
    exit(flushed ? 0 : 1);
  }
  function onSignal() {
    if (stop.signal.aborted) return;
    deadline = performance.now() + limits.budgetMs;
    guard = setTimeout(() => { finish(true); expire(); }, limits.budgetMs);
    stop.abort();
  }
  async function step(name: string, run: Step, timeout: number) {
    const start = performance.now();
    pending.set(name, start);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let result = 'ok';
    try {
      await Promise.race([
        Promise.resolve().then(run),
        expiredGuard.then(() => { throw new Error('budget exceeded'); }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), timeout);
        }),
      ]);
    } catch (error) {
      warning = true;
      result = error instanceof Error ? error.message.replace(/[\r\n]/g, ' ') : 'failed';
      throw error;
    } finally {
      pending.delete(name);
      clearTimeout(timer);
      timings.set(name, `${Math.round(performance.now() - start)}ms(${result})`);
    }
  }
  async function cleanup(tasks: Cleanup) {
    if (finished) return;
    const remaining = () => Math.max(0, deadline - performance.now());
    const drainMs = Math.min(limits.stepMs, remaining() / 2);
    const [state] = await Promise.allSettled([
      step('state', tasks.clearState, drainMs),
      ...Object.entries(tasks.drains).map(([name, run]) => step(name, run, drainMs)),
    ]);
    if (finished) return;
    try {
      await step('stores', tasks.closeStores, limits.stepMs);
      flushed = state.status === 'fulfilled';
    } catch { /* failed or incomplete store close stays critical */ }
    const left = remaining();
    if (left > 0 && !finished) {
      await step('lease', tasks.releaseLease, limits.stepMs).catch(() => {});
    }
    finish(remaining() === 0);
  }
  return { signal: stop.signal, onSignal, cleanup, dispose: () => clearTimeout(guard) };
}
