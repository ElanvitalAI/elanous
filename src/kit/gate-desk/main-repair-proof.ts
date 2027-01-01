// MAIN-REPAIR-PROOF-IS-THE-RED-TEST (12-25): a repair of main ends when the test that was red on main is green. Its goal also asked for a new scene that
// the instructions never named: 25 green repairs waited on it. The check measures the named test on main and on the PR; the landing gate reads that record.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failingFile } from '../failure-inbox/close-evidence.js';
import { plainTest } from '../failure-inbox/test-name.js';
import { readLedger, type GoalRow } from '../fleet-conductor/graph-nodes.js';
import { redTestProof } from './cheap-check.js';
import type { Job } from './index.js';
import { contractFromDocument } from '../goal-contract/index.js';
import type { GitRun } from '../../git-fs/smart-run.js';
import { openCore, readReviewProof } from '../review-loop/proof.js';
import type { ReviewRecord } from '../../land-graph/review-hold.js';

export interface PrGoal { id: string; kind?: string; goal: string }
/** A row of the ledger as it stands there: it may have no text. */
type LedgerGoal = Pick<GoalRow, 'id' | 'kind' | 'goal'>;
const kept = new Map<string, { at: number; goals: Map<number, LedgerGoal[]> }>();
const KEEP_MS = 60_000; // not-policy: the goal text of a PR does not change; the ledger is 100 MB and one look reads it once, not once for every PR
/** A goal that mends an open PR on its own branch is not what that PR was made for: its proof is the green check of the new head, which every
 *  landing asks for anyway. 12-28: a dozen mended PRs were refused for a scene `GOAL-LAND-REPAIR-<pr>-PROOF` that nobody owed. */
const repairsThatPr = (g: { id: string; kind?: unknown; pr?: unknown }): boolean => g.kind === 'land-repair' && new RegExp(`^LAND-REPAIR-${g.pr}(?:-|$)`, 'u').test(g.id);
/** The goal a PR was made for. */
export function goalOfPr(stateRoot: string, pr: number, now = Date.now()): PrGoal | undefined {
  const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
  let row = kept.get(dir);
  if (!row || now - row.at > KEEP_MS || now < row.at) {
    // The text of an ended goal is a file of its own that opens when it is read: only the goals of the PR that is asked about are read (12-28: 7,463 files for one PR).
    const goals = new Map<number, LedgerGoal[]>();
    for (const g of Object.values(readLedger({ dir }).goals)) if (g.pr && !repairsThatPr(g)) goals.set(g.pr, [...goals.get(g.pr) ?? [], g]);
    kept.set(dir, row = { at: now, goals });
  }
  for (const { id, kind, goal } of row.goals.get(pr) ?? []) if (goal) return { id, kind, goal };
  return undefined;
}

/** `file > suite > case` of the failure this goal repairs · null = the goal is no repair of main or names no test. */
export function redTestOf(goal: PrGoal | undefined): string | null {
  if (goal?.kind !== 'main-red') return null;
  const contract = contractFromDocument(goal.goal);
  if ('value' in contract && contract.value.red_test) return contract.value.red_test;
  const raw = /"ref":("(?:[^"\\]|\\.)*")/u.exec(goal.goal)?.[1];
  try { const ref: unknown = raw && JSON.parse(raw); return typeof ref === 'string' && failingFile({ kind: 'main-red', ref }) ? plainTest(ref) : null; } catch { return null; }
}

/** null = the red test is proven · otherwise the typed refusal explains why. */
export type RedTestRefusal = { kind: 'missing-scene' | 'no-test' | 'test-changed' | 'no-check' | 'check-red' | 'not-measured' | 'head-not-green' | 'main-not-red'; why: string };
export const changedTestOrScene = (test: string, files: readonly string[]): string | undefined => files.find(f =>
  f === failingFile({ kind: 'main-red', ref: test }) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) || f.startsWith('src/ux-sim/'));
/** This exception needs a genuine, clear review of this very head. */
export function namedChangeReviewClear(head: string, reviews: readonly ReviewRecord[]): boolean {
  return reviews.some(r => r.head === head && ['pass', 'warn'].includes(r.verdict.toLowerCase()) && !r.scope && !r.demotedCore &&
    (r.proof ? r.proof.invalidFindings !== true && Array.isArray(r.proof.findings) && openCore(r.proof).length === 0 : r.must === 0));
}
/** A same-head verdict predating a body edit did not answer the new question. */
export function namedChangeReviewMatches(head: string, body: string, saved: unknown): boolean {
  const lines = body.split(/\r?\n/).filter(line => line.startsWith('Behaviour changed by:'));
  if (lines.length !== 1 || !saved || typeof saved !== 'object') return false;
  const row = saved as Record<string, unknown>, proof = readReviewProof(row);
  return row.headCommit === head && row.reviewed === true && row.namedBehaviourChangedBy === lines[0] &&
    typeof row.verdict === 'string' && ['pass', 'warn'].includes(row.verdict.toLowerCase()) &&
    Array.isArray(row.mustFix) && row.mustFix.length === 0 && proof.invalidFindings !== true && openCore(proof).length === 0;
}
/** Git is injected so each answer is measured against one repository, without network access. null means proven. */
export function namedBehaviourRefusal(body: string, head: string, git: GitRun): string | null {
  const lines = body.split(/\r?\n/).filter(line => line.startsWith('Behaviour changed by:'));
  const match = lines.length === 1 ? /^Behaviour changed by: #([1-9]\d*) — ([^\r\n]+) — (.+)$/.exec(lines[0]!) : null;
  if (!match) return 'exactly one named behaviour change is required';
  const [, number, file, line] = match;
  if (!number || !file || !line) return 'exactly one named behaviour change is required';
  if (!/^[\w@./-]+$/.test(file) || file.startsWith('/') || file.split('/').includes('..') || /(?:^|\/)(?:test|tests|__tests__|scenes?|fixtures?|expected)(?:\/|$)/i.test(file) || /(?:^|[./_-])(?:test|spec|scene|expected)(?:[./_-]|$)/i.test(file) || file.startsWith('src/ux-sim/')) return 'the named file is not a product file';
  const ref = git(['rev-parse', '--verify', 'origin/main^{commit}']);
  const main = ref.stdout.trim();
  if (ref.status !== 0 || !/^[a-f0-9]{40,64}$/.test(main)) return 'main history is unreadable';
  const log = git(['log', '--format=%H%x09%s', main]);
  if (log.status !== 0) return 'main history is unreadable';
  const commits = log.stdout.split('\n').filter(row => row.endsWith(`(#${number})`)).map(row => row.split('\t')[0]!).filter(s => /^[a-f0-9]{40,64}$/.test(s));
  if (commits.length !== 1) return `merged pull request #${number} was not found uniquely on main`;
  const commit = commits[0]!;
  const diff = git(['diff', '--no-ext-diff', '--no-renames', '--unified=0', `${commit}^`, commit, '--', `:(literal)${file}`]);
  if (diff.status !== 0) return 'the named change is unreadable';
  let inHunk = false, added = false;
  for (const s of diff.stdout.split('\n')) {
    if (s.startsWith('diff --git ')) inHunk = false;
    else if (s.startsWith('@@ ')) inHunk = true;
    else if (inHunk && s === `+${line}`) added = true;
  }
  if (!added) return 'the named line was not added to the product file by that pull request';
  const current = git(['show', `${main}:${file}`]);
  if (current.status !== 0) return 'the product file on main is unreadable';
  if (!current.stdout.split('\n').includes(line)) return 'the named line is no longer on main';
  const deleted = git(['diff', '--no-renames', '--name-only', '--diff-filter=D', '-z', `${main}...${head}`]);
  if (deleted.status !== 0) return 'the repair deletions are unreadable';
  if (deleted.stdout.split('\0').some(f => f && changedTestOrScene('', [f]))) return 'the repair deletes a test or scene';
  return null;
}
export function redTestRefusal(goal: PrGoal, missing: readonly string[], pr: { number: number; head: string; body?: string }, files: readonly string[], jobs: readonly Job[], valid: (job: Job) => boolean, git?: GitRun): RedTestRefusal | null {
  const refuse = (kind: RedTestRefusal['kind'], why: string): RedTestRefusal => ({ kind, why });
  if (missing.some(m => m !== `scene:supervisors/GOAL-${goal.id}-PROOF`)) return refuse('missing-scene', 'more than the new scene is missing');
  const test = redTestOf(goal);
  if (!test) return refuse('no-test', 'the failure names no test');
  // A repair that changes the test, or a scene and its expected answer, could be green because it asks for less.
  const own = changedTestOrScene(test, files);
  if (own) {
    const scene = files.find(f => f.startsWith('src/ux-sim/') && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
    if (scene) return refuse('test-changed', `the repair changes a scene: ${scene}`);
    const reason = git ? namedBehaviourRefusal(pr.body ?? '', pr.head, git) : 'the named change was not measured';
    if (reason) return refuse('test-changed', `the repair changes a test: ${own} · ${reason}`);
  }
  const rows = jobs.filter(j => j.kind === 'cheap-check' && j.status === 'done' && j.params.pr === String(pr.number) && j.params.head === pr.head && valid(j))
    .sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt));
  if (!rows.length) return refuse('no-check', 'no check of this head yet');
  if (rows[0]!.result?.rc !== 0) return refuse('check-red', 'the newest check of this head is red');
  let proof: ReturnType<typeof redTestProof> = null;
  try { proof = redTestProof(JSON.parse(readFileSync(rows[0]!.result!.receiptPath!, 'utf8')).redTest); } catch { /* unreadable is not proof */ }
  if (proof?.test !== test || proof.main !== rows[0]!.params.main) return refuse('not-measured', 'the check did not measure the red test');
  if (proof.after !== 'pass') return refuse('head-not-green', `the test is not green on this head: ${proof.after}`);
  return proof.before === 'fail' ? null : refuse('main-not-red', `the test was not red on main ${proof.main.slice(0, 12)}: ${proof.before}`);
}
