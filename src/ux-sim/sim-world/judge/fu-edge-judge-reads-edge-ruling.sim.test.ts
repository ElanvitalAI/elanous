import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-edge-judge-reads-edge-ruling.js';

test('edge ruling runs main adjudication and the default OP collector', async () => {
  const root = mkdtempSync(join(tmpdir(), 'edge-ruling-'));
  const events: string[] = [];
  try {
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    const scenario = simWorldScenarios[0];
    const result = await scenario.run({ world: 'judge', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: root,
      random: () => 0, device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('unexpected product read'); }, recorder });
    expect(result).toEqual({ ok: true });
    expect(events).toContain('default-op-collector');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
