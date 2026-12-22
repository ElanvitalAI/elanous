import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installCapsulePush } from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRE-PUSH-REUSE-TYPE-CHECK',
  title: 'A commit that passed the capsule push check is not type-checked again for a second branch',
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
    // The checker records every call and refuses sources that say broken.
    writeFileSync(calls, '');
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), `
      import { appendFileSync, readFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(calls)}, 'x');
      if (!readFileSync('change.ts', 'utf8').includes('broken')) process.exit(0);
      console.error('change.ts(1,1): error TS2322: incompatible assignment');
      process.exit(1);
    `);
    const commit = (source: string) => {
      writeFileSync(join(cwd, 'change.ts'), source);
      git('add', '-A');
      git('commit', '-qm', 'change');
    };
    commit('const x: number = 1;');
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
    git('checkout', '-q', '--detach');
    commit('const x: number = 3;');
    const first = push('work');
    const again = push('salvage');
    commit('const x: number = 4;');
    const next = push('work');
    // Main moves up to this commit's parent: the same commit now has another base, so the old pass does not count.
    git('update-ref', 'refs/remotes/origin/main', 'HEAD~1');
    const movedBase = push('moved-base');
    const movedAgain = push('moved-again');
    commit('const x: number = "broken";');
    const refused = push('work');
    const refusedAgain = push('salvage-broken');
    const actual = JSON.stringify([first, again, next, movedBase, movedAgain, refused, refusedAgain]);
    const expected = JSON.stringify([
      { status: 0, calls: 'x', diagnostic: false, refs: 'main\nwork' },
      { status: 0, calls: 'x', diagnostic: false, refs: 'main\nsalvage\nwork' },
      { status: 0, calls: 'xx', diagnostic: false, refs: 'main\nsalvage\nwork' },
      { status: 0, calls: 'xxx', diagnostic: false, refs: 'main\nmoved-base\nsalvage\nwork' },
      { status: 0, calls: 'xxx', diagnostic: false, refs: 'main\nmoved-again\nmoved-base\nsalvage\nwork' },
      { status: 1, calls: 'xxxx', diagnostic: true, refs: 'main\nmoved-again\nmoved-base\nsalvage\nwork' },
      { status: 1, calls: 'xxxxx', diagnostic: true, refs: 'main\nmoved-again\nmoved-base\nsalvage\nwork' },
    ]);
    if (actual !== expected) return { ok: false, reason: 'Unexpected capsule push results', diff: actual };
    return { ok: true };
  },
}];
