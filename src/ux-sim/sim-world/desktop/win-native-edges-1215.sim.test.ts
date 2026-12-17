import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-native-edges-1215.js';

test('WIN-NATIVE-EDGES-1215 aggregate: every edge scene is green with its own event, in contract order', async () => {
  const events: { kind: string; data?: Record<string, unknown> }[] = [];
  const recorder = { event(kind: string, data?: Record<string, unknown>) { events.push({ kind, data }); }, step() {} } as unknown as SimWorldScenarioContext['recorder'];
  const [scenario] = simWorldScenarios;
  const res = await scenario!.run({ world: 'desktop', scenarioId: scenario!.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
    device: () => { throw new Error('no device'); }, recorder });
  expect(res).toEqual({ ok: true });
  const rows = events.find(e => e.kind === 'win-native-edges-1215.rows')!.data!.rows as { edge: string; ok: boolean }[];
  expect(rows.map(r => `${r.edge}:${r.ok}`)).toEqual(['E1:true', 'E2:true', 'E3:true', 'E4:true', 'E5:true', 'E6:true', 'E7:true', 'E8:true']);
}, 120000);
