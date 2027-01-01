// REVIEW-CAP-MAINMERGE-EXEMPT: does a head only merge main into what was reviewed? The trees are compared, so an edit hidden in a merge says no.
// Asked by the review command (no new round) and by the judge (the review before it still stands).
import { mergeTree } from '../kit/smart-merge/merge-tree.js';

const COMMIT_OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

export function classifyMainMergeOnlyCapExemptHead(
  records: ReadonlyArray<{ head?: string; reviewedAt?: number }>,
  head: string | undefined,
  baseRefName: string | undefined,
  baseRefOid: string | undefined,
  git: ((args: string[], timeoutMs: number) => { status: number | null; stdout: string; stderr: string }) | undefined,
): string | undefined {
  if (!git || !head || !COMMIT_OID.test(head) || baseRefName !== 'main'
    || !baseRefOid || !COMMIT_OID.test(baseRefOid)) return undefined;
  const latest = records.reduce<{ head?: string; reviewedAt?: number } | undefined>(
    (acc, record) => !acc || (record.reviewedAt ?? 0) > (acc.reviewedAt ?? 0) ? record : acc, undefined,
  );
  const base = latest?.head;
  if (!base || !COMMIT_OID.test(base) || base.toLowerCase() === head.toLowerCase()) return undefined;
  const parents = git(['rev-list', '--parents', '-n', '1', head], 10_000);
  const fields = parents.stdout.trim().split(/\s+/);
  if (parents.status !== 0 || fields[0]?.toLowerCase() !== head.toLowerCase() || fields.length !== 3
    || !COMMIT_OID.test(fields[1] ?? '') || !COMMIT_OID.test(fields[2] ?? '')) return undefined;
  const firstParent = fields[1]!.toLowerCase();
  const mainParent = fields[2]!.toLowerCase();
  if (git(['merge-base', '--is-ancestor', base.toLowerCase(), firstParent], 10_000).status !== 0) return undefined;
  if (git(['merge-base', '--is-ancestor', mainParent, baseRefOid.toLowerCase()], 10_000).status !== 0) return undefined;
  const firstParentHistory = git(['rev-list', '--first-parent', firstParent], 10_000);
  if (firstParentHistory.status !== 0) return undefined;
  const firstParentCommits = firstParentHistory.stdout.trim().split(/\s+/).filter(Boolean);
  const reviewedIndex = firstParentCommits.findIndex((commit) => commit.toLowerCase() === base.toLowerCase());
  if (reviewedIndex < 0) return undefined; // The reviewed head must be on the first-parent lineage.
  for (const commit of firstParentCommits.slice(0, reviewedIndex)) {
    const commitParents = git(['rev-list', '--parents', '-n', '1', commit], 10_000);
    const commitFields = commitParents.stdout.trim().split(/\s+/);
    if (commitParents.status !== 0 || commitFields[0]?.toLowerCase() !== commit.toLowerCase()
      || commitFields.length !== 3 || !COMMIT_OID.test(commitFields[1] ?? '') || !COMMIT_OID.test(commitFields[2] ?? '')) return undefined;
    const intermediateFirst = commitFields[1]!.toLowerCase();
    const intermediateMain = commitFields[2]!.toLowerCase();
    if (git(['merge-base', '--is-ancestor', intermediateMain, baseRefOid.toLowerCase()], 10_000).status !== 0) return undefined;
    const intermediateTree = mergeTree(args => git(args, 10_000), intermediateFirst, intermediateMain, [], []);
    const actualIntermediateTree = git(['rev-parse', `${commit.toLowerCase()}^{tree}`], 10_000);
    const expectedIntermediateTree = intermediateTree.stdout.trim().split(/\s+/)[0];
    if (intermediateTree.status !== 0 || !expectedIntermediateTree || actualIntermediateTree.status !== 0
      || actualIntermediateTree.stdout.trim().toLowerCase() !== expectedIntermediateTree.toLowerCase()) return undefined;
  }
  const mergedTree = mergeTree(args => git(args, 10_000), firstParent, mainParent, [], []);
  if (mergedTree.status !== 0) return undefined; // Conflicts require a human resolution and are not cap-exempt.
  const expectedTree = mergedTree.stdout.trim().split(/\s+/)[0];
  const actualTree = git(['rev-parse', `${head.toLowerCase()}^{tree}`], 10_000);
  if (!expectedTree || actualTree.status !== 0 || actualTree.stdout.trim().toLowerCase() !== expectedTree.toLowerCase()) return undefined;
  return head.toLowerCase();
}
