// CAPSULE-WORKSPACE-FAULTS: a late duplicate merges once; a same-line clash and a split head are named and leave no worktree.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mergeUnionCode } from '../../../kit/elan-organ/union-code.js';
import type { CodeDeliverable } from '../../../worker/code-deliverable.js';
import type { SimWorldScenario } from '../types.js';

type Git = (cwd: string, args: readonly string[]) => string;

const gitOf = (): Git => (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
  '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function seed(root: string, git: Git) {
  const origin = join(root, 'origin.git');
  const repo = join(root, 'repo');
  mkdirSync(origin, { recursive: true });
  mkdirSync(repo, { recursive: true });
  git(origin, ['init', '--bare', '-q']);
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'shared.txt'), 'base\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  git(repo, ['remote', 'add', 'origin', origin]);
  git(repo, ['push', '-q', 'origin', 'main']);
  return { origin, repo, base: git(repo, ['rev-parse', 'HEAD']) };
}

function member(git: Git, repo: string, base: string, branch: string, file: string, body: string, line?: string): CodeDeliverable {
  const wt = join(repo, '..', `wt-${branch.replace(/\//g, '-')}`);
  git(repo, ['worktree', 'add', '-q', '-b', branch, wt, base]);
  if (line) {
    const text = git(wt, ['show', `HEAD:${file}`]).split('\n');
    text[0] = line;
    writeFileSync(join(wt, file), `${text.filter((_, i, all) => i < all.length - 1 || all[i] !== '').join('\n')}\n`);
  } else writeFileSync(join(wt, file), body);
  git(wt, ['add', file]);
  git(wt, ['commit', '-qm', branch]);
  const head = git(wt, ['rev-parse', 'HEAD']);
  git(repo, ['push', '-q', 'origin', `${head}:refs/heads/${branch}`]);
  git(repo, ['worktree', 'remove', '--force', wt]);
  return { kind: 'CODE', branch, base, head, files: [file], tests: { head, command: 'fixture check', exitCode: 0, receipt: `checked ${branch}` } };
}

function residue(git: Git, repo: string) {
  const branches = git(repo, ['ls-remote', '--heads', 'origin']).split('\n').filter(Boolean).map(row => row.split(/\s+/)[1]!.replace('refs/heads/', '')).sort();
  const worktrees = git(repo, ['worktree', 'list', '--porcelain']).split('\n\n').filter(block => block.includes('worktree ')).length;
  return { branches, worktrees };
}

export function unionCodeFaultScene(root: string, kind: 'late-duplicate' | 'patch-conflict' | 'two-heads') {
  const git = gitOf();
  const { repo, base } = seed(root, git);
  const before = residue(git, repo);
  if (kind === 'late-duplicate') {
    const a = member(git, repo, base, 'member/a', 'a.txt', 'a\n');
    const b = member(git, repo, base, 'member/b', 'b.txt', 'b\n');
    const merged = mergeUnionCode({ repo, base, branch: 'union/late' }, [a, b, { ...a }]);
    const after = residue(git, repo);
    const parents = git(repo, ['rev-list', '--parents', '-n', '1', merged.head]).split(' ');
    return {
      ok: merged.members.length === 2 && merged.members.map(m => m.branch).join(',') === 'member/a,member/b'
        && parents.length === 3 && git(repo, ['merge-base', '--is-ancestor', a.head, merged.head]) === ''
        && git(repo, ['show', `${merged.head}:a.txt`]) === 'a' && git(repo, ['show', `${merged.head}:b.txt`]) === 'b'
        && after.branches.includes('union/late') && after.worktrees === before.worktrees && after.worktrees === 1,
      members: merged.members.length, branches: after.branches, worktrees: after.worktrees,
    };
  }
  if (kind === 'patch-conflict') {
    const a = member(git, repo, base, 'member/a', 'shared.txt', '', 'from-a');
    const b = member(git, repo, base, 'member/b', 'shared.txt', '', 'from-b');
    let message = '';
    try { mergeUnionCode({ repo, base, branch: 'union/clash' }, [a, b]); }
    catch (error) { message = error instanceof Error ? error.message : String(error); }
    const after = residue(git, repo);
    return {
      ok: message.includes('member/b') && message.includes('shared.txt') && message.includes('member/a')
        && !after.branches.includes('union/clash') && after.branches.join(',') === before.branches.concat('member/a', 'member/b').sort().join(',')
        && after.worktrees === before.worktrees,
      message, branches: after.branches, worktrees: after.worktrees,
    };
  }
  const a = member(git, repo, base, 'member/a', 'a.txt', 'one\n');
  const other = member(git, repo, base, 'member/a-next', 'next.txt', 'two\n');
  // Same claimed branch, different published head. Each head stays on its own remote ref so validation can see both.
  const split = { ...other, branch: a.branch };
  let message = '';
  try { mergeUnionCode({ repo, base, branch: 'union/split' }, [a, split]); }
  catch (error) { message = error instanceof Error ? error.message : String(error); }
  const after = residue(git, repo);
  return {
    ok: message.includes(a.branch) && message.includes('two heads') && !after.branches.includes('union/split') && after.worktrees === before.worktrees,
    message, branches: after.branches, worktrees: after.worktrees,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = ([
  ['GOAL-UNION-CODE-FAULTS-LATE-DUPLICATE-PROOF', 'late-duplicate', 'A late duplicate of the same branch and head merges once'],
  ['UNION-CODE-FAULTS-PATCH-CONFLICT', 'patch-conflict', 'Same lines name the member, the files and the branches already merged'],
  ['UNION-CODE-FAULTS-SAME-BRANCH-TWO-HEADS', 'two-heads', 'One branch with two heads is refused before a worktree is added'],
] as const).map(([id, kind, title]) => ({
  id, title,
  async run(ctx) {
    const r = unionCodeFaultScene(join(ctx.universeRoot, kind), kind);
    ctx.recorder.event('union-code-fault', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'union code fault mismatch', diff: JSON.stringify(r) };
  },
}));
