import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { recoveryProof } from './GOAL-FU-RECOVERY-67CD20316B0A2508C7EA-12-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-B24E49D9C85E338560A7-2219-PROOF',
  title: 'Repair ancestry refusal distinguishes a negative answer from a Git failure',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot!, 'ancestry-'));
    try {
      const repo = join(root, 'repo'), hook = join(root, 'hook');
      mkdirSync(repo); mkdirSync(hook);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
      git('init', '-q'); git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
      git('commit', '-qm', 'base', '--allow-empty');
      const base = git('rev-parse', 'HEAD');
      git('commit', '-qm', 'main', '--allow-empty');
      const main = git('rev-parse', 'HEAD');
      git('checkout', '-q', '--detach', base);
      git('commit', '-qm', 'target', '--allow-empty');
      const target = git('rev-parse', 'HEAD');
      git('commit', '-qm', 'repair', '--allow-empty');
      const head = git('rev-parse', 'HEAD');
      copyFileSync(resolve('src/worker/pre-push-hook.ts'), join(hook, 'pre-push-hook.ts'));
      writeFileSync(join(hook, 'settings.json'), JSON.stringify({fileCap: 60, extraFiles: 3, errors: 10, repairs: 2, ratchetGuides: {}, repairRemote: 'origin', repoUrl: '', fetchTimeoutS: 1, installTimeoutS: 1, pushTypecheckTimeoutS: 1}));
      writeFileSync(join(hook, 'repair-head'), target);
      const run = (pin: string, pr: string = target) => {
        writeFileSync(join(hook, 'repair-head'), pr);
        writeFileSync(join(hook, 'repair-base'), pin);
        const p = spawnSync('bun', [join(hook, 'pre-push-hook.ts')], {cwd: repo, input: `refs/heads/repair ${head} refs/heads/repair ${'0'.repeat(40)}\n`, encoding: 'utf8'});
        assert.equal(p.status, 1);
        return readFileSync(join(hook, 'diff-refused'), 'utf8');
      };
      const negative = run(base, main);
      assert(negative.includes('repair target is not an ancestor of the proposed head'));
      const unreadable = run('f'.repeat(40));
      assert(unreadable.includes('git merge-base'));
      ctx.recorder.event('repair.ancestry', { negative, unreadable });
      const cell = 'FU-RECOVERY-B24E49D9C85E338560A7-2219';
      const opened = await recoveryProof(root, 'OPEN', cell);
      assert.equal(opened.first, 1, `First placement expected 1, observed ${opened.first}.`);
      assert.equal(opened.second, 2, `Second placement expected 2, observed ${opened.second}.`);
      assert.notEqual(opened.batches[0], opened.batches[1], `Retry batch expected a different batch from ${opened.batches[0]}, observed ${opened.batches[1]}.`);
      assert.deepEqual([opened.views.includes(50101), opened.status, opened.pr], [true, 'done', 50101], `Open PR expected viewed=true, status=done, pr=50101; observed viewed=${opened.views.includes(50101)}, status=${opened.status}, pr=${opened.pr}.`);
      // Synthetic PR, doctor and server answers enter the shipped graph through its ports.
      // C1 + U1: recoveryProof asserts the wait, alternate host, final cause, card and another shipped round.
      const closed = await recoveryProof(root, 'CLOSED', cell);
      assert.deepEqual([closed.views.includes(50101), closed.status, closed.pr], [true, 'carded', undefined], `Closed PR expected viewed=true, status=carded, pr=undefined; observed viewed=${closed.views.includes(50101)}, status=${closed.status}, pr=${closed.pr}.`);
      const one = await recoveryProof(root, 'CLOSED', cell, 'one');
      assert.deepEqual([one.views.includes(50101), one.status, one.pr], [true, 'carded', undefined], `One-server closed PR expected viewed=true, status=carded, pr=undefined; observed viewed=${one.views.includes(50101)}, status=${one.status}, pr=${one.pr}.`);
      ctx.recorder.event('repair.placement-harvest.synthetic', { opened, closed, one });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally { rmSync(root, {recursive: true, force: true}); }
  },
}];