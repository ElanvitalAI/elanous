import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-fanout-one-sentence-live.js';

// Contract proof budget: one scene, two seeds (success and device death).
for (const seed of [1, 2]) test(`RTCU-FANOUT-ONE-SENTENCE-LIVE seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fanout-live-'));
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  try {
    const scene = simWorldScenarios[0]!;
    expect(await scene.run({ world: 'desktop', scenarioId: scene.id, engine: 'legacy', seed,
      universeRoot, random: () => 0, device: () => { throw Error('No native device needed'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
    })).toEqual({ ok: true });
    expect(events).toEqual(['desktop.fanout-live-card']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
