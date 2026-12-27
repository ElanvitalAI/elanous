import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GIT-ANSWERS-KEPT-PRUNED',
    title: 'A commit was seen, then its pack is removed: the next question fails like plain git',
    async run(ctx) {
      const root = ctx.universeRoot;
      const repo = join(root, 'repo');
      const cacheDir = join(root, 'cache');
      mkdirSync(repo, { recursive: true });
      mkdirSync(cacheDir, { recursive: true });

      const g = (args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
      g(['init', '-q', '-b', 'main']);
      g(['config', 'user.email', 'sim@elanous.local']);
      g(['config', 'user.name', 'sim']);
      writeFileSync(join(repo, 'base.txt'), 'base\n');
      g(['add', '.']);
      g(['commit', '-qm', 'base']);
      const baseSha = g(['rev-parse', 'HEAD']).stdout.trim();

      g(['checkout', '-qb', 'prune-branch']);
      writeFileSync(join(repo, 'pruned.txt'), 'pruned\n');
      g(['add', '.']);
      g(['commit', '-qm', 'pruned commit']);
      const pruneSha = g(['rev-parse', 'HEAD']).stdout.trim();
      g(['checkout', '-q', 'main']);
      g(['repack', '-adq']);

      const offloadMod = resolve(import.meta.dir, '../../../kit/hq-git-offload/index.js');
      const askScript = `
        import { spawnSync } from 'node:child_process';
        import { loadHqGitOffloadPolicy, memoizeGit } from ${JSON.stringify(offloadMod)};
        const memo = memoizeGit((cwd, args) => {
          const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        }, { policy: loadHqGitOffloadPolicy(), dir: ${JSON.stringify(cacheDir)} });
        const r = memo(${JSON.stringify(repo)}, ['diff-tree', '-r', '--no-commit-id', '--name-only', ${JSON.stringify(baseSha)}, ${JSON.stringify(pruneSha)}]);
        console.log(JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr }));
      `;

      const errors: string[] = [];
      const check = (label: string, expected: unknown, observed: unknown) => {
        if (expected !== observed) errors.push(`${label}: expected ${String(expected)}, observed ${String(observed)}`);
      };

      const p1 = spawnSync(process.execPath, ['-e', askScript], { encoding: 'utf8' });
      check('p1 exit', 0, p1.status);
      const r1 = p1.status === 0 ? JSON.parse(p1.stdout.trim()) as { status: number | null; stdout: string; stderr: string } : { status: -1, stdout: '', stderr: '' };
      check('p1 status', 0, r1.status);
      check('p1 stdout', 'pruned.txt\n', r1.stdout);

      g(['branch', '-D', 'prune-branch']);
      g(['reflog', 'expire', '--expire=now', '--all']);
      g(['repack', '-adq']);

      const plain = g(['diff-tree', '-r', '--no-commit-id', '--name-only', baseSha, pruneSha]);
      const p2 = spawnSync(process.execPath, ['-e', askScript], { encoding: 'utf8' });
      check('p2 exit', 0, p2.status);
      const r2 = p2.status === 0 ? JSON.parse(p2.stdout.trim()) as { status: number | null; stdout: string; stderr: string } : { status: -1, stdout: '', stderr: '' };
      check('pruned status matches plain git', plain.status, r2.status);
      check('pruned stdout empty', '', r2.stdout);
      check('pruned stderr matches plain git', plain.stderr, r2.stderr);

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: errors.length ? 0 : 2, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
      if (errors.length) return simWorldFailure('pruned commit returned stale answer', errors.join('\n'));
      return { ok: true };
    },
  },
];
