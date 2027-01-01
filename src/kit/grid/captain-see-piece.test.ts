import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seePiece } from './captain-live.js';
import { plainWork } from '../../ux-sim/sim-world/fleet/grid-work-envelope.js';

const git = (repo: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('the real captain check runs the named test on the supplied commit and reports red or green', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-see-piece-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'src/value.ts'), 'export const value = 0;\n');
    writeFileSync(join(repo, 'src/value.test.ts'), "import { expect, test } from 'bun:test';\nimport { value } from './value';\ntest('value', () => expect(value).toBe(1));\n");
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/value.ts'), 'export const value = 1;\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'fix');
    const good = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/value.ts'), 'export const value = 2;\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'break');
    const bad = git(repo, 'rev-parse', 'HEAD');
    const piece = plainWork({ do: 'Fix the value.', write: ['src/value.ts'], done: [{ id: 'D1', text: 'The value is one.', show: ['src/value.test.ts'] }] });
    const green = await seePiece(join(root, 'green'), repo, { base }, piece, good);
    const red = await seePiece(join(root, 'red'), repo, { base }, piece, bad);
    expect(green.get('D1')?.state).toBe('green');
    expect(green.get('D1')?.by).toContain('1 pass');
    expect(red.get('D1')?.state).toBe('red');
    expect(red.get('D1')?.by).toContain('src/value.test.ts');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
