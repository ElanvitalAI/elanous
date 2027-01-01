// A large main merge must not overflow an unused repair diff before scope checks.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-C1B98E826BBBEFEAD8C1-21620-PROOF',
  title: 'A repair survives a large merged main diff',
  async run(ctx: SimWorldScenarioContext) {
    const root = mkdtempSync(join(ctx.universeRoot, 'repair-diff-'));
    const repo = join(root, 'repo'); const hook = join(root, 'hook');
    mkdirSync(repo); mkdirSync(hook);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    try {
      git('init', '-q', '-b', 'main');
      git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base');
      const base = git('rev-parse', 'HEAD');
      // source: 내부 문서 `SIMKIT` — exceed the default child-process output buffer with a large merged main.
      const files = Array.from({ length: 18000 }, (_, i) => `M 100644 inline files/${String(i).padStart(6, '0')}-${'x'.repeat(110)}.txt\ndata 2\nx\n\n`).join('');
      execFileSync('git', ['-C', repo, 'fast-import', '--quiet'], { input: `commit refs/heads/main\ncommitter Sim <sim@example.invalid> 1700000000 +0000\ndata 4\nhuge\nfrom ${base}\n${files}\n` });
      const main = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', main);
      const tree = git('rev-parse', `${main}^{tree}`);
      const head = git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit-tree', tree, '-p', base, '-p', main, '-m', 'merge main');
      copyFileSync(resolve(import.meta.dir, '../../../worker/pre-push-hook.ts'), join(hook, 'pre-push-hook.ts'));
      writeFileSync(join(hook, 'repair-head'), base);
      writeFileSync(join(hook, 'repair-base'), base);
      writeFileSync(join(hook, 'settings.json'), JSON.stringify({ fileCap: 60, extraFiles: 3, errors: 5, repairs: 2, ratchetGuides: {}, repairRemote: 'origin', repoUrl: repo, fetchTimeoutS: 10, installTimeoutS: 10 }));
      const run = spawnSync(process.execPath, [join(hook, 'pre-push-hook.ts')], { cwd: repo, input: `${'0'.repeat(40)} ${head} refs/heads/repair\n`, encoding: 'utf8' });
      const refusal = existsSync(join(hook, 'diff-refused')) ? readFileSync(join(hook, 'diff-refused'), 'utf8') : '';
      if (run.status !== 0 || refusal) return { ok: false, diff: `expected hook exit 0 and no refusal; exit ${run.status}: ${refusal || run.stderr}` };
      // The same large history is now the permitted target, so its path list must be read in full.
      writeFileSync(join(hook, 'repair-head'), main);
      const allowed = spawnSync(process.execPath, [join(hook, 'pre-push-hook.ts')], { cwd: repo, input: `${'0'.repeat(40)} ${head} refs/heads/repair\n`, encoding: 'utf8' });
      const allowedRefusal = existsSync(join(hook, 'diff-refused')) ? readFileSync(join(hook, 'diff-refused'), 'utf8') : '';
      if (allowed.status !== 0 || allowedRefusal) return { ok: false, diff: `expected large allowed target to pass; exit ${allowed.status}: ${allowedRefusal || allowed.stderr}` };
      // Remove the capture repair only from the disposable hook, and check the recorded diagnostic literally.
      const hookFile = join(hook, 'pre-push-hook.ts');
      const fixedHook = readFileSync(hookFile, 'utf8');
      const fixedCapture = "const result = spawnSync('git', args, { stdio: ['ignore', out, err] });";
      if (fixedHook.split(fixedCapture).length !== 2) return { ok: false, diff: 'expected exactly one repair capture to cut' };
      writeFileSync(hookFile, fixedHook.replace(fixedCapture, "const result = spawnSync('git', args, { encoding: 'utf8' });"));
      const cut = spawnSync(process.execPath, [hookFile], { cwd: repo, input: `${'0'.repeat(40)} ${head} refs/heads/repair\n`, encoding: 'utf8' });
      const cutRefusal = existsSync(join(hook, 'diff-refused')) ? readFileSync(join(hook, 'diff-refused'), 'utf8') : '';
      if (cut.status === 0 || !cutRefusal.includes('SystemError: spawnSync git ENOBUFS (stdout or stderr buffer reached maxBuffer size limit)')) return { ok: false, diff: `expected exact ENOBUFS refusal after cutting capture; exit ${cut.status}: ${cutRefusal || cut.stderr}` };
      writeFileSync(hookFile, fixedHook);
      rmSync(join(hook, 'diff-refused'), { force: true });
      // A large unpermitted change must still be refused, not truncated to a passing scope.
      git('update-ref', 'refs/remotes/origin/main', base);
      writeFileSync(join(hook, 'repair-head'), base);
      const outside = spawnSync(process.execPath, [join(hook, 'pre-push-hook.ts')], { cwd: repo, input: `${'0'.repeat(40)} ${main} refs/heads/repair\n`, encoding: 'utf8' });
      const outsideRefusal = existsSync(join(hook, 'diff-refused')) ? readFileSync(join(hook, 'diff-refused'), 'utf8') : '';
      if (outside.status === 0 || !outsideRefusal.includes('files 18000/60')) return { ok: false, diff: `expected complete out-of-scope refusal; exit ${outside.status}: ${outsideRefusal || outside.stderr}` };
      // Fake only a failing external Git diff; a failed read must not become an empty passing list.
      rmSync(join(hook, 'diff-refused'), { force: true });
      const shim = join(root, 'bin'); mkdirSync(shim);
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      writeFileSync(join(shim, 'git'), `#!/bin/sh\nif [ "$1" = diff ]; then echo 'fixture diff read failed' >&2; exit 7; fi\nexec '${realGit.replaceAll("'", "'\\''")}' "$@"\n`);
      chmodSync(join(shim, 'git'), 0o755);
      const unread = spawnSync(process.execPath, [join(hook, 'pre-push-hook.ts')], { cwd: repo, input: `${'0'.repeat(40)} ${main} refs/heads/repair\n`, encoding: 'utf8', env: { ...process.env, PATH: `${shim}:${process.env.PATH ?? ''}` } });
      const unreadRefusal = existsSync(join(hook, 'diff-refused')) ? readFileSync(join(hook, 'diff-refused'), 'utf8') : '';
      if (unread.status === 0 || !unreadRefusal.includes('fixture diff read failed')) return { ok: false, diff: `expected unread diff refusal; exit ${unread.status}: ${unreadRefusal || unread.stderr}` };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
