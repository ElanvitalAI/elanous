import { fileURLToPath } from 'node:url';
// PRINCIPLES-LINT (OP 11-30 06:3x): a new cell written through `release checklist add` carries doneProof{universe, command}.
// CLI tests that add cells as fixtures pass one through this helper; a test about the proof itself passes its own flags.
export const CHECKLIST_TEST_PROOF = ['--proof-universe', 'test', '--proof-command', 'bun test src/fixture.test.ts'] as const;
/** CELL-DOOR-NO-KIND-MEANS-CODE: a cell added with no dispatch kind is a code cell — the door asks it for a goal-contract@1. */
export const CHECKLIST_TEST_CONTRACT = fileURLToPath(new URL('./checklist-contract.fixture.yaml', import.meta.url));   // never URL.pathname (%20 · non-ASCII)
const DISPATCH_KINDS = ['code', 'ops', 'measure', 'decision', 'umbrella'];

/** argv of a `release checklist …` call with the test proof (and, for a cell with no dispatch kind, the fixture contract) appended
 *  to a bare `add <id> <title>` (not `evidence add`). */
export function withChecklistProof(args: readonly string[]): string[] {
  const i = args.findIndex((a, k) => a === 'add' && args[k - 1] !== 'evidence');
  if (i < 0 || args.includes('--help') || args.includes('-h')) return [...args];
  const k = args.indexOf('--kind');
  const contract = args.includes('--contract') || (k >= 0 && DISPATCH_KINDS.includes(args[k + 1] ?? '')) ? [] : ['--contract', CHECKLIST_TEST_CONTRACT];
  return [...args, ...(args.includes('--proof-universe') ? [] : CHECKLIST_TEST_PROOF), ...contract];
}
