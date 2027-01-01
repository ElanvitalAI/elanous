// WORKTREE-REF-DELETE-GUARD (12-15 01:3x KST): on a case-insensitive filesystem (APFS · NTFS default) a branch `OP/x` written into an
// existing `refs/heads/op/` directory is packed by pack-refs as `refs/heads/op/x`; the worktree's HEAD still names `refs/heads/OP/x`.
// A cleanup that compared checkouts case-sensitively saw `op/x` as «not checked out» and deleted it — which on APFS unlinks the
// checkout's own loose file and reflog (mshq 23 · msb1 134 · minim5 24 · minih 4 worktrees went unborn · restored from reflogs).
// Scene: a worktree on `OP/topic` ⊕ a folded packed copy `refs/heads/op/topic` (what pack-refs leaves on APFS) ⊕ one ordinary merged
// branch → the guardian's branches step, pin-liveness ref port, and Git hygiene keep the folded copy.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAINT_STEPS } from '../../../guardian-agent/maintenance.js';
import { convergeGitHost } from '../../../kit/git-ref-hygiene/host.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import { refPort, type GitRunner } from '../../../kit/pin-liveness/git.js';
import type { PinVerdict } from '../../../kit/pin-liveness/index.js';
import type { SimWorldScenario } from '../types.js';

const ID = { 'user.name': 'Fixture', 'user.email': 'fixture@example.com' };
const idArgs = Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]);

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', [...idArgs, ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** The HQ shape the guardian's branches step walks: $HOME/elanous-hq/repo.git with a linked worktree on `OP/topic`. */
export function foldedCheckoutRepo(home: string) {
  const repo = join(home, 'elanous-hq', 'repo.git');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '--initial-branch', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  const sha = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'update-ref', 'refs/remotes/origin/main', sha);
  const linked = join(home, 'wt-topic');
  git(repo, 'worktree', 'add', '-q', '-b', 'OP/topic', linked, sha);
  git(repo, 'branch', 'stale-merged', sha);
  git(repo, 'pack-refs', '--all');
  // What pack-refs leaves on APFS when `OP/topic`'s loose file sat in an `op/` directory: the same tip under the folded name.
  const packed = join(repo, '.git', 'packed-refs');
  const lines = readFileSync(packed, 'utf8').split('\n').filter(Boolean);
  const header = lines.filter((l) => l.startsWith('#'));
  const rows = [...lines.filter((l) => !l.startsWith('#')), `${sha} refs/heads/op/topic`]
    .sort((a, b) => (a.split(' ')[1]! < b.split(' ')[1]! ? -1 : 1));
  writeFileSync(packed, `${[...header, ...rows].join('\n')}\n`);
  const refs = () => git(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads').split('\n');
  return { repo, linked, sha, refs };
}

export function runWorktreeRefDeleteGuard(home: string) {
  const { repo, linked, sha, refs } = foldedCheckoutRepo(home);
  const before = refs();
  // (1) the guardian's sanitize step «merged local branches» — its real shell line, against this HQ shape.
  const step = MAINT_STEPS.find((s) => s.id === 'branches')!;
  const ran = spawnSync('bash', ['-c', step.cmd], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
  const afterMaint = refs();
  const headResolves = git(linked, 'rev-parse', '--verify', 'HEAD') === sha;
  // (2) the pin-liveness ref port's plan for the folded copy (a landed · PR-closed ref — its verdict is «ended»).
  const runner: GitRunner = (args) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    return { ok: r.status === 0, out: r.stdout, err: r.stderr };
  };
  const port = refPort(runner, 'refs/heads/main', () => ({ openPrUpdatedMs: null, prClosed: true }));
  const ended: PinVerdict = { kind: 'branch', id: 'op/topic', state: 'ended', weight: 0, idleMin: null, basis: 'landed' };
  const facts = { ref: 'op/topic', full: 'refs/heads/op/topic', oid: sha, kind: 'branch', ownCommits: 0, lastCommitMs: null, landed: true, openPrUpdatedMs: null, prClosed: true } as const;
  const plan = port.plan(facts, ended);
  // (3) Git hygiene runs against the same fixture with a local forge remote confirming `main` (GIT-REF-HYGIENE-NARROW: no forge remote = nothing is confirmed).
  git(repo, 'branch', 'hygiene-merged', sha);
  const policy = loadGitHygienePolicy();
  const origin = join(home, 'origin.git');
  git(home, 'init', '-q', '--bare', '--initial-branch', 'main', origin);
  const url = `https://${policy.fetch.forge_host}/sample/project.git`;
  git(repo, 'remote', 'add', 'origin', url);
  git(repo, 'config', `url.${origin}.insteadOf`, url);
  git(repo, 'push', '-q', 'origin', 'main');
  const hygienePolicy = {
    ...policy,
    fetch: { ...policy.fetch, base_refs: ['refs/heads/main'] },
    repos: { fixture: { paths: [repo], open_prs: false, allow_no_remote: true, ref_budget: 20 } },
  };
  const now = Date.now();
  // First observation pass starts the retention clock for packed refs like `refs/heads/op/topic`.
  convergeGitHost(hygienePolicy, now, home);
  const [hygiene] = convergeGitHost(hygienePolicy, now + 8 * 86_400_000, home); // past deletion.min_age_days
  const afterHygiene = refs();
  const headAfterHygiene = git(linked, 'rev-parse', '--verify', 'HEAD') === sha;
  return { before, afterMaint, maintRc: ran.status, headResolves, plan, hygiene, afterHygiene, headAfterHygiene };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKTREE-REF-DELETE-GUARD-SUPERVISORS',
  title: 'A case-folded copy of a checked-out branch is never deleted by ref cleanup (APFS: op/x ≡ OP/x)',
  async run(ctx) {
    const r = runWorktreeRefDeleteGuard(join(ctx.universeRoot, 'worktree-ref-delete-guard'));
    ctx.recorder.event('worktree-ref-delete-guard', {
      before: r.before, afterMaint: r.afterMaint, maintRc: r.maintRc, plan: r.plan.action,
      hygieneStatus: r.hygiene?.status, afterHygiene: r.afterHygiene,
    });
    const ok = r.before.includes('refs/heads/op/topic') && r.before.includes('refs/heads/stale-merged')
      && r.maintRc === 0
      && r.afterMaint.includes('refs/heads/op/topic') && r.afterMaint.includes('refs/heads/OP/topic')
      && !r.afterMaint.includes('refs/heads/stale-merged') // the step still does its job on an ordinary merged branch
      && r.headResolves && r.plan.action === 'keep' && r.plan.why === 'checked out in a worktree'
      && r.hygiene?.status === 'ok' && r.afterHygiene.includes('refs/heads/op/topic')
      && r.afterHygiene.includes('refs/heads/OP/topic') && !r.afterHygiene.includes('refs/heads/hygiene-merged')
      && r.headAfterHygiene;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(r) };
  },
}];
