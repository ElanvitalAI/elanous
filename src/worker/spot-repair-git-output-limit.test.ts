import { test, expect } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sendRepairBundle } from './spot-repair.js';
import type { FleetConductorPolicy } from '../kit/fleet-conductor/index.js';

const git = (cwd: string, ...args: string[]) => execFileSync('/usr/bin/git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).trim(); // 출처: R-TST47 — repository fixture reads a 1.2 MB commit message; 8 MiB leaves headroom above the default 1 MiB buffer.

for (const scene of ['synthetic', 'repository', 'overflow'] as const) {
  test(`sendRepairBundle ${scene} output`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-output-'));
    const originalPath = process.env.PATH;
    try {
      const repo = join(root, 'repo'); const worker = join(root, 'worker'); const bin = join(root, 'bin');
      mkdirSync(repo); mkdirSync(worker); mkdirSync(bin);
      git(repo, 'init', '-q', '-b', 'main');
      const message = join(root, 'message');
      writeFileSync(message, scene === 'repository' ? 'x'.repeat(1200000) : 'base');
      git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-F', message);
      git(repo, 'branch', 'repair');
      const head = git(repo, 'rev-parse', 'HEAD');
      if (scene === 'repository') expect(git(repo, 'show', '-s', '--format=%B', head).length).toBeGreaterThan(1024 * 1024);
      git(worker, 'init', '-q');
      const output = scene === 'repository' ? '/usr/bin/git "$1" "$2" show -s --format=%B HEAD >&2' : `/usr/bin/head -c ${scene === 'overflow' ? 18000000 : 2097152} /dev/zero | /usr/bin/tr '\\0' x >&2`;
      writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ "$3" = fetch ]; then ${output}; fi\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
      process.env.PATH = `${bin}:${originalPath}`;
      const policy = { ship: { remote: repo, timeoutSec: 30 } } as FleetConductorPolicy;
      let target: Awaited<ReturnType<typeof sendRepairBundle>> | undefined; let error = '';
      try {
        target = await sendRepairBundle(repo, 1, () => ({ branch: 'repair', head, state: 'OPEN', crossRepository: false }), policy, undefined,
          script => spawn('/bin/sh', ['-c', script], { cwd: worker, stdio: 'pipe' }));
      } catch (e) { error = String(e); }
      if (scene === 'overflow') {
        expect(error).toContain('git fetch output limit exceeded');
        expect(error).not.toContain(repo);
        expect(error).not.toContain('xxxxx');
      } else {
        expect(error).toBe('');
        expect(target?.head).toBe(head);
        expect(git(worker, 'rev-parse', `refs/heads/capsule-base/${head}`)).toBe(head);
      }
    } finally { process.env.PATH = originalPath; rmSync(root, { recursive: true, force: true }); }
  });
}
