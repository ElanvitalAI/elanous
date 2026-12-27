import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import type { SmartMergeReceipt } from './plan.js';
import { exportListRefusal } from '../../kit/smart-merge/export-list-refs.js';

/** The verified patch over the pinned main and tree returned by the check-server graph. */
export type HeadMoveReceipt = SmartMergeReceipt & { mainPatch: string; resultTree: string };

/** What a check server says when a clash needs a brain and it has no road to HQ's relay. */
export const NO_BRAIN_ROAD = 'no-brain-road' as const;

/** The old head's GREEN may follow the solved one only when what the merge added was measured green. */
export const greenFollows = (hadGreen: boolean, r: Pick<HeadMoveReceipt, 'verify'> | undefined): boolean => hadGreen && r?.verify?.checks === 'green';

/** Materialize only the pinned tree in a private index, then push a two-parent commit without force. */
export function pushHeadMoveReceipt(git: GitRun, scratch: string, remote: string,
  expected: { pr: number; head: string; main: string; branch: string }, r: HeadMoveReceipt): string {
  const sha = /^[0-9a-f]{40}$/u;
  if (!r || r.schema !== 'smart-merge-receipt/1' || r.pr !== expected.pr || r.branch !== expected.branch ||
      r.headBefore !== expected.head || r.headAfter !== expected.head || r.main !== expected.main || r.status !== 'merged' ||
      !sha.test(r.headBefore) || !sha.test(r.main) || !sha.test(r.resultTree) || typeof r.mainPatch !== 'string' ||
      r.verify?.markers !== 'ok' || r.verify?.revertGuard !== 'ok' || r.verify?.staleBase !== 'ok' ||
      !['green', 'unmeasured'].includes(r.verify?.checks)) throw Error('invalid or unverified head-move receipt');
  if (git(['check-ref-format', `refs/heads/${expected.branch}`]).status !== 0) throw Error('invalid branch');
  const dir = mkdtempSync(join(scratch, 'head-move-'));
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    if (git(['read-tree', expected.main], { env }).status !== 0 ||
        (r.mainPatch && git(['apply', '--cached', '--binary', '--whitespace=nowarn', '-'], { env, input: r.mainPatch }).status !== 0)) throw Error('head-move patch failed');
    const tree = git(['write-tree'], { env });
    if (tree.status !== 0 || tree.stdout.trim() !== r.resultTree) throw Error('head-move tree mismatch');
    // Main takes a landing every half minute while a clash is solved: the merge with the main it was solved on is pushed, and what main got since is
    // the landing check's to measure. Only the author's own push voids the answer.
    const refs = git(['ls-remote', remote, `refs/heads/${expected.branch}`]);
    if (refs.status !== 0) throw Error('head-move remote refs unavailable');
    if (refs.stdout.split('\t')[0] !== expected.head) throw Error('head moved'); // not-policy: the id is the first column
    const commit = git([...SMART_MERGE_IDENTITY, 'commit-tree', r.resultTree, '-p', expected.head, '-p', expected.main, '-m', `Merge main into #${expected.pr} (smart-merge-graph)`]);
    const head = commit.stdout.trim();
    if (commit.status !== 0 || !sha.test(head)) throw Error('head-move commit failed');
    const base = git(['merge-base', expected.head, expected.main]);
    if (base.status !== 0 || !base.stdout.trim()) throw Error('Export-list merge-base unreadable — nothing pushed');
    const card = exportListRefusal(git, base.stdout.trim(), expected.head, expected.main, head);
    if (card) throw Error(card);
    const pushed = git(['push', remote, `${head}:refs/heads/${expected.branch}`]);
    if (pushed.status !== 0) throw Error(`head-move push rejected: ${pushed.stderr.trim()}`);
    return head;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
