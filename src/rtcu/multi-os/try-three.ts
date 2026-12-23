export interface TryRow { guest: string; way: string; ok: boolean; why: string; file: string | null; facts: Record<string, number> }

export async function tryThree(ways: readonly string[], ports: {
  start(way: string): Promise<{ guest: string }>;
  work(guest: string, way: string): Promise<{ ok: boolean; why: string; file: string | null; facts: Record<string, number> }>;
  ask(rows: readonly TryRow[]): Promise<number | null>;
  bring(guest: string, file: string): Promise<string>;
  back(guest: string): Promise<boolean>;
}): Promise<{ rows: TryRow[]; picked: number | null; brought: string | null; notBack: string[] }> {
  if (ways.length !== 3) throw new Error('Exactly three ways are required');
  const rows: TryRow[] = [];
  const guests: string[] = [];
  let picked: number | null = null;
  let brought: string | null = null;
  const notBack: string[] = [];
  try {
    for (const way of ways) {
      let guest = '';
      try {
        ({ guest } = await ports.start(way));
        if (!guest || guests.includes(guest)) throw new Error('Guest is missing or reused');
        guests.push(guest);
        const result = await ports.work(guest, way);
        rows.push({ guest, way, ...result });
      } catch (error) {
        rows.push({ guest, way, ok: false, why: error instanceof Error ? error.message : 'Could not complete this way', file: null, facts: {} });
      }
    }
    try {
      const choice = await ports.ask(rows);
      if (choice !== null && Number.isInteger(choice) && choice >= 0 && choice < rows.length && rows[choice].ok && rows[choice].file) {
        picked = choice;
        try { brought = await ports.bring(rows[choice].guest, rows[choice].file!); } catch { brought = null; }
      }
    } catch { /* A closed or failed card makes no selection. */ }
  } finally {
    for (const guest of guests) {
      try { if (await ports.back(guest) !== true) notBack.push(guest); }
      catch { notBack.push(guest); }
    }
  }
  return { rows, picked, brought, notBack };
}
