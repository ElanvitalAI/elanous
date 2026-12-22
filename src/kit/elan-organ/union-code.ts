import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../git-fs/smart-run.js';
import { validateCodeDeliverable, type CodeDeliverable } from '../../worker/code-deliverable.js';

/** The aggregate door publishes exactly one branch candidate; PR creation stays with the caller. */
export function mergeUnionCode(input: { repo: string; base: string; branch: string }, members: readonly unknown[]) {
  const git = (cwd: string, args: readonly string[]) => {
    const r = gitAt(cwd)(args);
    if (r.status !== 0) throw new Error(r.stderr || `git ${args[0]} failed`);
    return r.stdout.trim();
  };
  if (!members.length) throw new Error('Union CODE requires members');
  const claimed = members.map(d => d as CodeDeliverable);
  for (let i = 0; i < claimed.length; i++) {
    const later = claimed.slice(i + 1).find(d => d?.branch === claimed[i]?.branch && d?.head !== claimed[i]?.head);
    if (later) throw new Error(`Union CODE branch ${claimed[i]!.branch} has two heads`);
  }
  const receipts = members.map(d => validateCodeDeliverable(d, input.base, args => git(input.repo, args)));
  const unique: CodeDeliverable[] = [];
  for (const receipt of receipts) {
    const prior = unique.find(d => d.branch === receipt.branch && d.head === receipt.head);
    if (!prior) unique.push(receipt);
  }
  git(input.repo, ['check-ref-format', `refs/heads/${input.branch}`]);
  if (git(input.repo, ['ls-remote', '--heads', 'origin', `refs/heads/${input.branch}`])) throw new Error('Union branch already exists');
  const dir = mkdtempSync(join(tmpdir(), 'union-code-'));
  let added = false;
  const merged: string[] = [];
  try {
    git(input.repo, ['worktree', 'add', '--detach', dir, input.base]); added = true;
    for (const d of unique) {
      const merge = gitAt(dir)([...SMART_MERGE_IDENTITY, '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-edit', d.head]);
      if (merge.status !== 0) {
        const files = git(dir, ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
        throw new Error(`Union CODE did not merge ${d.branch}; conflicting files: ${files.join(', ') || '(none)'}; already merged: ${merged.join(', ') || '(none)'}`);
      }
      merged.push(d.branch);
    }
    const head = git(dir, ['rev-parse', 'HEAD']);
    git(dir, ['push', 'origin', `${head}:refs/heads/${input.branch}`]);
    const remote = git(dir, ['ls-remote', '--heads', 'origin', `refs/heads/${input.branch}`]).split(/\s+/)[0];
    if (remote !== head) throw new Error('Union push head mismatch');
    return { branch: input.branch, base: input.base, head, members: unique, prCandidates: [{ head: input.branch, base: input.base }] };
  } finally {
    if (added) git(input.repo, ['worktree', 'remove', '--force', dir]);
    rmSync(dir, { recursive: true, force: true });
  }
}
