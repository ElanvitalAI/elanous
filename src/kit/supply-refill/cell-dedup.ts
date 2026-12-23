// Shared exclusions for both the refill and conductor board readers.
export function cellDedupReason(cell: { id: string; writer?: unknown }, facts: { mainLog: string; openPrCells: ReadonlySet<string> }): 'writer' | 'landed-on-main' | 'open-pr' | null {
  if (cell.writer) return 'writer';
  const id = cell.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(?<![\\w-])${id}(?![\\w])`, 'u').test(facts.mainLog)) return 'landed-on-main';
  return facts.openPrCells.has(cell.id) ? 'open-pr' : null;
}
