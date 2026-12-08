// PRINCIPLES-LINT (OP 11-30 06:3x): a new cell written through `release checklist add` carries doneProof{universe, command}.
// CLI tests that add cells as fixtures pass one through this helper; a test about the proof itself passes its own flags.
export const CHECKLIST_TEST_PROOF = ['--proof-universe', 'test', '--proof-command', 'bun test src/fixture.test.ts'] as const;

/** argv of a `release checklist …` call with the test proof appended to a bare `add <id> <title>` (not `evidence add`). */
export function withChecklistProof(args: readonly string[]): string[] {
  const i = args.findIndex((a, k) => a === 'add' && args[k - 1] !== 'evidence');
  if (i < 0 || args.includes('--proof-universe') || args.includes('--help') || args.includes('-h')) return [...args];
  return [...args, ...CHECKLIST_TEST_PROOF];
}
