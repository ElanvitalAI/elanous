// The dispatch pin can be newer than the repair target. Exercise the actual capsule push hook.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-9BC6D63A0EE817C95CBD-19710-PROOF',
  title: 'Repair push accepts a moved dispatch base without accepting unrelated history',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'repair-push-'));
    try {
      const repo = join(root, 'repo'), hook = join(root, 'hook');
      mkdirSync(repo); mkdirSync(hook);
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'base.txt'), 'base\n');
      git('add', '.'); git('commit', '-qm', 'base');
      git('switch', '-qc', 'repair');
      writeFileSync(join(repo, 'target.txt'), 'target\n');
      git('add', '.'); git('commit', '-qm', 'target');
      const target = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'target.txt'), 'fixed\n');
      git('add', '.'); git('commit', '-qm', 'fix');
      const head = git('rev-parse', 'HEAD');
      git('switch', '-q', 'main');
      writeFileSync(join(repo, 'new-main.txt'), 'new main\n');
      git('add', '.'); git('commit', '-qm', 'main moved');
      const moved = git('rev-parse', 'HEAD');
      git('switch', '-q', 'repair');
      assert.equal(spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', moved, head]).status, 1, 'fixture must reproduce moved pin');
      writeFileSync(join(hook, 'settings.json'), JSON.stringify({ fileCap: 60, extraFiles: 3, errors: 5, repairs: 2, ratchetGuides: {}, repairRemote: 'origin', repoUrl: repo, fetchTimeoutS: 10, installTimeoutS: 10 }));
      writeFileSync(join(hook, 'repair-head'), target);
      writeFileSync(join(hook, 'repair-base'), moved);
      const script = join(hook, 'pre-push-hook.ts');
      copyFileSync(join(import.meta.dir, '../../../worker/pre-push-hook.ts'), script);
      const run = () => spawnSync(process.execPath, [script], { cwd: repo, input: `${'0'.repeat(40)} ${head} refs/heads/repair\n`, encoding: 'utf8' });
      const result = run();
      const refusal = existsSync(join(hook, 'diff-refused')) ? readFileSync(join(hook, 'diff-refused'), 'utf8') : '';
      assert.equal(result.status, 0, `moved pin must not refuse repair: ${refusal || result.stderr}`);
      assert.equal(refusal, '', 'successful repair must not leave a refusal');
      const retry = run();
      assert.equal(retry.status, 0, `retry must also pass: ${retry.stderr}`);
      // A missing pin is not a license to accept unknown history.
      writeFileSync(join(hook, 'repair-base'), 'f'.repeat(40));
      const unknown = run();
      assert.notEqual(unknown.status, 0, 'unknown pin must be refused');
      assert.match(readFileSync(join(hook, 'diff-refused'), 'utf8'), /Repair diff refused/);
      ctx.recorder.event('repair-push', { movedPinExit: result.status, retryExit: retry.status, missingPinExit: unknown.status });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'repair base regression', diff: String(error) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
