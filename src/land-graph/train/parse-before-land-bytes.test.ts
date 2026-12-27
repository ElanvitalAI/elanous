import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitAt } from '../../git-fs/smart-run.js';
import { brokenByMerge } from './parse-before-land.js';

test('non-UTF-8 merged bytes do not hide or truncate following files', () => {
  const repo = mkdtempSync(join(tmpdir(), 'merged-bytes-'));
  try {
    const run = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    run('init', '-q', '-b', 'main');
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src/base.ts'), 'export const base = 1;\n');
    run('add', '.'); run('commit', '-qm', 'base'); const main = run('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/a.ts'), Buffer.concat([Buffer.from('// '), Buffer.from([0xff, 0xfe]), Buffer.from('\nexport const a = 1;\n')]));
    writeFileSync(join(repo, 'src/b.ts'), 'export const b = 1;\n');
    writeFileSync(join(repo, 'src/c.ts'), 'export const c = 1;\n');
    run('add', '.'); run('commit', '-qm', 'head'); const head = run('rev-parse', 'HEAD');
    expect(brokenByMerge(gitAt(repo), main, head)).toEqual([]);
    writeFileSync(join(repo, 'src/c.ts'), 'export const c = ;\n');
    run('add', '.'); run('commit', '-qm', 'broken');
    expect(brokenByMerge(gitAt(repo), main, run('rev-parse', 'HEAD'))[0]).toContain('src/c.ts:');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
