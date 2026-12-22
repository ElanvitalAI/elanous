import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { packScenesWithoutExpect } from '../pack-expect-check.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './subagent-fleet-edge-pack.js';

const pack = resolve(import.meta.dir, '../../worlds/packs/elan-organ/subagent-fleet-edge-pack.yaml');
const table = JSON.parse(readFileSync(resolve(import.meta.dir, '../../worlds/expect/elan-organ/subagent-fleet-edge-pack.json'), 'utf8'));
const ids = ['GOAL-SUBAGENT-FLEET-SIM-EDGE-PACK-PROOF', 'SUBAGENT-FLEET-BRAIN-QUOTA',
  'SUBAGENT-FLEET-CONCURRENT-WRITER', 'SUBAGENT-FLEET-STALE-HEAD'];

test('elan-organ pack pins all four edges; removing any expect row is ratchet RED', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(ids);
  expect(parse(readFileSync(pack, 'utf8')).scenarios.map((s: { id: string }) => s.id)).toEqual(ids);
  const keys = new Set<string>(Object.keys(table.entries));
  expect(packScenesWithoutExpect([pack], keys)).toEqual([]);
  for (const id of ids) {
    const key = `elan-organ/${id}`;
    expect(table.entries[key].expect).toBe('green');
    const missing = new Set(keys); missing.delete(key);
    const red = packScenesWithoutExpect([pack], missing);
    expect(red).toHaveLength(1);
    expect(red[0]).toContain(`${key} (`);
  }
});

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const events: string[] = [];
  const result = await scene.run({ recorder: { event: (name: string) => { events.push(name); } } } as SimWorldScenarioContext);
  expect(result).toEqual({ ok: true });
  expect(events).toHaveLength(1);
}, 30_000);
