// RECEIPT-DELTA-CARRY-1 — classify the change since the receipt's measured head.
// An unreadable comparison never carries a receipt forward.
import { gitAt } from '../git-fs/smart-run.js';

export type ReceiptDeltaVerdict =
  | { verdict: 'preserve'; affectedChecks: string[] }
  | { verdict: 'delta'; parentHead: string; affectedChecks: string[] }
  | { verdict: 'full'; affectedChecks: string[] };

const sha = /^[0-9a-f]{40}$/iu;
const source = /^(?:src|scripts|test)\/.+\.(?:[cm]?[jt]sx?)$/u;

/** Compare a new head against the head covered by an existing receipt, not the current working tree. */
export function receiptDelta(repo: string, previousHead: string, head: string): ReceiptDeltaVerdict {
  const full: ReceiptDeltaVerdict = { verdict: 'full', affectedChecks: [] };
  if (!sha.test(previousHead) || !sha.test(head)) return full;
  const git = gitAt(repo);
  if (git(['merge-base', '--is-ancestor', previousHead, head]).status !== 0) return full;
  const changed = git(['diff', '--name-only', '-z', previousHead, head]);
  if (changed.status !== 0) return full;
  const files = changed.stdout.split('\0').filter(Boolean);
  if (files.every(file => file.startsWith('docs/') || file.endsWith('.md'))) {
    return { verdict: 'preserve', affectedChecks: [] };
  }
  if (files.length === 1 && /^\.rules\/reviews(?:\/|$)/u.test(files[0]!)) {
    const file = files[0]!;
    const before = git(['show', `${previousHead}:${file}`]);
    const after = git(['show', `${head}:${file}`]);
    if (before.status === 0 && after.status === 0 && before.stdout.endsWith('\n')
      && after.stdout.startsWith(before.stdout)
      && /^[^\n]+\n$/u.test(after.stdout.slice(before.stdout.length))) {
      return { verdict: 'preserve', affectedChecks: [] };
    }
  }
  if (files.length === 1 && source.test(files[0]!)) {
    const file = files[0]!;
    const checks = new Set<string>(['changed-tsc']);
    if (/\.test\.[cm]?[jt]sx?$/u.test(file)) {
      checks.add(file);
    } else {
      const sibling = file.replace(/(\.[cm]?[jt]sx?)$/u, '.test$1');
      if (git(['cat-file', '-e', `${head}:${sibling}`]).status === 0) checks.add(sibling);
    }
    return { verdict: 'delta', parentHead: previousHead, affectedChecks: [...checks] };
  }
  return full;
}
