import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy } from './graph-nodes.js';

test('a deleted sensitive test is held when its resulting file cannot be read', () => {
  const root = mkdtempSync(join(tmpdir(), 'unread-repair-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' } }).trim();
  try {
    const origin = join(root, 'origin.git'), worker = join(root, 'worker'), hq = join(root, 'hq'), ssh = join(root, 'ssh');
    mkdirSync(origin); mkdirSync(worker);
    git(origin, 'init', '-q', '--bare', '-b', 'main'); git(worker, 'init', '-q', '-b', 'main');
    writeFileSync(join(worker, 'secret.test.ts'), 'expect(secret).not.toContain(key);\n');
    git(worker, 'add', '.'); git(worker, 'commit', '-qm', 'base'); git(worker, 'remote', 'add', 'origin', origin); git(worker, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', origin, hq);
    git(worker, 'checkout', '-qb', 'fleet/cell'); git(worker, 'rm', '-q', 'secret.test.ts'); git(worker, 'commit', '-qm', 'repair');
    writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd '${root}' && eval "$1"\n`, { mode: 0o755 });
    const base = loadFleetConductorPolicy(), policy = { ...base, placement: { ...base.placement, remoteRepo: 'worker' }, ship: { ...base.ship, gitSsh: ssh, labels: [] } };
    const gh = ((args: string[]) => args[1] === 'create' ? { ok: true, stdout: Buffer.from('https://example.invalid/pull/1'), stderr: Buffer.from('') } : { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.from('') }) as NonNullable<Parameters<typeof liveShipToHq>[3]>;
    const result = liveShipToHq({ host: 'pad', branch: 'fleet/cell', goalId: 'FU-MAIN-123', title: 'Repair', body: 'Repair' }, policy, hq, gh);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).toMatch(/unread|cannot read/i);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
