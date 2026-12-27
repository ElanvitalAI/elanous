import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { screenChanged } from './screen-before-land.js';

test('newly reached type imports and data trigger the screen, but edits to known files do not', () => {
  const repo = mkdtempSync(join(tmpdir(), 'screen-reach-'));
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
  const file = (name: string, text: string) => { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); };
  try {
    git('init', '-q'); git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
    file('apps/pwa/src/page.ts', "import type { T } from '../../../src/shared';\nexport type P = T;");
    file('src/shared.ts', 'export type T = string;'); file('src/new.ts', 'export type N = string;'); file('src/data.json', '{}');
    git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    file('src/shared.ts', "import type { N } from './new';\nexport type T = N;"); git('commit', '-qam', 'new type');
    expect(screenChanged(repo, base, git('rev-parse', 'HEAD'))).toBe(true);
    git('checkout', '-q', base);
    file('src/shared.ts', 'export type T = number;'); git('commit', '-qam', 'existing type');
    expect(screenChanged(repo, base, git('rev-parse', 'HEAD'))).toBe(false);
    git('checkout', '-q', base);
    file('src/shared.ts', "const data = require('./data.json');\nexport type T = typeof data;"); git('commit', '-qam', 'data');
    expect(screenChanged(repo, base, git('rev-parse', 'HEAD'))).toBe(true);
    expect(screenChanged(repo, 'missing', base)).toBeNull();
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
