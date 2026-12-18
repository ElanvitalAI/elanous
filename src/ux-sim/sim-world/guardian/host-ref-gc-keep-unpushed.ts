import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MAINT_STEPS } from '../../../guardian-agent/maintenance.js';
import { convergeGitHost } from '../../../kit/git-ref-hygiene/host.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import type { SimWorldScenario } from '../types.js';

// SHA-1 empty-tree commits with fixed identity, timestamp and messages.
const base = '78288e246c7e089124a3ac5be1662d6ab76e278d';
const tip = '0fa1eaf25b65a1540a3370916e20139397554fb4';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-REF-GC-KEEP-UNPUSHED',
  title: 'Host cleanup preserves unpushed branch tips and records each skip',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'host');
    const repo = join(home, 'elanous-hq', 'repo.git');
    mkdirSync(repo, { recursive: true });
    const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Fixture', GIT_COMMITTER_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.com', GIT_COMMITTER_EMAIL: 'fixture@example.com',
      GIT_AUTHOR_DATE: '1700000000 +0000', GIT_COMMITTER_DATE: '1700000000 +0000' };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
    git('init', '-q', '--object-format=sha1', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    const origin = join(home, 'origin.git');
    git('init', '-q', '--bare', '-b', 'main', origin);
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', 'main');
    git('branch', 'merged');
    git('branch', 'OP/native');
    git('pack-refs', '--all');
    // A differently cased packed alias can share the newer loose file on APFS.
    git('branch', 'op/native');
    git('pack-refs', '--all');
    git('switch', '-q', 'OP/native');
    git('commit', '-q', '--allow-empty', '-m', 'unpushed');
    git('branch', 'loose-only');
    git('switch', '-q', 'main');
    const packed = readFileSync(join(repo, '.git/packed-refs'), 'utf8');
    const loose = readFileSync(join(repo, '.git/refs/heads/OP/native'), 'utf8').trim();
    const stale = join(home, 'stale');
    git('worktree', 'add', '-q', '--detach', stale);
    rmSync(stale, { recursive: true });
    const admin = join(repo, '.git/worktrees/stale');
    const hadAdmin = existsSync(admin);
    const [row] = convergeGitHost({ ...loadGitHygienePolicy(),
      repos: { fixture: { paths: [repo], open_prs: false, ref_budget: 20 } } }, Date.now(), home);
    execFileSync('bash', ['-c', MAINT_STEPS.find(step => step.id === 'worktrees')!.cmd], { env });
    const heads = git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads').split('\n');
    const C1 = heads.includes('refs/heads/loose-only ' + tip) && heads.includes('refs/heads/op/native ' + base);
    const E1 = hadAdmin && !existsSync(admin) && !heads.some(h => h.startsWith('refs/heads/merged '))
      && row?.kept?.some(k => k.reason === 'kept-unpushed' && k.branch === 'loose-only' && k.tip === tip);
    const U1 = packed.includes(base + ' refs/heads/OP/native\n') && loose === tip
      && git('rev-parse', '--verify', 'refs/heads/OP/native') === tip
      && row?.kept?.some(k => k.reason === 'kept-unpushed' && k.branch === 'OP/native' && k.tip === tip);
    const evidence = { C1, E1, U1, heads, row };
    ctx.recorder.event('host-ref-cleanup', evidence);
    return row?.status === 'ok' && C1 && E1 && U1 ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
  },
}];
