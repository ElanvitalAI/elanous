import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshotCheckpoint } from './spot-checkpoint.js';

test('a file changed in the second of the commit to the same length is saved, also when the save comes later', () => {
  const root = mkdtempSync(join(tmpdir(), 'same-second-'));
  try {
    const git = (args: readonly string[], env: Record<string, string> = {}) => execFileSync('git', ['-C', root, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...env } });
    git(['init', '-q', '-b', 'main']); writeFileSync(join(root, 'part'), 'base'); git(['add', '.']); git(['commit', '-qm', 'base']); const base = git(['rev-parse', 'HEAD']).trim();
    writeFileSync(join(root, 'part'), 'half'); Bun.sleepSync(1_100);
    const saved = snapshotCheckpoint({ goalId: 'G', baseSha: base, reason: 'interval', refPrefix: 'refs/saved/', git, tmpIndex: join(root, '.git', 'copy'), downloads: () => [] });
    expect(saved.line).toStartWith('CHECKPOINT G');
    expect(git(['show', `${saved.head}:part`])).toBe('half');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
