import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installCapsulePush, pushFeedback } from '../../../worker/capsule-pre-push.js';
import { loadRepairTargetPolicy } from '../../../worker/capsule-repair-target.js';
import { workerFleetPolicyPath } from '../../../worker/fleet-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PRE-PUSH-CLEAN-HEAD-PROOF',
  title: 'Only clean heads at or behind main bypass changed-file typechecking',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'checkout');
    const target = join(ctx.universeRoot, 'target.git');
    const calls = join(ctx.universeRoot, 'checker-calls');
    const env = { ...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: '/dev/null', CHECKER_CALLS: calls };
    const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    mkdirSync(join(cwd, 'scripts'), { recursive: true });
    git('init', '-q', '-b', 'main');
    git('init', '-q', '--bare', target);
    git('config', 'user.name', 'Push fixture');
    git('config', 'user.email', 'push@example.invalid');
    // Only the compiler boundary is synthetic. Even a silent invocation leaves evidence outside the tree.
    writeFileSync(join(cwd, 'scripts', 'ci-typecheck-changed.ts'), `
      import { appendFileSync } from 'node:fs';
      appendFileSync(process.env.CHECKER_CALLS, process.env.TSC_BASE_REF + '\\n');
      console.error('change.ts: error TS2322: incompatible type');
      process.exit(1);
    `);
    const source = join(cwd, 'change.ts');
    const commit = (value: string) => {
      writeFileSync(source, 'const value: boolean = ' + value + ';');
      git('add', '.');
      git('commit', '-qm', value);
      return git('rev-parse', 'HEAD');
    };
    const behind = commit('false');
    const main = commit('true');
    const { remote } = loadRepairTargetPolicy(workerFleetPolicyPath());
    git('update-ref', 'refs/remotes/' + remote + '/main', main);
    const hooks = installCapsulePush(cwd);
    if (!hooks) throw new Error('Missing capsule hooks');
    const push = (name: string) => {
      const result = spawnSync('git', ['push', '-q', target, 'HEAD:refs/heads/' + name], { cwd, env, encoding: 'utf8' });
      const ref = git('--git-dir', target, 'for-each-ref', '--format=%(objectname)', 'refs/heads/' + name);
      const message = pushFeedback(hooks)?.message ?? '';
      ctx.recorder.event('pre-push', { name, status: result.status, ref, message, stderr: result.stderr });
      return { status: result.status, ref, message };
    };
    writeFileSync(source, 'dirty');
    const dirty = push('dirty');
    git('restore', 'change.ts');
    const equal = push('equal');
    git('switch', '-q', '--detach', behind);
    const older = push('behind');
    if (dirty.status === 0 || dirty.ref || !dirty.message.includes('clean the working tree')
      || equal.status !== 0 || equal.ref !== main || older.status !== 0 || older.ref !== behind
      || equal.message || older.message || existsSync(calls)) {
      return { ok: false, reason: 'Expected only clean equal and behind pushes to land without invoking tsc', diff: JSON.stringify({ dirty, equal, older }) };
    }
    git('switch', '-q', 'main');
    commit('"broken"');
    const changed = push('changed');
    if (changed.status === 0 || changed.ref || !changed.message.includes('TS2322')
      || !existsSync(calls) || readFileSync(calls, 'utf8') !== main + '\n') {
      return { ok: false, reason: 'Changed head must run tsc once against main and refuse the push', diff: JSON.stringify(changed) };
    }
    return { ok: true };
  },
}];
