import assert from 'node:assert/strict';
import { createWindowsDensityTrigger } from '../../../../apps/desktop/src/win-subagent-density-bench.js';
import type { DensityRow, WindowsDensityPort } from '../../../worker/win-subagent-density-bench.js';
import type { SimWorldScenario } from '../types.js';

export function densityFixture(devDrive: boolean, pressure = false) {
  const live = new Set<string>();
  const rows: DensityRow[] = [];
  let starts = 0;
  const port: WindowsDensityPort = {
    evidence: 'synthetic',
    inspect: async () => ({ platform: 'win32', devDrive, ntfs: true, secureDesktop: false }),
    acquire: async () => { const h = `fixture-lease-${++starts}`; live.add(h); return h; },
    sample: async handles => ({ live: handles.filter(h => live.has(h)).length,
      freeBytes: pressure && starts >= 2 ? 1 : 80, totalBytes: 100 }),
    stop: async h => { live.delete(h); },
    appendKpi: async row => { rows.push(row); },
  };
  return { port, live, rows, starts: () => starts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-WIN-SUBAGENT-DENSITY-BENCH-PROOF',
    title: 'Desktop bench trigger samples each level and storage strategy through the workspace port',
    async run(ctx) {
      const f = densityFixture(true);
      const result = await createWindowsDensityTrigger(f.port)({ type: 'bench-windows-subagents', concurrent: 3 });
      assert.equal(result.status, 'measured');
      assert.deepEqual(f.rows.map(r => [r.storage, r.level, r.peakConcurrent, r.stop]), [
        ['refs-block-clone', 'L0', 3, 'limit'], ['refs-block-clone', 'L1', 3, 'limit'],
        ['refs-block-clone', 'L2', 3, 'limit'], ['ntfs-hardlink-farm', 'L0', 3, 'limit'],
        ['ntfs-hardlink-farm', 'L1', 3, 'limit'], ['ntfs-hardlink-farm', 'L2', 3, 'limit'],
      ]);
      assert.equal(f.live.size, 0);
      assert.equal(f.starts(), 18);
      assert(f.rows.every(r => r.evidence === 'synthetic' && r.samples > 0));
      ctx.recorder.event('capsule.density.synthetic-table', { rows: f.rows });
      return { ok: true };
    },
  },
  {
    id: 'WIN-SUBAGENT-DENSITY-NO-DEV-DRIVE',
    title: 'L2 edge: no Dev Drive measures the NTFS path with a fallback note',
    async run(ctx) {
      const f = densityFixture(false);
      await createWindowsDensityTrigger(f.port)({ type: 'bench-windows-subagents', concurrent: 2 });
      assert.deepEqual(f.rows.map(r => [r.level, r.storage, r.note, r.peakConcurrent]), [
        ['L0', 'ntfs-hardlink-farm', 'no-dev-drive', 2],
        ['L1', 'ntfs-hardlink-farm', 'no-dev-drive', 2],
        ['L2', 'ntfs-hardlink-farm', 'no-dev-drive', 2],
      ]);
      assert.equal(f.live.size, 0);
      ctx.recorder.event('capsule.density.ntfs-fallback', { rows: f.rows });
      return { ok: true };
    },
  },
  {
    id: 'WIN-SUBAGENT-DENSITY-MEMORY-PRESSURE',
    title: 'L2 edge: memory pressure stops admission across all remaining levels and writes rows',
    async run(ctx) {
      const f = densityFixture(false, true);
      await createWindowsDensityTrigger(f.port)({ type: 'bench-windows-subagents', concurrent: 4 });
      assert.equal(f.starts(), 2);
      assert.deepEqual(f.rows.map(r => [r.level, r.peakConcurrent, r.stop]), [
        ['L0', 2, 'memory-pressure'], ['L1', 0, 'memory-pressure'], ['L2', 0, 'memory-pressure'],
      ]);
      assert.equal(f.live.size, 0);
      ctx.recorder.event('capsule.density.admission-stopped', { rows: f.rows });
      return { ok: true };
    },
  },
];
