// 12-31: the review command refuses another round when every core finding of the first round is closed (CEO 12-14), and the judge went on asking for a clear
// review: 32 landed pull requests waited for something that nobody could give. Real: everything JUDGE-READS-EDGE-RULING runs. Seeded: the saved reviews.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { contractReviewAtLanded } from '../../../kit/requirement-judge/contract-review.js';
import type { SimWorldScenario } from '../types.js';
import { judgeSigns, type Case } from './JUDGE-READS-EDGE-RULING.js';

const FIRST = 'The slot refusal is stored as a result and is used again.', SECOND = 'The old policy file turns the gate off.', LATE = 'The lock is not taken after five seconds.';
const HEAD = 'd'.repeat(40), NONE: readonly string[] = [];
const fixed = (text: string) => ({ text, class: 'core', fixed: true });
const round = (open: readonly string[], closed: readonly string[], core: readonly string[] = [FIRST, SECOND]) =>
  ({ r1Eval: { v: 1, pr: 1, head: HEAD, core: core.map(text => ({ text })), edges: [] }, r1Gate: { open, closed } });
const both = [fixed(FIRST), fixed(SECOND)], closed = round([], [FIRST, SECOND]);
const SAID = [` all r1 cores are closed (2 of the first review ${HEAD.slice(0, 12)}, closed 2026-12-23T04:00:00.000Z): counted as a clear review`];

const CASES: readonly Case[] = [
  { cell: 'FIRST-ALL-CLOSED', signs: true, findings: both, saved: closed, says: SAID, rows: [] },
  { cell: 'FIRST-LATER-CORE-IS-NO-STOP', signs: true, findings: [...both, { text: LATE, class: 'core' }], saved: { ...closed, verdict: 'warn', mustFix: [] }, says: SAID, rows: [] },
  { cell: 'FIRST-NO-ROUND-SAVED', signs: false, findings: both, rows: [] },
  { cell: 'FIRST-ONE-OPEN', signs: false, findings: [fixed(FIRST)], saved: round([SECOND], [FIRST]), rows: [] },
  { cell: 'FIRST-ONE-NOT-RECORDED', signs: false, findings: both, saved: round([], [FIRST]), rows: [] },
  { cell: 'FIRST-HAD-NO-CORE', signs: false, findings: [fixed(LATE)], saved: round([], [], []), rows: [] },
  { cell: 'FIRST-FAILED-AGAIN', signs: false, findings: both, saved: { ...closed, verdict: 'fail' }, rows: [] },
  { cell: 'FIRST-WORK-UNFINISHED', signs: false, findings: [...both, { text: '새 기능 미완: the new reader is called by nothing.', class: 'edge' }], saved: closed, rows: [] },
  { cell: 'FIRST-PROOF-WEAK', signs: false, findings: [...both, { text: '증명 부족: the scene never enters through the shipped entry.', class: 'edge' }], saved: closed, rows: [] },
  { cell: 'FIRST-SECURITY', signs: false, findings: both, security: ['A token is written to the log.'], saved: closed, rows: [] },
  { cell: 'FIRST-SECURITY-KIND', signs: false, findings: [...both, { text: LATE, class: 'edge', category: 'auth' }], saved: closed, rows: [] },
  { cell: 'FIRST-CORE-ABOUT-A-SECRET', signs: false, findings: [fixed('A secret is written to the log.')], saved: round([], ['A secret is written to the log.'], ['A secret is written to the log.']), rows: [] },
  { cell: 'FIRST-CELL-ABOUT-MONEY', signs: false, promise: 'A payment is taken once', findings: both, saved: closed, rows: [] },
  { cell: 'FIRST-CELL-ABOUT-DELETION', signs: false, promise: 'The deletion of a folder can be undone', findings: both, saved: closed, rows: [] },
  { cell: 'FIRST-OTHER-HEAD', signs: false, findings: both, saved: { ...closed, headCommit: 'e'.repeat(40) }, says: NONE, rows: [] },
];

/** A pull request that was reviewed, then only took main in, and landed: the review before counts. With one line of its own beside the merge it does not. */
function mergeOnly(root: string): { clean: boolean; edited: boolean } {
  const repo = join(root, 'merge-repo'), results = join(root, 'merge-state', 'review-results'); mkdirSync(repo, { recursive: true }); mkdirSync(results, { recursive: true });
  const git = (...args: string[]): string => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const write = (file: string, text: string, subject: string): string => { writeFileSync(join(repo, file), text); git('add', '-A'); git('commit', '-q', '-m', subject); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main'); const start = write('a.txt', 'one', 'start'), main = write('b.txt', 'two', 'main goes on'); git('update-ref', 'refs/remotes/origin/main', main);
  const landed = (pr: number, own: boolean): boolean => {
    git('checkout', '-q', '-b', `pr-${pr}`, start); const reviewed = write('c.txt', 'mine', 'the change'); git('merge', '-q', '--no-ff', '--no-commit', 'main');
    if (own) writeFileSync(join(repo, 'c.txt'), 'mine, and one line nobody read'); git('add', '-A'); git('commit', '-q', '-m', 'merge main');
    writeFileSync(join(results, `pr-${pr}-${reviewed.slice(0, 12)}.json`), `${JSON.stringify({ pr, reviewed: true, headCommit: reviewed, at: '2026-12-23T04:00:00.000Z', verdict: 'warn', mustFix: [], securityFindings: [], findings: both, ...closed })}\n`);
    return contractReviewAtLanded(join(root, 'merge-state'), pr, git('rev-parse', 'HEAD'), { repo }).reviewFirstRound?.reviewedHead === reviewed;
  };
  return { clean: landed(9_300_001, false), edited: landed(9_300_002, true) };
}

const judged = judgeSigns('FIRST-ROUND-CLOSED-COUNTS', 'A landed head whose first core findings are all recorded as closed frees an ordinary cell, and nothing else does', CASES);
export const simWorldScenarios: readonly SimWorldScenario[] = [{ ...judged, async run(ctx) {
  const merged = mergeOnly(ctx.universeRoot); ctx.recorder.event('merge-only', merged);
  if (!merged.clean || merged.edited) return { ok: false, reason: 'a landed head that only takes main in is read wrongly', diff: JSON.stringify(merged) };
  return judged.run(ctx);
} }];
