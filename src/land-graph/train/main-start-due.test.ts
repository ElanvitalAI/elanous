import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webBuildDue, webBuildPath } from './main-web-build.js';

test('start measures relevant changes immediately', () => {
  const root = mkdtempSync(join(tmpdir(), 'start-due-'));
  try {
    mkdirSync(join(root, 'land-rail'));
    writeFileSync(webBuildPath(root, 'start'), JSON.stringify({ commit: 'old', at: new Date().toISOString(), ok: true }));
    for (const file of ['src/a', 'bin/a', 'scripts/a', 'graphs/a', 'apps/a', 'package.json', 'bun.lock']) {
      expect(webBuildDue(root, 'new', { changed: () => [file], clock: () => new Date() }, 'start')).toBe(true);
    }
    expect(webBuildDue(root, 'new', { changed: () => ['docs/a'], clock: () => new Date() }, 'start')).toBe(false);
    expect(webBuildDue(root, 'new', { changed: () => null, clock: () => new Date() }, 'start')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
