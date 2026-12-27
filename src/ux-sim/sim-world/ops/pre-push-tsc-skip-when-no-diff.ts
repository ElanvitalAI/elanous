import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installCapsulePush } from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRE-PUSH-TSC-SKIP-WHEN-NO-DIFF',
  title: 'Capsule pushes skip type checking for HEAD already on origin/main',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'capsule-'));
    const cwd = join(root, 'tree');
    const remote = join(root, 'origin.git');
    const calls = join(root, 'calls');
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    mkdirSync(join(cwd, 'scripts'), { recursive: true });
    git('init', '-qb', 'main');
    git('init', '-q', '--bare', remote);
    git('remote', 'add', 'origin', remote);
    git('config', 'user.name', 'SimKit');
    git('config', 'user.email', 'simkit@example.invalid');
    // A refusing checker makes even one unwanted invocation observable.
    writeFileSync(calls, '');
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), `
      import { appendFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(calls)}, 'called');
      console.error('change.ts(1,1): error TS2322: incompatible assignment');
      process.exit(1);
    `);
    const commit = (source: string) => {
      writeFileSync(join(cwd, 'change.ts'), source);
      git('add', '-A');
      git('commit', '-qm', 'change');
    };
    commit('const x: number = 1;');
    const slice = git('rev-parse', 'HEAD');
    commit('const x: number = 2;');
    git('push', '-q', 'origin', 'main');
    installCapsulePush(cwd);

    const push = (branch: string) => {
      const result = spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/' + branch], { cwd, encoding: 'utf8' });
      const observed = {
        status: result.status,
        calls: readFileSync(calls, 'utf8'),
        diagnostic: result.stderr.includes('TS2322'),
        refs: git('--git-dir', remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'),
      };
      ctx.recorder.event('capsule.push', { branch, ...observed });
      return observed;
    };
    const equal = push('equal');
    git('checkout', '-q', '--detach', 'HEAD~1');
    const behind = push('behind');
    writeFileSync(join(git('config', 'core.hooksPath'), 'code-deliverable'), slice);
    const sliceBehind = push('slice-behind');
    git('checkout', '-q', 'main');
    const sliceEqual = push('slice-equal');
    commit('const x: number = "broken";');
    const changed = push('changed');
    const actual = JSON.stringify([equal, behind, sliceBehind, sliceEqual, changed]);
    const expected = JSON.stringify([
      { status: 0, calls: '', diagnostic: false, refs: 'equal\nmain' },
      { status: 0, calls: '', diagnostic: false, refs: 'behind\nequal\nmain' },
      { status: 0, calls: '', diagnostic: false, refs: 'behind\nequal\nmain\nslice-behind' },
      { status: 0, calls: '', diagnostic: false, refs: 'behind\nequal\nmain\nslice-behind\nslice-equal' },
      { status: 1, calls: 'called', diagnostic: true, refs: 'behind\nequal\nmain\nslice-behind\nslice-equal' },
    ]);
    if (actual !== expected) return { ok: false, reason: 'Unexpected capsule push results', diff: actual };
    return { ok: true };
  },
}];
