import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installCapsulePush } from '../../../worker/capsule-pre-push.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import { loadRepairTargetPolicy } from '../../../worker/capsule-repair-target.js';
import { workerFleetPolicyPath } from '../../../worker/fleet-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRE-PUSH-HOOK-MAIN-REF',
  title: 'Capsule pre-push resolves main across checkout layouts',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'main-ref-'));
    const cwd = join(root, 'repair');
    const upstream = join(root, 'upstream.git');
    const destination = join(root, 'destination.git');
    const trace = join(root, 'trace');
    const env = { ...process.env, GIT_ALLOW_PROTOCOL: 'file', TRACE: trace };
    const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const cache = join(root, 'cache');
    execFileSync('git', ['init', '-q', '-b', 'main', cache], { env });
    execFileSync('git', ['-C', cache, 'worktree', 'add', '-q', '--orphan', '-b', 'repair', cwd], { env });
    git('init', '-q', '--bare', upstream);
    git('init', '-q', '--bare', destination);
    git('config', 'user.name', 'SimKit');
    git('config', 'user.email', 'simkit@example.invalid');
    mkdirSync(join(cwd, 'scripts'));
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), `
      import { readFileSync, appendFileSync } from 'node:fs';
      import { execFileSync } from 'node:child_process';
      const expected = execFileSync('git', ['rev-parse', 'HEAD~1'], { encoding: 'utf8' }).trim();
      appendFileSync(process.env.TRACE!, process.env.TSC_BASE_REF === expected ? 'base-ok\\n' : 'base-wrong\\n');
      if (readFileSync('change.ts', 'utf8').includes('broken')) { console.error('error TS2322: broken'); process.exit(1); }
    `);
    const commit = (text: string) => {
      writeFileSync(join(cwd, 'change.ts'), text);
      git('add', '-A');
      git('commit', '-qm', 'change');
    };
    commit('const x: number = 1;');
    const url = loadRemoteUniversePolicy().repoUrl;
    const remote = loadRepairTargetPolicy(workerFleetPolicyPath()).remote;
    git('config', 'url.' + upstream + '.insteadOf', url);
    git('remote', 'add', remote, url);
    git('push', '-q', remote, 'HEAD:refs/heads/main');
    installCapsulePush(cwd);
    commit('const x: number = 2;');
    const push = (branch: string) => {
      const result = spawnSync('git', ['push', '-q', destination, 'HEAD:refs/heads/' + branch], { cwd, env, encoding: 'utf8' });
      return { status: result.status, typeError: result.stderr.includes('TS2322'), baseError: result.stderr.includes('main-base-unresolved') };
    };
    const preferred = push('preferred');
    // A commit that passed is not checked again. Each layout needs a commit of its own on the same base.
    git('commit', '-q', '--amend', '-m', 'mirror');
    git('remote', 'rename', remote, 'mirror');
    const mirror = push('mirror');
    git('commit', '-q', '--amend', '-m', 'fetched');
    git('remote', 'remove', 'mirror');
    const fetched = push('fetched');
    // The same base is still HEAD~1; modify without creating another ancestor.
    writeFileSync(join(cwd, 'change.ts'), 'const x: number = "broken";');
    git('add', '-A');
    git('commit', '-q', '--amend', '--no-edit');
    const broken = push('broken');
    // The host last fetched main before the commit this slice starts from.
    commit('const x: number = 3;');
    const start = git('rev-parse', 'HEAD');
    commit('const x: number = 4;');
    git('fetch', '-q', url, '+refs/heads/main:refs/remotes/' + remote + '/main');
    writeFileSync(join(git('config', 'core.hooksPath'), 'code-deliverable'), start);
    const slice = push('slice');
    const actual = { preferred, mirror, fetched, broken, slice, trace: readFileSync(trace, 'utf8'), refs: git('--git-dir', destination, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'), privateRefs: git('for-each-ref', '--format=%(refname)', 'refs/capsule-hook') };
    ctx.recorder.event('capsule.main-ref', actual);
    const expected = { preferred: { status: 0, typeError: false, baseError: false }, mirror: { status: 0, typeError: false, baseError: false }, fetched: { status: 0, typeError: false, baseError: false }, broken: { status: 1, typeError: true, baseError: false }, slice: { status: 0, typeError: false, baseError: false }, trace: 'base-ok\nbase-ok\nbase-ok\nbase-ok\nbase-ok\n', refs: 'fetched\nmirror\npreferred\nslice', privateRefs: '' };
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: 'Unexpected capsule pushes', diff: JSON.stringify(actual) };
    return { ok: true };
  },
}];
