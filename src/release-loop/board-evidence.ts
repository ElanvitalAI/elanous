// The evidence text of the cells on the board. A file of its own: a caller that only reads it must not take the whole sim command with it
// (12-24: the fleet conductor did, the desktop app shares that code, and its build stopped at the Discord voice part).
/** The evidence text of a cell on the board of the version the caller names, else of the running one. */
export async function boardEvidence(version: unknown): Promise<(cell: string) => string | undefined> {
  const { listChecklist } = await import('./checklist.js');
  const { boardVersion } = await import('./board-version.js');
  const items = new Map(listChecklist(typeof version === 'string' && version ? version : boardVersion()).items.map(item => [item.id, item.evidence]));
  return cell => items.get(cell);
}
