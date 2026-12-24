// MAIN-REPAIR-PROOF-IS-THE-RED-TEST (12-25): a repair of main ends when the test that was red on main is green. Its goal also asked for a new scene that
// the instructions never named: 25 green repairs waited on it. The check measures the named test on main and on the PR; the landing gate reads that record.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failingFile } from '../failure-inbox/close-evidence.js';
import { readLedger } from '../fleet-conductor/graph-nodes.js';
import { redTestProof } from './cheap-check.js';
import type { Job } from './index.js';
import { contractFromDocument } from '../goal-contract/index.js';

export interface PrGoal { id: string; kind?: string; goal: string }
const kept = new Map<string, { at: number; goals: Map<number, PrGoal> }>();
const KEEP_MS = 60_000; // not-policy: the goal text of a PR does not change; the ledger is 100 MB and one look reads it once, not once for every PR
export function goalOfPr(stateRoot: string, pr: number, now = Date.now()): PrGoal | undefined {
  const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
  let row = kept.get(dir);
  if (!row || now - row.at > KEEP_MS || now < row.at) {
    const goals = new Map<number, PrGoal>();
    for (const g of Object.values(readLedger({ dir }).goals)) if (g.pr && g.goal && !goals.has(g.pr)) goals.set(g.pr, { id: g.id, kind: g.kind, goal: g.goal });
    kept.set(dir, row = { at: now, goals });
  }
  return row.goals.get(pr);
}

/** `file > suite > case` of the failure this goal repairs · null = the goal is no repair of main or names no test. */
export function redTestOf(goal: PrGoal | undefined): string | null {
  if (goal?.kind !== 'main-red') return null;
  const contract = contractFromDocument(goal.goal);
  if ('value' in contract && contract.value.red_test) return contract.value.red_test;
  const raw = /"ref":("(?:[^"\\]|\\.)*")/u.exec(goal.goal)?.[1];
  try { const ref: unknown = raw && JSON.parse(raw); return typeof ref === 'string' && failingFile({ kind: 'main-red', ref }) ? ref : null; } catch { return null; }
}

/** null = the red test is proven · otherwise the typed refusal explains why. */
export type RedTestRefusal = { kind: 'missing-scene' | 'no-test' | 'test-changed' | 'no-check' | 'check-red' | 'not-measured' | 'head-not-green' | 'main-not-red'; why: string };
export const changedTestOrScene = (test: string, files: readonly string[]): string | undefined => files.find(f =>
  f === failingFile({ kind: 'main-red', ref: test }) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) || f.startsWith('src/ux-sim/'));
export function redTestRefusal(goal: PrGoal, missing: readonly string[], pr: { number: number; head: string }, files: readonly string[], jobs: readonly Job[], valid: (job: Job) => boolean): RedTestRefusal | null {
  const refuse = (kind: RedTestRefusal['kind'], why: string): RedTestRefusal => ({ kind, why });
  if (missing.some(m => m !== `scene:supervisors/GOAL-${goal.id}-PROOF`)) return refuse('missing-scene', 'more than the new scene is missing');
  const test = redTestOf(goal);
  if (!test) return refuse('no-test', 'the failure names no test');
  // A repair that changes the test, or a scene and its expected answer, could be green because it asks for less.
  const own = changedTestOrScene(test, files);
  if (own) return refuse('test-changed', `the repair changes a test: ${own}`);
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
