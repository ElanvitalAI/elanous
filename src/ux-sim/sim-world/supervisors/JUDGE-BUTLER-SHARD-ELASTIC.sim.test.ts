import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './JUDGE-BUTLER-SHARD-ELASTIC.js';

test('registered shard scene signs each cell once across capacity, burst and drain', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'shard-scene-'));
  const events: Array<{ name: string; data: { shards: { demand: number; k: number }; writes: string[]; signed: string[] } }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event(name: string, data: unknown) { events.push({ name, data: data as typeof events[number]['data'] }); } },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(events.map(event => event.name)).toEqual(['judge.capacity', 'judge.burst', 'judge.drain']);
    expect(events.map(event => [event.data.shards.demand, event.data.shards.k])).toEqual([[20, 1], [21, 2], [0, 1]]);
    expect(new Set(events[0]!.data.writes).size).toBe(20);
    expect(new Set(events[1]!.data.writes).size).toBe(21);
    expect(events[2]!.data.signed).toEqual([]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
