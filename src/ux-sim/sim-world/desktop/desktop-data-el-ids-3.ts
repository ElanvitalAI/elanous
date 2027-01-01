import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { simWorldScenarios as desktop } from './desktop-data-el-ids.js';
import { simWorldScenarios as supervisors } from '../supervisors/desktop-data-el-ids.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-DATA-EL-IDS-3',
  title: 'Supervisors desktop data-el ID shard evidence',
  async run(ctx) {
    const pack = parse(readFileSync('src/ux-sim/worlds/packs/supervisors/desktop-data-el-ids.yaml', 'utf8'));
    const expected = ['DESKTOP-DATA-EL-IDS-SUPERVISORS', 'DESKTOP-DATA-EL-IDS-EDGE', 'DESKTOP-DATA-EL-IDS-UNIVERSE'];
    const rows = pack.scenarios;
    if (pack.world !== 'supervisors' || !Array.isArray(rows) || rows.length !== 3 ||
      rows.some((row, i) => row.id !== expected[i] || row.module !== 'src/ux-sim/sim-world/supervisors/desktop-data-el-ids.ts')) {
      return { ok: false, diff: 'supervisors desktop data-el shard registration mismatch' };
    }
    for (const id of expected) {
      const scenario = supervisors.find((item) => item.id === id);
      if (!scenario) return { ok: false, diff: `missing registered scenario ${id}` };
      const result = await scenario.run({ ...ctx, scenarioId: id });
      ctx.recorder.event('desktop.shard-check', { id, ok: result.ok });
      if (!result.ok) return { ok: false, diff: `${id}: ${result.diff}` };
    }
    const result = await desktop[0]!.run(ctx);
    if (!result.ok) return result;
    return { ok: true };
  },
}];
