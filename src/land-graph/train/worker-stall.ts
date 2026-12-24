// WORKER-SAYS-WHAT-HELD-IT: the train, the intake and the checks of main share one process. On 12-24 one of them computed for minutes without a pause,
// nothing landed meanwhile, and no row said so. A step names itself; a timer that comes late says how late and which steps were at work.
type Step = { name: string; from: number; to?: number };
const steps = new Set<Step>();

/** Runs one step of the worker under its name. */
export async function during<T>(name: string, work: () => T | Promise<T>): Promise<T> {
  const step: Step = { name, from: Date.now() }; steps.add(step);
  try { return await work(); } finally { step.to = Date.now(); }
}

/** One look: null = the timer came in time. Steps that ended before the last look are forgotten. */
export function stallAt(last: number, now: number, everyMs: number, limitMs: number): { event: 'train.worker-stood-still'; ms: number; during: string[] } | null {
  const ms = now - last - everyMs, during = [...steps].filter(s => s.to === undefined || s.to >= last).sort((a, b) => b.from - a.from).map(s => s.name);
  for (const s of steps) if (s.to !== undefined && s.to < now) steps.delete(s);
  return ms < limitMs ? null : { event: 'train.worker-stood-still', ms, during: [...new Set(during)] };
}

export function watchStalls(ledger: (row: Record<string, unknown>) => unknown, everyMs = 5_000, limitMs = 60_000): () => void {   // not-policy: a timer of 5 s that is a minute late
  let last = Date.now();
  const timer = setInterval(() => { const now = Date.now(), row = stallAt(last, now, everyMs, limitMs); last = now; if (row) ledger(row); }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
