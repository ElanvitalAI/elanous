// MAIN-ASKS-FOR-A-GATE (12-23 14:48Z: for 45 minutes no server took the check of main. Four were asked every half minute and refused, each
// half minute filed a report of its own that named no server, and 17 others were free). One case names every server and why it did not take the
// check. HEAL gets it, and it stays open until main has a fresh result.
export const MAIN_GATE_LINE = 'Main verification gate host unavailable';
export const FREE_UNASKED = 'free, and the check of main did not ask it';
/** Server → why it does not run the check of main; null = this row asks for no gate, or was written before the servers were named. */
export function refusedGates(row: { line: string; by?: string; evidence?: string }): Record<string, string> | null {
  if (row.line !== MAIN_GATE_LINE || row.by !== 'TRAIN-MANAGER') return null;
  try {
    const refused = (JSON.parse(row.evidence ?? '') as { refused?: unknown }).refused;
    return refused && typeof refused === 'object' && !Array.isArray(refused) ? refused as Record<string, string> : null;
  } catch { return null; }
}
