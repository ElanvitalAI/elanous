import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchBash } from '../../../skills/tools/index.js';
import { _resetBwrapPathCacheForTesting, resolveBwrapPath } from '../../../shell-primitive/sandbox.js';
import { capsuleGitMetadataDirs, capsuleHookDirs } from '../../../worker/capsule-pre-push.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-ISOLATION-NO-RUN',
  title: 'Isolation failure refuses the command, and worktree Git stays usable',
  async run(ctx) {
    const root = mkdtempSync('/tmp/no-isolation-sim-');
    const repo = join(root, 'repo');
    const work = join(root, 'work');
    mkdirSync(repo, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { stdio: 'pipe' });
    git(repo, 'init', '-q');
    writeFileSync(join(repo, 'base'), 'base');
    git(repo, 'add', 'base');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'worktree', 'add', '-qb', 'sim', work);
    const meta = capsuleGitMetadataDirs(work);
    const deny = capsuleHookDirs(work);
    const config = join(git(work, 'rev-parse', '--absolute-git-dir').toString().trim(), 'config.worktree');
    rmSync(config, { force: true });
    const marker = join(work, 'marker');
    const opts = { cwd: work, sandbox: 'strict' as const, extraWriteDirs: meta, denyWriteDirs: deny };
    const fs = require('node:fs') as typeof import('node:fs');
    const originalExists = fs.existsSync;
    const realBwrap = resolveBwrapPath();
    const rows: Record<string, { expected: string; observed: string }> = {};
    try {
      if (!realBwrap || process.platform !== 'linux') throw new Error('scene needs Linux bubblewrap');
      _resetBwrapPathCacheForTesting(realBwrap);
      fs.existsSync = ((path: Parameters<typeof fs.existsSync>[0]) => {
        if (path === config) throw new Error('synthetic isolation setup failure');
        return originalExists(path);
      }) as typeof fs.existsSync;
      const plain = await dispatchBash({ command: 'touch marker' }, opts);
      fs.existsSync = originalExists;
      rows.plainError = { expected: '127, cause, nothing ran', observed: plain.exitCode === 127 && plain.output.includes('synthetic isolation setup failure') && !existsSync(marker) ? '127, cause, nothing ran' : JSON.stringify(plain) };
      rmSync(marker, { force: true });
      _resetBwrapPathCacheForTesting(null);
      const unavailable = await dispatchBash({ command: 'touch marker' }, opts);
      rows.unavailable = { expected: '127, nothing ran', observed: unavailable.exitCode === 127 && !existsSync(marker) ? '127, nothing ran' : JSON.stringify(unavailable) };
      const auto = await dispatchBash({ command: 'touch marker' }, { ...opts, sandbox: 'auto' });
      rows.auto = { expected: 'runs', observed: auto.exitCode === 0 && existsSync(marker) ? 'runs' : JSON.stringify(auto) };
      _resetBwrapPathCacheForTesting(realBwrap);
      const commit = await dispatchBash({ command: 'git add marker && git -c user.name=sim -c user.email=sim@example.invalid commit -qm capsule' }, opts);
      rows.git = { expected: 'works', observed: commit.exitCode === 0 ? 'works' : JSON.stringify(commit) };
      const blocked = await dispatchBash({ command: `printf evil > '${config}'` }, opts);
      rows.config = { expected: 'refused by isolation', observed: blocked.exitCode !== 0 && !fs.readFileSync(config, 'utf8').includes('evil') ? 'refused by isolation' : JSON.stringify(blocked) };
      ctx.recorder.event('no-isolation-no-run', { rows });
      const failed = Object.entries(rows).filter(([, row]) => row.expected !== row.observed);
      return failed.length ? simWorldFailure('failed isolation rows', JSON.stringify(rows)) : { ok: true as const };
    } finally {
      fs.existsSync = originalExists;
      _resetBwrapPathCacheForTesting();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
