import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './design-dogfood-desktop.js';

test('desktop/DESIGN-DOGFOOD-DESKTOP links apps/desktop, cites the Design link and previews the dev window', async () => {
  expect(simWorldScenarios.map(scenario => scenario.id)).toEqual(['DESIGN-DOGFOOD-DESKTOP']);
  const events: { name: string; data: unknown }[] = [];
  const recorder = { event(name: string, data: unknown) { events.push({ name, data }); } } as SimWorldScenarioContext['recorder'];
  const result = await simWorldScenarios[0]!.run({ world: 'desktop', scenarioId: 'DESIGN-DOGFOOD-DESKTOP', engine: 'legacy', seed: 1, universeRoot: '', random: () => 0, device: () => { throw new Error('Unexpected device'); }, recorder });
  expect(result).toEqual({ ok: true });
  expect(events).toEqual([{ name: 'design.dogfood.desktop.observed', data: {
    linkStatus: 'linked',
    projectRef: 'elanous-design://project/%40elanous%2Fdesktop',
    evidenceStatus: 'evidence',
    evidence: 'elanous-design://project/%40elanous%2Fdesktop',
    previewStatus: 'preview',
    previewWindow: 'main',
    previewColor: 'rgb(0, 0, 255)',
    revertedColor: 'rgb(255, 0, 0)',
    edgeStatus: 'refused',
    edgeReason: 'No Design project link',
  } }]);
});
