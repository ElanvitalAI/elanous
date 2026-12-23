import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runDoor } from '../../../kit/fleet-harvest-route/door.js';
import { harvestPaths, parseHarvestRoutePolicy, readHarvestRows, writeEnvelope } from '../../../kit/fleet-harvest-route/index.js';
import { readFileSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48229-4',
  title: 'Harvest door uses one full canonical head',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'harvest-head-'));
    try {
      const now = Date.now();
      const head = 'ab'.repeat(20);
      const policy = parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
      const paths = harvestPaths(root, policy);
      writeEnvelope(paths, { pr: 1, head, at: new Date(now).toISOString(), cell: null, receipt: null, missing: [] }, policy, now);
      const args = ['--state', root, '--pr', '1', '--by', 'fleet'];
      const short = runDoor(['claim', ...args, '--head', head.slice(0, 7)], now);
      const upper = runDoor(['claim', ...args, '--head', head.toUpperCase()], now);
      const row = runDoor(['row', ...args, '--head', head.toUpperCase(), '--event', 'landed'], now);
      const kpi = runDoor(['kpi', '--state', root], now).out as { fleet: { picked: number; landed: number; landRate: number | null } };
      const rows = readHarvestRows(paths);
      if (short.code !== 2 || upper.code !== 0 || !(upper.out as { granted: boolean }).granted || row.code !== 0 ||
          rows.some(r => r.head !== head) || kpi.fleet.picked !== 1 || kpi.fleet.landed !== 1 || kpi.fleet.landRate !== 1) {
        throw new Error(JSON.stringify({ short, upper, row, kpi, rows }));
      }
      ctx.recorder.event('harvest.canonical-head', { picked: kpi.fleet.picked, landed: kpi.fleet.landed });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
