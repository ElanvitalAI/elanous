import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-builtin-ext-worker.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('BROWSER-BUILTIN-EXT-WORKER starts without chrome.debugger in macOS and Windows apps', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/ops/browser-builtin-ext-worker.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/ops/browser-builtin-ext-worker.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: BROWSER-BUILTIN-EXT-WORKER');
  expect(expectJson.entries?.['ops/BROWSER-BUILTIN-EXT-WORKER']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-builtin-ext-worker-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
