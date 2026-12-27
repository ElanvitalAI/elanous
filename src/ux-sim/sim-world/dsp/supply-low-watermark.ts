import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { liveDeps, nodePlace, nodeVerify, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { supplyHome } from '../../../kit/supply-watermark/kpi.js';
import { runSupplyWatermark } from '../../../kit/supply-watermark/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPPLY-LOW-WATERMARK',
  title: 'DSP replenishes a low queue and signals BRD when supply is exhausted',
  async run(ctx) {
    const candidate: ChecklistItem = {
      id: 'SUPPLY-CANDIDATE', title: '공급 후보', status: 'yellow', priority: 'P0', owner: 'OP',
      dataPointer: { paths: ['src/candidate.ts'] }, doneCriterion: '정상 진입점 통과', updatedAt: '', updatedBy: 'BRD',
    };
    const cases = [
      { name: 'QUEUE-10', queue: 10, cells: [candidate], expected: { launches: 1, signals: 0, status: 'fired' } },
      { name: 'QUEUE-50', queue: 50, cells: [candidate], expected: { launches: 0, signals: 0, status: 'above-watermark' } },
      { name: 'CANDIDATES-0', queue: 10, cells: [], expected: { launches: 0, signals: 1, status: 'exhausted' } },
    ];
    for (const { name, queue, cells, expected } of cases) {
      ctx.recorder.step(name);
      const root = join(ctx.universeRoot, name);
      const now = new Date('2026-12-08T00:00:00Z');
      const pipeline = join(root, loadPipelineCheckPolicy().run.stateDir);
      const train = join(root, 'land-graph', 'train');
      mkdirSync(pipeline, { recursive: true });
      mkdirSync(train, { recursive: true });
      writeFileSync(join(train, 'hq-lane.queue'), Array.from({ length: queue }, (_, i) => `${i + 1}|sim\n`).join(''));
      const idle = { host: 'synthetic-idle', batches: 0, capsules: 0 };
      const active = { host: 'synthetic-active', batches: 1, placed: true };
      writeFileSync(join(pipeline, 'last.json'), JSON.stringify({ facts: {
        at: now.toISOString(), measures: { placed_batches: 1, pregate_waiting: 0 },
        idleHosts: [idle.host], hosts: [idle, active],
      } }));
      let launches = 0;
      let signals = 0;
      let reserved = false;
      const fleet = liveDeps({ input: { vars: { stateRoot: root } } });
      const unexpected = () => { throw new Error('unexpected port'); };
      const ports: ConductorPorts = {
        boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
        readBatch: () => null, pregateStart: unexpected, pregatePoll: unexpected, prView: () => null, prReady: unexpected,
        mail: (_key: string, _from: string, to: string) => { if (to === 'BRD') signals++; return true; },
        openPrs: () => [],
        hosts: () => [idle.host, active.host], preemptible: () => false,
        accountPin: () => ({ account: 'synthetic-account', why: 'synthetic brain' }),
        missionAvailable: () => ({ door: 'none', why: 'sim' }),
        launch: () => {
          launches++;
          reserved = readLedger(fleet).goals[candidate.id]?.status === 'verified' || readLedger(fleet).goals[candidate.id]?.status === 'placed';
          return { ok: true, detail: 'accepted' };
        },
      };
      const conductor = () => ({ ...fleet, ports });
      const world = {
        now: () => now,
        census: async () => ({ sourceErrors: [], kpi: { working: 0, byHost: {} } }),
        version: () => '0.4.9',
        checklist: () => ({ items: cells }),
        pick: () => ({ host: idle.host }),
        brain: () => ({ ok: true }),
        conductor,
      } as unknown as Parameters<typeof runSupplyWatermark>[1];
      const line = await runSupplyWatermark(root, world);
      if (expected.launches > 0) {
        nodeVerify(conductor());
        nodePlace(conductor());
      }
      ctx.recorder.event('supply.watermark', { name, launches, signals, reserved, line });
      if (launches !== expected.launches || signals !== expected.signals || reserved !== (expected.launches > 0)
          || !line.includes(` · ${expected.status} · `)) {
        return { ok: false, diff: `${name}: ${line}, launches=${launches}, signals=${signals}, reserved=${reserved}` };
      }
    }
    return { ok: true };
  },
}];
