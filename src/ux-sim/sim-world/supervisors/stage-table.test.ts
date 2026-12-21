import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { stageSlotsTable } from '../../../cli/stage-slots-cli.js';
import { stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { appendSignal } from './stage-elastic.js';
import { simWorldScenarios } from './stage-table.js';

import { simWorldScenarios as phase2 } from './stage-phase2.js';

for (const [id, module, scenarios] of [
  ['GOAL-HETERO-M4-STAGE-P50-TABLE-PROOF', 'stage-table', simWorldScenarios],
  ['GOAL-STAGE-SLOTS-PHASE2-STAGES-PROOF', 'stage-phase2', phase2],
] as const)
test(id, async () => {
  const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.filter(s => s.id === id)).toEqual([{ id, module: `src/ux-sim/sim-world/supervisors/${module}.ts` }]);
  const universeRoot = mkdtempSync('/tmp/stage-table-');
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const result = await scenarios.find(s => s.id === id)!.run(ctx);
    expect(result, JSON.stringify(result)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('windowed duration median, newest depth, aliases and missing observations', () => {
  const stateRoot = mkdtempSync('/tmp/stage-window-');
  try {
    const now = Date.now();
    const add = (stage: string, days: number, waiting: number, waitMinutes: number[]) => {
      const at = new Date(now);
      at.setUTCDate(at.getUTCDate() - days);
      appendSignal(stageSignalsPath(stateRoot), { stage, at: at.toISOString(), cap: 1, waiting, waitMinutes }); // 출처: R-TST36 synthetic single-slot queue, independent of the observed depth
    };
    add('rail', 1, 3, [5, 6, 7]);
    add('rail', 0, 0, []);
    add('test', 0, 2, [2, 8]);
    add('author', 0, 1, [10]);
    add('rail', 7, 2, [80, 90]);
    add('rail', -1, 3, [80, 90]);
    const table = stageSlotsTable({ stateRoot }, now);
    expect(table).toMatch(/^rail\s+0\s+6\s/mu);
    expect(table).toMatch(/^gate\s+-\s+-\s/mu);
    expect(table).toMatch(/^authoring\s+1\s+10\s/mu);
    expect(stageSlotsTable({ stateRoot, window: '24h' }, now)).toMatch(/^rail\s+0\s+-/mu);
    expect(() => stageSlotsTable({ stateRoot, window: '0d' })).toThrow('--window');
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
