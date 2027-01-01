import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-F323D79C9392542A39ED-18920-PROOF',
  title: 'Repair ancestry refusal identifies the pinned base and safe retry',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot!, 'ancestry-repair-'));
    try {
      const repo = join(root, 'repo'), hook = join(root, 'hook');
      mkdirSync(repo); mkdirSync(hook);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main'); git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
      git('commit', '-qm', 'base', '--allow-empty'); const common = git('rev-parse', 'HEAD');
      git('commit', '-qm', 'main', '--allow-empty'); const pin = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', pin);
      git('checkout', '-q', '--detach', common); git('commit', '-qm', 'target', '--allow-empty'); const target = git('rev-parse', 'HEAD');
      git('commit', '-qm', 'repair', '--allow-empty'); const behind = git('rev-parse', 'HEAD');
      // The same repair on main, without the history of the pull request.
      git('checkout', '-q', '--detach', pin); git('commit', '-qm', 'repair without its target', '--allow-empty'); const stale = git('rev-parse', 'HEAD');
      git('checkout', '-q', '--detach', behind);
      copyFileSync(resolve('src/worker/pre-push-hook.ts'), join(hook, 'check.ts'));
      writeFileSync(join(hook, 'settings.json'), JSON.stringify({ fileCap: 60, extraFiles: 3, errors: 10, repairs: 2, ratchetGuides: {}, repairRemote: 'origin', repoUrl: '', fetchTimeoutS: 1, installTimeoutS: 1, pushTypecheckTimeoutS: 1 }));
      writeFileSync(join(hook, 'repair-head'), target); writeFileSync(join(hook, 'repair-base'), pin);
      const run = (head: string) => spawnSync('bun', [join(hook, 'check.ts')], { cwd: repo, input: `refs/heads/repair ${head} refs/heads/repair ${'0'.repeat(40)}\n`, encoding: 'utf8' });
      const red = run(stale);
      assert.equal(red.status, 1, 'a head without its target must be refused');
      const feedback = JSON.parse(readFileSync(join(hook, 'feedback'), 'utf8')) as { message: string; retry: boolean };
      assert.equal(feedback.retry, true);
      assert.ok(feedback.message.includes('repair target is not an ancestor of the proposed head'));
      assert.ok(feedback.message.includes(`pinned base ${pin}, or merge that base into the repair before retrying; resolve conflicts without rewriting the repair target`), 'refusal must identify the pin and how to preserve both histories');
      // Behind main is no fault (#63837): the comparison is the main the pull request comes from.
      const late = run(behind);
      assert.equal(late.status, 0, `a repair that is only behind main must pass: ${late.stderr}`);
      git('merge', '-q', '--no-edit', pin);
      const repaired = git('rev-parse', 'HEAD');
      const green = run(repaired);
      assert.equal(green.status, 0, `merging the pin must allow the real hook to accept the repaired head: ${green.stderr}`);
      git('merge-base', '--is-ancestor', target, repaired); git('merge-base', '--is-ancestor', pin, repaired);
      writeFileSync(join(hook, 'repair-base'), 'f'.repeat(40));
      assert.equal(run(repaired).status, 1, 'unknown pin must not pass');
      assert.ok(readFileSync(join(hook, 'diff-refused'), 'utf8').includes(`Repair diff refused for ${target} at ${repaired}`));
      ctx.recorder.event('repair.ancestry', { stale: red.status, retry: feedback.retry, repaired: 0, unknown: 1 });
      return { ok: true };
    } catch (error) { return simWorldFailure('repair ancestry recovery proof failed', String(error)); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
