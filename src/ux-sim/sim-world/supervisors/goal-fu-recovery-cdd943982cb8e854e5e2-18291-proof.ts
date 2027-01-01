import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-CDD943982CB8E854E5E2-18291-PROOF',
  title: 'A repair with a stale base gets actionable ancestry feedback',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'repair-base-'));
    try {
      const repo = join(root, 'repo'), hook = join(root, 'hook');
      mkdirSync(repo); mkdirSync(hook);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
      git('commit', '-qm', 'common', '--allow-empty');
      git('branch', 'target');
      writeFileSync(join(repo, 'main.txt'), 'main'); git('add', '.'); git('commit', '-qm', 'main');
      const base = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', base);
      git('checkout', '-q', 'target');
      writeFileSync(join(repo, 'target.txt'), 'target'); git('add', '.'); git('commit', '-qm', 'target');
      const target = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'target.txt'), 'repair'); git('add', '.'); git('commit', '-qm', 'repair');
      const head = git('rev-parse', 'HEAD');
      // The same work without the history of the pull request: this one has lost its target.
      git('checkout', '-q', '--detach', base);
      writeFileSync(join(repo, 'target.txt'), 'repair'); git('add', '.'); git('commit', '-qm', 'repair without its target');
      const lost = git('rev-parse', 'HEAD');
      git('checkout', '-q', 'target');
      copyFileSync(join(import.meta.dir, '../../../worker/pre-push-hook.ts'), join(hook, 'pre-push-hook.ts'));
      writeFileSync(join(hook, 'settings.json'), JSON.stringify({ fileCap: 60, extraFiles: 3, errors: 5, repairs: 5, ratchetGuides: {}, repairRemote: 'origin', repoUrl: '', fetchTimeoutS: 10, installTimeoutS: 10 }));
      writeFileSync(join(hook, 'repair-head'), target); writeFileSync(join(hook, 'repair-base'), base);
      writeFileSync(join(hook, 'types-elsewhere'), '');
      const push = (tip: string) => spawnSync(process.execPath, [join(hook, 'pre-push-hook.ts')], { cwd: repo, encoding: 'utf8', input: `${'0'.repeat(40)} ${tip} refs/heads/proposal\n` });
      const refused = push(lost);
      const feedback = JSON.parse(readFileSync(join(hook, 'feedback'), 'utf8')) as { message: string; retry: boolean };
      if (refused.status !== 1 || !refused.stderr.includes('repair target is not an ancestor of the proposed head') || !feedback.retry || !feedback.message.includes(`(${base}). Restore this base to the proposed head's history`) || !feedback.message.includes('keep the repair target in the history too.')) return simWorldFailure('stale repair must name the pinned base and give actionable recovery');
      // Behind main is no fault (#63837): the comparison is the main the pull request comes from.
      const behind = push(head);
      if (behind.status !== 0) return simWorldFailure(`a repair that is only behind main must pass: ${behind.stderr}`);
      git('merge', '-q', '--no-edit', base);
      const merged = git('rev-parse', 'HEAD');
      const accepted = push(merged);
      if (accepted.status !== 0) return simWorldFailure(`repair preserving both histories must pass: ${accepted.stderr}`);
      ctx.recorder.event('repair-ancestry', { refused: refused.status, repaired: accepted.status });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
