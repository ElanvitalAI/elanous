/** Reasons are complete only when every gate in the signing pass has reported. Unknown is not bookkeeping. */
export type BookkeepingCause = 'number' | 'follow-up' | 'address';
export interface BookkeepingRow { readonly cell: string; readonly accepted: boolean; readonly reasons: readonly { readonly cause: BookkeepingCause | 'other'; readonly why: string }[]; readonly complete: boolean }
export interface BookkeepingCount { readonly total: number; readonly causes: Readonly<Record<BookkeepingCause, readonly string[]>> }
export function countBookkeeping(rows: readonly BookkeepingRow[]): BookkeepingCount {
  const byCell = new Map<string, BookkeepingRow[]>();
  for (const row of rows) byCell.set(row.cell, [...byCell.get(row.cell) ?? [], row]);
  const causes: Record<BookkeepingCause, string[]> = { number: [], 'follow-up': [], address: [] };
  let total = 0;
  for (const [cell, group] of byCell) {
    const reasons = group.flatMap(r => r.reasons);
    if (!group.every(r => r.accepted && r.complete) || !reasons.length || reasons.some(r => r.cause === 'other')) continue;
    total++;
    for (const cause of Object.keys(causes) as BookkeepingCause[]) if (reasons.some(r => r.cause === cause)) causes[cause].push(cell);
  }
  for (const cells of Object.values(causes)) cells.sort();
  return { total, causes };
}
