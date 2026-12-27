import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-rtcu-fanout-one-sentence-proof.js';

for (const seed of [1, 2, 3]) test(`fanout scene seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fan-scene-'));
  const events: unknown[] = [];
  try {
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ universeRoot, world: 'desktop', scenarioId: scene.id, seed, engine: 'graph',
      recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(events.some((event: any) => event[0] === 'desktop.fanout-transport-card')).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 20000);
