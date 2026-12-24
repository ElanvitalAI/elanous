import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-builtin-ext-worker.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('BROWSER-BUILTIN-EXT-WORKER starts without chrome.debugger in macOS and Windows apps', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/ops/browser-builtin-ext-worker.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/ops/browser-builtin-ext-worker.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: BROWSER-BUILTIN-EXT-WORKER');
  expect(expectJson.entries?.['ops/BROWSER-BUILTIN-EXT-WORKER']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-builtin-ext-worker-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, readProduct: (path: string) => readFileSync(join(REPO_ROOT, path), 'utf8'), recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('the worker scene records its real runtime read through the kernel', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'browser-worker-kernel-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'ops', seed: 1, engine: 'legacy', only: 'BROWSER-BUILTIN-EXT-WORKER', runDir, packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
    expect(result.rows[0]?.verdict).toBe('pass');
    const events = readFileSync(join(result.rows[0]!.dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('apps/browser-extension/service-worker.js');
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
