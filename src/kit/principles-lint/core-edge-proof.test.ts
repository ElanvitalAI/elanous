import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { inWorkingRepo } from './core-edge-proof.js';

// CELL-DOOR-TEST-PROOF-REPO: an installed build has no *.test.ts — the door also looks in the repo the caller works in.
describe('a test proof exists in the working repo (on disk or on its main branch)', () => {
  test('on disk · only on main · nowhere · outside any repo', () => {
    const repo = mkdtempSync(join(tmpdir(), 'door-proof-repo-'));
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, encoding: 'utf8' });
    try {
      git('init', '-q', '-b', 'main');
      mkdirSync(join(repo, 'src'), { recursive: true });
      writeFileSync(join(repo, 'src/a.test.ts'), 'export {};\n');
      writeFileSync(join(repo, 'src/landed.test.ts'), 'export {};\n');
      git('add', '.'); git('commit', '-q', '-m', 'c');
      git('checkout', '-q', '-b', 'work'); git('rm', '-q', 'src/landed.test.ts'); git('commit', '-q', '-m', 'drop on the work branch');
      expect(inWorkingRepo('src/a.test.ts', repo)).toBe(true);
      expect(inWorkingRepo('src/landed.test.ts', repo)).toBe(true);
      expect(inWorkingRepo('src/nowhere.test.ts', repo)).toBe(false);
      expect(inWorkingRepo('src/a.test.ts', tmpdir())).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
