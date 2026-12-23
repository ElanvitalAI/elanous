import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('both office KPI packs and their expectations remain available after the case collision repair', () => {
  const scenarios = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios;
  expect(scenarios).toContainEqual({ id: 'OFFICE-KPI-FED', module: 'src/ux-sim/sim-world/desktop/OFFICE-KPI-FED.ts' });
  expect(scenarios).toContainEqual({ id: 'GOAL-OFFICE-KPI-FED-PROOF', module: 'src/ux-sim/sim-world/desktop/goal-office-kpi-fed-proof.ts' });
  const expected = (file: string) => JSON.parse(readFileSync(join(SIM_WORLD_PACK_ROOT, 'expect/desktop', file), 'utf8')).entries;
  expect(expected('office-kpi-fed-four-rows.json')['desktop/OFFICE-KPI-FED']).toBeDefined();
  expect(expected('office-kpi-fed.json')['desktop/GOAL-OFFICE-KPI-FED-PROOF']).toBeDefined();
});
