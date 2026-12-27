import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCliAgentTools } from '../cli/agent-cli.js';
import { capsuleGitMetadataDirs, capsuleHookDirs } from './capsule-pre-push.js';

test('native capsule writes preserve the boundary across repeated and concurrent requests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-native-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q', repo]);
    const config = join(repo, '.git', 'config');
    const before = readFileSync(config, 'utf8');
    symlinkSync(join(repo, '.git'), join(repo, 'linked-git'));
    const tools = buildCliAgentTools(undefined, undefined, repo, undefined, undefined, {
      hookDirs: capsuleHookDirs(repo), gitMetadataDirs: capsuleGitMetadataDirs(repo),
    });
    const write = (file_path: string, content = 'changed') => tools.dispatch('Write', { file_path, content, overwrite: true }) as Promise<{ ok?: boolean }>;
    for (const path of [config, config, join(repo, 'linked-git', 'config'), join(root, 'outside')]) {
      expect((await write(path)).ok).toBe(false);
    }
    const results = await Promise.all([write(config), write(config)]);
    expect(results.map(r => r.ok)).toEqual([false, false]);
    expect(readFileSync(config, 'utf8')).toBe(before);
    expect(existsSync(join(root, 'outside'))).toBe(false);
    await write('empty.txt', '');
    expect(readFileSync(join(repo, 'empty.txt'), 'utf8')).toBe('');
    execFileSync('git', ['add', 'empty.txt'], { cwd: repo });
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' })).toContain('A  empty.txt');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
