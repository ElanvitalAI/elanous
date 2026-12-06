import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-browser-bookmarks.js';

test('ELANOUS-BROWSER-CHROME-BOOKMARKS passes through the real BrowserPane', async () => {
  const root = join(import.meta.dir, '../../../..');
  const id = simWorldScenarios[0]!.id;
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/desktop-browser-bookmarks.yaml'), 'utf8')).toContain(`id: ${id}`);
  const expectations = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/desktop-browser-bookmarks.json'), 'utf8'));
  expect(expectations.entries[`desktop/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-browser-bookmarks-'));
  try {
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ universeRoot, recorder: { event() {} } });
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
