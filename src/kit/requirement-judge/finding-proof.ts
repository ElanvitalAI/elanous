// JUDGE-FINDING-PROOF-LINK — evidence for a fixed core finding whose reviewer-chosen scene name is registered nowhere.
// The proof is one cell scene that passes on main and turns red when only that finding's fix lines are undone. The row names the
// finding, the fix lines, the scene and both runs. Undoing the whole change proves nothing about one finding, so it is refused.
// A later repair may go whole when it proves no other finding, the cell is not restricted, and the reviewer reads the red words.
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';
import { SECURITY4, isUnfinished, type ReviewFinding } from '../review-loop/proof.js';
import type { FixLine, GoneCheck } from './finding-gone.js';

export interface SceneRun { readonly rc: number; readonly output: string; readonly host: string; readonly runId: string }
export interface FindingProofRow {
  readonly schema: 'finding-proof@1'; readonly at: string; readonly cell: string; readonly pr: number; readonly head: string;
  readonly finding: string; readonly text: string; readonly from: string;
  readonly fixLines: readonly FixLine[]; readonly scene: string;
  readonly green: { commit: string; rc: number; host: string; runId: string };
  readonly red: { commit: string; rc: number; host: string; runId: string; /** What the scene said, so the quoted words can be read again. */ output?: string };
  /** The later pull request that fixed a finding which was still open when the cell landed. */
  readonly repairedBy?: { pr: number; landed: string };
  /** The reviewer's word that the finding is gone. A `repairedBy` row without it closes nothing. */
  readonly check?: GoneCheck;
}
/** The part of a finished review that a proof needs. */
export interface ReviewedHead { readonly head: string; readonly must: readonly string[]; readonly security: readonly string[]; readonly findings: readonly ReviewFinding[] }

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const proofFile = (stateRoot: string, pr: number, head: string): string => join(stateRoot, 'finding-proofs', `pr-${pr}-${head}.jsonl`);

export function readFindingProofs(stateRoot: string, pr: number, head: string): FindingProofRow[] {
  const file = proofFile(stateRoot, pr, head);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try {
      const row = JSON.parse(line) as FindingProofRow;
      return row.schema === 'finding-proof@1' && row.pr === pr && row.head === head && row.green?.rc === 0 && row.red?.rc === 1 && row.fixLines?.length ? [row] : [];
    } catch { return []; }
  });
}

/** Every recorded proof that rests on this repair, whichever pull request its finding was raised on. */
function proofsOfRepair(stateRoot: string, landed: string): FindingProofRow[] {
  const folder = join(stateRoot, 'finding-proofs');
  if (!existsSync(folder)) return [];
  return readdirSync(folder).flatMap((name) => {
    const at = /^pr-(\d+)-([0-9a-f]+)\.jsonl$/u.exec(name);
    return at ? readFindingProofs(stateRoot, Number(at[1]), at[2]!).filter((row) => row.repairedBy?.landed === landed) : [];
  });
}

const checkedRepair = (row: FindingProofRow): boolean => !!(row.repairedBy && row.check?.brain && row.check.asked && row.check.answer?.answer === 'gone' && row.check.commit === row.green.commit);

/** Does a recorded proof stand for this finding at this head? The file is read once per reader. */
export function findingProven(stateRoot: string, pr: number, head: string): (finding: ReviewFinding) => boolean {
  let proven: Set<string> | undefined;
  return (finding) => (proven ??= new Set(readFindingProofs(stateRoot, pr, head).filter((row) => !row.repairedBy || checkedRepair(row)).map((row) => row.finding))).has(digest(finding.text));
}

/** Is this open core finding closed by a proven repair that landed later? Findings are compared by their words. */
export function findingRepaired(stateRoot: string, pr: number, head: string): (text: string) => boolean {
  let repaired: Set<string> | undefined;
  return (text) => (repaired ??= new Set(readFindingProofs(stateRoot, pr, head).filter(checkedRepair).map((row) => row.finding))).has(digest(findingWords(text)));
}

/** The core findings that were still open at the landed head: the listed ones and every must-fix line that the list does not name. */
export const openFindings = (review: Pick<ReviewedHead, 'must' | 'findings'>): readonly ReviewFinding[] => {
  const listed = review.findings.filter((f) => (f.class === 'core' && f.fixed !== true) || isUnfinished(f)), named = new Set(listed.map((f) => findingWords(f.text)));
  return [...listed, ...review.must.filter((text) => !named.has(findingWords(text)) && named.add(findingWords(text))).map((text) => ({ text, class: 'core' as const }))];
};

interface Hunk { readonly file: string; readonly oldStart: number; readonly newStart: number; readonly removed: readonly string[]; readonly added: readonly string[] }

/** The hunks of a `-U0` diff with their exact positions. Every changed line counts, a lone brace too. */
function hunksOf(patch: string): Hunk[] {
  const out: { file: string; oldStart: number; newStart: number; removed: string[]; added: string[] }[] = [];
  let file = '', hunk: (typeof out)[number] | undefined;
  for (const line of patch.split('\n')) {
    const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (line.startsWith('diff --git ')) hunk = undefined;
    else if (!hunk && /^(?:---|\+\+\+) [ab]\//u.test(line)) file = line.slice(6);
    else if (at) out.push(hunk = { file, oldStart: Number(at[1]), newStart: Number(at[3]), removed: [], added: [] });
    else if (hunk && line.startsWith('-')) hunk.removed.push(line.slice(1));
    else if (hunk && line.startsWith('+')) hunk.added.push(line.slice(1));
  }
  return out;
}

const isProduct = (path: string): boolean => !/\.test\.[jt]sx?$|^src\/ux-sim\/|^docs\/|(?:^|\/)(?:__tests__|fixtures)\//u.test(path);
const places = (hunks: readonly Hunk[], side: 'old' | 'new'): Set<string> => new Set(hunks.filter((h) => isProduct(h.file))
  .flatMap((h) => (side === 'old' ? h.removed : h.added).map((_, i) => `${h.file}:${(side === 'old' ? h.oldStart : h.newStart) + i}`)));

/** Write the tree of `base` with the patch applied, without touching any checkout. */
function patchedTree(git: GitRun, base: string, patch: string): { tree: string } | { refused: string } {
  const temp = join(tmpdir(), `finding-proof-${randomUUID()}`);
  try {
    mkdirSync(temp, { recursive: true });
    writeFileSync(join(temp, 'undo.patch'), patch);
    const env = { GIT_INDEX_FILE: join(temp, 'index') };
    const step = (...args: string[]): string => { const r = git(args, { env }); if (r.status !== 0) throw new Error(r.stderr.trim().slice(0, 200)); return r.stdout.trim(); };
    step('read-tree', base);
    step('apply', '--cached', join(temp, 'undo.patch'));
    return { tree: step('write-tree') };
  } catch (error) { return { refused: error instanceof Error ? error.message : String(error) }; }
  finally { rmSync(temp, { recursive: true, force: true }); }
}

/** The undo is applied to the landed commit and compared there by file and line number. It may take out only lines that this pull
 *  request landed after the failing review, and may put back only whole blocks that the reviewed head had in that place. */
export function checkUndo(git: GitRun, undo: string, input: { from: string; landed: string; musts: number; wholeChange?: boolean }): { fixLines: FixLine[] } | { refused: string } {
  const diff = (before: string, after: string): Hunk[] | null => {
    const r = git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '-U0', before, after]);
    return r.status === 0 ? hunksOf(r.stdout) : null;
  };
  const applied = patchedTree(git, input.landed, undo);
  if ('refused' in applied) return { refused: `The undo does not apply to the landed change: ${applied.refused}` };
  const change = diff(`${input.landed}^1`, input.landed), round = diff(input.from, input.landed), taken = diff(input.landed, applied.tree);
  if (!change || !round || !taken) return { refused: 'The change of the pull request or of the review round is unreadable' };
  const other = taken.find((h) => !isProduct(h.file));
  if (other) return { refused: `The undo touches ${other.file}, which is not product code` };
  const own = places(change, 'new'), fix = new Set([...places(round, 'new')].filter((at) => own.has(at)));
  const out = places(taken, 'old');
  const foreign = [...out].find((at) => !fix.has(at));
  if (foreign) return { refused: `The undo removes a line that is not part of the fix: ${foreign}` };
  // Each reviewed line may come back once and in its old order: `next` is the first line of a round hunk not put back yet.
  const next = new Map<Hunk, number>();
  for (const hunk of taken) if (hunk.added.length) {
    // The block that this place had at the reviewed head: the old side of the round hunk that covers it.
    const at = hunk.removed.length ? hunk.oldStart : hunk.oldStart + 1;
    const before = round.find((h) => h.file === hunk.file && at >= h.newStart && at <= h.newStart + Math.max(h.added.length, 1));
    const found = before ? before.removed.findIndex((_, i) => i >= (next.get(before) ?? 0) && hunk.added.every((line, k) => before.removed[i + k] === line)) : -1;
    if (!before || found < 0) return { refused: `The undo adds a line that the reviewed head did not have there: ${hunk.file}:${at}` };
    next.set(before, found + hunk.added.length);
  }
  const back = places(taken, 'new').size;
  if (!out.size && !back) return { refused: 'The undo changes no fix line' };
  // A fix that only took lines out is measured by the lines that come back.
  const all = (added: ReadonlySet<string>, hunks: readonly Hunk[]): boolean => (added.size ? out.size >= added.size : back >= places(hunks, 'old').size);
  if (all(own, change) && !input.wholeChange) return { refused: 'The undo removes the whole change, so it does not name one finding' };
  if (input.musts > 1 && all(fix, round) && !input.wholeChange) return { refused: `The undo removes the whole review round, which answered ${input.musts} findings` };
  return { fixLines: taken.flatMap((h) => (h.removed.length ? h.removed.map((text, i) => ({ file: h.file, line: h.oldStart + i, text }))
    : h.added.map((text, i) => ({ file: h.file, line: h.newStart + i, text, gone: true as const })))) };
}

/** The words of a finding without the notes a later review puts around it. */
export const findingWords = (text: string): string => text.replace(/^앞 지적\([^)]*\):\s*/u, '').replace(/^\[core[^\]]*\]\s*/u, '').split(/\s+— 근거:/u)[0]!.trim();
const raised = (review: ReviewedHead, finding: ReviewFinding): boolean => review.must.some((must) => findingWords(must) === findingWords(finding.text));

/** The newest earlier review that raised this finding. */
export const reviewThatRaised = (earlier: readonly ReviewedHead[], finding: ReviewFinding): ReviewedHead | undefined => earlier.find((review) => raised(review, finding));

/** Red counts only as a failed assertion on both engines. A crash, a missing scene or a refused run proves nothing. */
export function regressed(run: SceneRun): boolean {
  const failed = run.output.split('\n').filter((line) => line.startsWith('FAIL '));
  return run.rc === 1 && failed.length > 0 && failed.every((line) => / legacy=regression graph=regression /u.test(line));
}

export interface FindingProofInput { readonly cell: string; readonly pr: number; readonly head: string; readonly landed: string; readonly main: string;
  readonly review: ReviewedHead; readonly earlier?: ReviewedHead; readonly finding: number; readonly scene: string; readonly cellScenes: readonly string[]; readonly undo: string;
  /** Set when the finding was open at the landed head and a later pull request fixed it. */
  readonly repair?: { pr: number; landed: string; review: ReviewedHead };
  /** A security, money, deletion or customer cell: a whole repair never proves one of its findings. */
  readonly restricted?: boolean;
  /** Asks a reviewer on another brain whether the finding is gone. Without it an open finding stays open. */
  readonly gone?: (finding: string, fixLines: readonly FixLine[], red: string) => Promise<{ check: GoneCheck } | { refused: string }> }

export async function proveFinding(stateRoot: string, git: GitRun, input: FindingProofInput, runScene: (commit: string, scene: string) => SceneRun, now = new Date()): Promise<{ row: FindingProofRow } | { refused: string }> {
  const { review, earlier, repair, head, pr } = input;
  const open = openFindings(review);
  const finding = (repair ? open : review.findings.filter((f) => f.class === 'core' && f.fixed === true))[input.finding - 1];
  if (review.head !== head || !finding) return { refused: `The review at the landed head has no such ${repair ? 'open' : 'fixed'} core finding` };
  const kind = String((finding as { category?: unknown; securityClass?: unknown }).category ?? (finding as { securityClass?: unknown }).securityClass ?? '').toLowerCase();
  if (review.security.length || earlier?.security.length || repair?.review.security.length || SECURITY4.includes(kind)) return { refused: 'A security finding needs a formal review' };
  if (!input.cellScenes.includes(input.scene)) return { refused: `${input.scene} is not a scene of ${input.cell}` };
  if (repair && openFindings(repair.review).length) return { refused: `The review of the repair #${repair.pr} still has open core findings` };
  if (!repair && (!earlier || earlier.head === head || !raised(earlier, finding))) return { refused: 'The earlier review did not raise this finding' };
  const text = digest(repair ? findingWords(finding.text) : finding.text);
  // A repair is undone against its own parent. It may go whole only when it proves nothing else and the cell is not restricted.
  const others = repair ? proofsOfRepair(stateRoot, repair.landed).filter((row) => row.pr !== pr || row.finding !== text) : [];
  const checked = checkUndo(git, input.undo, repair ? { from: `${repair.landed}^1`, landed: repair.landed, musts: open.length, wholeChange: !input.restricted && !others.length }
    : { from: earlier!.head, landed: input.landed, musts: new Set(earlier!.must.map(findingWords)).size });
  if ('refused' in checked) return checked;
  const place = (line: FindingProofRow['fixLines'][number]): string => `${line.file}:${line.line}${line.gone ? '-' : ''}`, taken = new Set(checked.fixLines.map(place));
  if ((repair ? others : readFindingProofs(stateRoot, pr, head).filter((row) => row.finding !== text && !row.repairedBy)).some((row) => row.fixLines.some((line) => taken.has(place(line))))) return { refused: 'These fix lines already prove another finding' };
  // A previously checked proof for exactly this repair, main, scene and undo needs no second run.
  if (repair) {
    const existing = readFindingProofs(stateRoot, pr, head).find((row) => checkedRepair(row) && row.finding === text && row.repairedBy?.pr === repair.pr && row.repairedBy.landed === repair.landed && row.green.commit === input.main && row.scene === input.scene && JSON.stringify(row.fixLines) === JSON.stringify(checked.fixLines));
    if (existing) return { row: existing };
  }
  const undone = patchedTree(git, input.main, input.undo);
  if ('refused' in undone) return { refused: `The undo does not apply to main: ${undone.refused}` };
  const made = git(['-c', 'user.name=judge', '-c', 'user.email=judge@example.invalid', 'commit-tree', undone.tree, '-p', input.main, '-m', `Undo one fix of #${pr} for a proof run`]);
  if (made.status !== 0) return { refused: `The undo commit was not written: ${made.stderr.trim().slice(0, 200)}` };
  const commit = made.stdout.trim();

  const green = runScene(input.main, input.scene);
  if (green.rc !== 0) return { refused: `${input.scene} does not pass on main (rc ${green.rc})` };
  const red = runScene(commit, input.scene);
  if (!regressed(red)) return { refused: `${input.scene} does not turn red when the fix is undone (rc ${red.rc})` };
  const gone = repair && (input.gone ? await input.gone(findingWords(finding.text), checked.fixLines, red.output) : { refused: 'Nobody was asked whether the finding is gone' });
  if (gone && 'refused' in gone) return gone;
  const seen = ({ rc, host, runId }: SceneRun, at: string) => ({ commit: at, rc, host, runId });
  const row: FindingProofRow = { schema: 'finding-proof@1', at: now.toISOString(), cell: input.cell, pr, head, finding: text, text: finding.text.slice(0, 400), from: repair ? head : earlier!.head,
    fixLines: checked.fixLines, scene: input.scene, green: seen(green, input.main), red: { ...seen(red, commit), output: red.output },
    ...(repair ? { repairedBy: { pr: repair.pr, landed: repair.landed } } : {}), ...(gone ? { check: gone.check } : {}) };
  const file = proofFile(stateRoot, pr, head);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(row)}\n`);
  return { row };
}
