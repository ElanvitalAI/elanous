export function isLedgerRefusal(row: { event?: unknown; action?: unknown }): boolean {
  return row.event === 'refused' || (row.event === 'decision' && (row.action === 'refuse' || row.action === 'skip'));
}
