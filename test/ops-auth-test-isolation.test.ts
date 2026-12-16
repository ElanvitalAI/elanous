import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import * as store from '../src/oauth/store.js';

test('production auth guard recognizes both production roots and rejects isolated roots', () => {
  const home = '/home/operator-fixture';
  expect(typeof store.isRealProdAuthStorePath).toBe('function');
  expect(store.isRealProdAuthStorePath('/home/operator-fixture/.elanous/auth.json', home)).toBe(true);
  expect(store.isRealProdAuthStorePath('/home/operator-fixture/.config/elanous/auth.json', home)).toBe(true);
  expect(store.isRealProdAuthStorePath('/home/operator-fixture/isolated/auth.json', home)).toBe(false);
});

test('whole-tree isolation hardcode gate passes without raising the baseline', () => {
  const root = resolve(import.meta.dir, '..');
  const result = spawnSync(process.execPath, ['run', 'scripts/ci-isolation-hardcode-gate.ts'], {
    cwd: root,
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
});
