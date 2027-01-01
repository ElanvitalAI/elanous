// A few doors open only to the computer's own key: a phone or another browser is refused there. One sentence says so.
export const COMPUTER_ONLY = 'You can do this only on the computer.';
const REFUSALS: ReadonlySet<string> = new Set(['Terminal owner access is required.', 'Mission workbench requires owner access.', 'not-owner']);
export const isComputerOnly = (error: unknown): boolean => error instanceof Error && REFUSALS.has(error.message);
