import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './supply-machine-capture-brew-flags.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'brew-scene-'));
  try {
    const events: { kind: string; data: unknown }[] = [];
    const ctx = { universeRoot, recorder: { event(kind: string, data: unknown) { events.push({ kind, data }); } } } as unknown as SimWorldScenarioContext;
    const result = await scene.run(ctx);
    expect(result).toEqual({ ok: true });
    expect(events.map(event => event.kind)).toEqual(['brew.inventory.result', 'brew.inventory.check']);
    expect(events[0]?.data).toMatchObject({ missing: scene.id.endsWith('-EDGE') });
    if (scene.id.endsWith('-CORE')) {
      expect(events[0]?.data).toMatchObject({ inventory: {
        formulae: [{ full_name: 'vendor/tools/widget' }, { full_name: 'other/tools/widget' }],
        casks: [{ full_token: 'vendor/apps/widget-app' }, { full_token: 'other/apps/widget-app' }],
      } });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
