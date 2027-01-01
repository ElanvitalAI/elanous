export interface GuestJob { guest: string; label: string }
export interface GuestResult { guest: string; label: string; status: 'done' | 'failed' | 'needs-human' | 'stopped'; why: string; file: string | null; woke: boolean; slept: boolean }

export async function runSideBySide(jobs: readonly GuestJob[], ports: {
  fits(): number;
  wake(guest: string): Promise<boolean>;
  work(job: GuestJob, signal: AbortSignal): Promise<{ status: 'done' | 'failed' | 'needs-human'; why: string; file: string | null }>;
  sleep(guest: string): Promise<boolean>;
  stopped(): boolean;
}): Promise<{ results: GuestResult[]; peak: number; say: string }> {
  let capacity: number;
  try { capacity = ports.fits(); } catch { capacity = 0; }
  const limit = Number.isSafeInteger(capacity) && capacity > 0 ? Math.min(capacity, jobs.length) : 0;
  const results: GuestResult[] = jobs.map(job => ({ ...job, status: 'stopped', why: 'Stopped before starting', file: null, woke: false, slept: false }));
  let next = 0, active = 0, peak = 0;
  const locks = new Map<string, Promise<void>>();
  const unsafe = new Set<string>();
  async function run(index: number) {
    const row = results[index];
    const previous = locks.get(row.guest) ?? Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    locks.set(row.guest, held);
    await previous;
    try {
      if (ports.stopped()) return;
      if (unsafe.has(row.guest)) { row.status = 'needs-human'; row.why = 'Previous guest could not be suspended'; return; }
      let attempted = false;
      try {
        attempted = true;
        row.woke = await ports.wake(row.guest) === true;
        if (!row.woke) { row.status = 'failed'; row.why = 'Could not wake guest'; return; }
        if (ports.stopped()) return;
        active++; peak = Math.max(peak, active);
        const controller = new AbortController();
        // Stop is a plain question here, so it is asked often enough that a person does not wait for it.
        const poll = setInterval(() => { if (ports.stopped()) controller.abort('Stopped'); }, 20);
        try {
          const result = await ports.work(jobs[index], controller.signal);
          if (ports.stopped() || controller.signal.aborted) { row.status = 'stopped'; row.why = 'Stopped'; }
          else if (!result || !['done', 'failed', 'needs-human'].includes(result.status) || typeof result.why !== 'string' || !(result.file === null || typeof result.file === 'string')) {
            row.status = 'failed'; row.why = 'Invalid guest result';
          } else Object.assign(row, result);
        } finally { clearInterval(poll); active--; }
      } catch (error) {
        row.status = ports.stopped() ? 'stopped' : 'failed';
        row.why = error instanceof Error ? error.message : 'Guest operation failed';
      } finally {
        if (attempted) {
          // Not a wait: this puts the virtual PC back to sleep.
          try { row.slept = await ports.sleep(row.guest) === true; } catch { row.slept = false; }
          if (!row.slept) { unsafe.add(row.guest); row.status = 'needs-human'; row.why += '; Could not suspend guest'; }
        }
      }
    } finally { if (locks.get(row.guest) === held) locks.delete(row.guest); release(); }
  }
  async function worker() {
    // An unsuspended guest still occupies capacity. Do not admit more work
    // after losing track of that capacity; retain rows for the remaining jobs.
    while (next < jobs.length && unsafe.size === 0) { const index = next++; await run(index); }
  }
  if (!limit) for (const row of results) { row.status = 'needs-human'; row.why = 'No guest capacity available'; }
  else await Promise.all(Array.from({ length: limit }, worker));
  const done = results.filter(row => row.status === 'done').length;
  const missing = results.filter(row => row.status !== 'done');
  return { results, peak, say: `${done} done, ${missing.length} not done${limit === 1 && jobs.length > 1 ? '; guests ran one at a time' : ''}${missing.length ? ': ' + missing.map(row => `${row.label}: ${row.why}`).join('; ') : ''}` };
}
