import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ondemand-keep-lease-door.js';
import { simWorldScenarios as manualScenes } from './GOAL-LEASE-KEEP-FROM-ACTIVE-MANUAL-PROOF.js';

for (const scene of [...simWorldScenarios, ...manualScenes]) test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'keep-lease-'));
  const events: Record<string, unknown>[] = [];
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event: (_k: string, d: Record<string, unknown>) => events.push(d) } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
    expect(events.length).toBe(1);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
