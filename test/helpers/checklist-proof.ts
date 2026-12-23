import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// PRINCIPLES-LINT (OP 11-30 06:3x): a new cell written through `release checklist add` carries doneProof{universe, command}.
// CLI tests that add cells as fixtures pass one through this helper; a test about the proof itself passes its own flags.
export const CHECKLIST_TEST_PROOF = ['--proof-universe', 'test', '--proof-command', 'bun test src/fixture.test.ts'] as const;
/** CELL-DOOR-NO-KIND-MEANS-CODE: a cell added with no dispatch kind is a code cell — the door asks it for a goal-contract@1. */
export const CHECKLIST_TEST_CONTRACT = fileURLToPath(new URL('./checklist-contract.fixture.yaml', import.meta.url));   // never URL.pathname (%20 · non-ASCII)

let ownDir: string | undefined;
/** The fixture contract with its own claim, edge and event per cell: the door refuses one that three cells share, and the id alone does not make a row its own. */
export function ownContract(id: string): string {
  if (!ownDir) { const dir = ownDir = mkdtempSync(join(tmpdir(), 'checklist-contract-')); process.on('exit', () => rmSync(dir, { recursive: true, force: true })); }
  const tag = createHash('sha256').update(id).digest('hex').slice(0, 10), word = `cell ${tag}`;
  const file = join(ownDir, `${tag}.yaml`);
  writeFileSync(file, readFileSync(CHECKLIST_TEST_CONTRACT, 'utf8').replace('claim: The fixture cell', `claim: The fixture ${word}`)
    .replace("the fixture's done-when", `the done-when of ${word}`).replace("the fixture cell's entry point", `the entry point of ${word}`));
  return file;
}
const DISPATCH_KINDS = ['code', 'ops', 'measure', 'decision', 'umbrella'];

/** argv of a `release checklist …` call with the test proof (and, for a cell with no dispatch kind, the fixture contract) appended
 *  to a bare `add <id> <title>` (not `evidence add`). */
export function withChecklistProof(args: readonly string[]): string[] {
  const i = args.findIndex((a, k) => a === 'add' && args[k - 1] !== 'evidence');
  if (i < 0 || args.includes('--help') || args.includes('-h')) return [...args];
  const k = args.indexOf('--kind');
  const contract = args.includes('--contract') || (k >= 0 && DISPATCH_KINDS.includes(args[k + 1] ?? '')) ? [] : ['--contract', ownContract(args[i + 1] ?? '')];
  return [...args, ...(args.includes('--proof-universe') ? [] : CHECKLIST_TEST_PROOF), ...contract];
}
