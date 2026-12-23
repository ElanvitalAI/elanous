import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-M5-SUBAGENT-REMOTE-TAB-PROOF.js';

test('remote tab CLI subagent creates one tab and one result through the real entry', async () => {
  const scenario = simWorldScenarios[0]!;
  expect(loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === scenario.id)).toBe(true);
  const tempRoot = mkdtempSync(join(tmpdir(), 'm5-tab-'));
  const universeRoot = join(tempRoot, 'long-universe-'.repeat(12));
  const events: unknown[] = [];
  try {
    mkdirSync(universeRoot);
    expect(await scenario.run({ universeRoot, recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(events).toEqual([{ host: 'sim-worker', tabs: 1, actions: ['start', 'end'], state: 'done' }]);
  } finally { rmSync(tempRoot, { recursive: true, force: true }); }
}, 30_000);
