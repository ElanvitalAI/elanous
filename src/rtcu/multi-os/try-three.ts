export interface TryRow { guest: string; way: string; ok: boolean; why: string; file: string | null; facts: Record<string, number> }

export async function tryThree(ways: readonly string[], ports: {
  signal?: AbortSignal;
  start(way: string): Promise<{ guest: string }>;
  work(guest: string, way: string): Promise<{ ok: boolean; why: string; file: string | null; facts: Record<string, number> }>;
  /** Current number of additional guests that fit; unknown is not room. */
  fits?(): number;
  /** Suspend completed work without losing its result; the final back still restores the snapshot. */
  park?(guest: string): Promise<boolean>;
  wake?(guest: string): Promise<boolean>;
  ask(rows: readonly TryRow[]): Promise<number | null>;
  bring(guest: string, file: string): Promise<string>;
  back(guest: string): Promise<boolean>;
}): Promise<{ rows: TryRow[]; picked: number | null; brought: string | null; notBack: string[] }> {
  if (ways.length !== 3) throw new Error('Exactly three ways are required');
  const rows: TryRow[] = new Array(ways.length);
  const guests: string[] = [];
  const active = new Set<Promise<void>>();
  const parked = new Set<string>();
  let unsafe = false;
  let picked: number | null = null;
  let brought: string | null = null;
  const notBack: string[] = [];
  const room = () => {
    if (!ports.fits) return active.size === 0;
    try { const n = ports.fits(); return Number.isSafeInteger(n) && n > 0; } catch { return false; }
  };
  async function run(index: number, guest: string) {
    const way = ways[index];
    try {
      const result = await ports.work(guest, way);
      const facts: Record<string, number> = {};
      const unmeasured: string[] = [];
      for (const [name, value] of Object.entries(result.facts)) {
        if (typeof value === 'number' && Number.isFinite(value)) facts[name] = value;
        else unmeasured.push(name);
      }
      if (ports.signal?.aborted) { rows[index] = { guest, way, ok: false, why: 'Stopped', file: null, facts: {} }; return; }
      rows[index] = { guest, way, ...result, facts, why: unmeasured.length ? `${result.why}; Unmeasured: ${unmeasured.join(', ')}` : result.why };
    } catch (error) {
      rows[index] = { guest, way, ok: false, why: ports.signal?.aborted ? 'Stopped' : error instanceof Error ? error.message : 'Could not complete this way', file: null, facts: {} };
    } finally {
      if (ports.park) {
        let ok = false;
        try { ok = await ports.park(guest) === true; } catch { /* Cannot assume memory was released. */ }
        if (ok) parked.add(guest);
        else { unsafe = true; rows[index] = { ...rows[index], ok: false, file: null, why: `${rows[index].why}; Could not suspend guest` }; }
      }
    }
  }
  try {
    for (let index = 0; index < ways.length; index++) {
      if (ports.signal?.aborted) { rows[index] = { guest: '', way: ways[index], ok: false, why: 'Stopped', file: null, facts: {} }; continue; }
      let available = !unsafe && room();
      while (!unsafe && !available && active.size) {
        await Promise.race(active);
        available = !unsafe && room();
      }
      if (ports.signal?.aborted) { rows[index] = { guest: '', way: ways[index], ok: false, why: 'Stopped', file: null, facts: {} }; continue; }
      if (!available) {
        rows[index] = { guest: '', way: ways[index], ok: false, why: unsafe ? 'A guest could not be suspended' : 'No guest capacity available', file: null, facts: {} };
        continue;
      }
      let guest = '';
      try {
        ({ guest } = await ports.start(ways[index]));
        if (!guest || guests.includes(guest)) throw new Error('Guest is missing or reused');
        guests.push(guest);
        let pending!: Promise<void>;
        pending = run(index, guest).finally(() => active.delete(pending));
        active.add(pending);
      } catch (error) {
        rows[index] = { guest, way: ways[index], ok: false, why: error instanceof Error ? error.message : 'Could not complete this way', file: null, facts: {} };
      }
    }
    await Promise.all(active);
    try {
      const choice = ports.signal?.aborted ? null : await ports.ask(rows);
      if (!ports.signal?.aborted && choice !== null && Number.isInteger(choice) && choice >= 0 && choice < rows.length && rows[choice].ok && rows[choice].file) {
        picked = choice;
        try {
          if (parked.has(rows[choice].guest) && (!room() || !ports.wake || await ports.wake(rows[choice].guest) !== true)) throw Error('Could not wake selected guest');
          brought = await ports.bring(rows[choice].guest, rows[choice].file!);
        } catch { brought = null; }
      }
    } catch { /* A closed or failed card makes no selection. */ }
  } finally {
    await Promise.all(active);
    for (const guest of guests) {
      try { if (await ports.back(guest) !== true) notBack.push(guest); }
      catch { notBack.push(guest); }
    }
  }
  return { rows, picked, brought, notBack };
}
