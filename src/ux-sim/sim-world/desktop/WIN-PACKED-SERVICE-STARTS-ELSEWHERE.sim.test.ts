import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WIN-PACKED-SERVICE-STARTS-ELSEWHERE.js';

test('registered scene exercises the actual release node with relocated good, broken, exited and slow packages', async () => {
  expect(readFileSync(new URL('../../worlds/packs/desktop/WIN-PACKED-SERVICE-STARTS-ELSEWHERE.yaml', import.meta.url), 'utf8')).toContain('sim-world/desktop/WIN-PACKED-SERVICE-STARTS-ELSEWHERE.ts');
  const events: Array<{ mode: string; outcome: string; removedBeforeStart: boolean; summary?: string }> = [];
  const recorder = { event(_name: string, data: typeof events[number]) { events.push(data); } } as unknown as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  const result = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', readProduct: () => '', random: () => 0, device: () => { throw new Error('no device'); }, recorder });
  expect(result).toEqual({ ok: true });
  expect(events.map(e => [e.mode, e.outcome, e.removedBeforeStart])).toEqual([
    ['good', 'ok', true], ['build-path', 'error', true], ['exits', 'error', true], ['slow', 'error', true],
  ]);
  expect(events[1]!.summary).toContain('private-file');
  expect(events[2]!.summary).toContain('service fatal fixture');
  expect(events[3]!.summary).toContain('still running');
  expect(events[3]!.summary).toContain('slow fixture still booting');
}, 30000);
