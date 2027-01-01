import { expect, test } from 'bun:test';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios as original } from './room-reads-the-work-disk.js';
import { simWorldScenarios as remaining } from './room-reads-the-work-disk-rest-remaining.js';

test('remaining work-disk proof has one registered entry and shares the shipped scene', () => {
  const id = 'ROOM-READS-THE-WORK-DISK-REST-REMAINING';
  const rows: Array<{ id: string; module: string | undefined }> = [];
  const problems: string[] = [];
  loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT,
    (id, _source, module) => rows.push({ id, module }), undefined,
    problem => { if (problem.id === id) problems.push(problem.message); });
  expect(problems).toEqual([]);
  expect(rows.filter(row => row.id === id)).toEqual([{
    id, module: 'src/ux-sim/sim-world/supervisors/room-reads-the-work-disk-rest-remaining.ts',
  }]);
  expect(remaining.map(scene => scene.id)).toEqual([id]);
  expect(remaining[0]!.run).toBe(original[0]!.run);
});
