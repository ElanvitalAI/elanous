export interface Contradiction { task: string; finding: string }
export interface ReopenRow { name: string; waitsFor: string[]; state: string; reopened?: boolean }

/** Decide only from accepted, finished results. A row can be directly reopened once per board. */
export function decideReopens(rows: readonly ReopenRow[], contradictions: readonly Contradiction[]): { open: Contradiction[]; unresolved: Contradiction[] } {
  const open: Contradiction[] = [], unresolved: Contradiction[] = [];
  for (const item of contradictions) {
    const row = rows.find(r => r.name === item.task);
    if (!row || row.state !== 'done' || row.reopened || open.some(x => x.task === item.task)) {
      unresolved.push(item);
    } else open.push(item);
  }
  return { open, unresolved };
}
