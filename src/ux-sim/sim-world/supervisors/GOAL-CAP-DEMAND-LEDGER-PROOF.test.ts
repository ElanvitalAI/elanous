import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { nodeFacts, type SpotFacts, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { gather } from '../../../kit/flow-council/node.js';
import { buildOverlapMap, loadOverlapPolicy } from '../../../kit/feature-overlap/index.js';
import { loadLivenessPolicy } from '../../../kit/pin-liveness/index.js';
import { readCapabilityDemand } from '../../../kit/stage-capacity/capability-demand.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

// Source: CAP-DEMAND-LEDGER §3, S12. Synthetic clock at 03:00 KST, one hour before cut.
test('supervisors/GOAL-CAP-DEMAND-LEDGER-PROOF · five leads → supply, upstream hold and recovery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cap-demand-'));
  try {
    const now = new Date('2026-12-20T03:00:00+09:00'), at = now.toISOString();
    const conductorDir = join(dir, 'conductor');
    const stages = { pregate: { queueDepth: 2 }, test: { queueDepth: 3 }, tsc: { queueDepth: 1 },
      review: { queueDepth: 2 }, land: { queueDepth: 100 }, impl: { queueDepth: 2 } };
    const world = spotWorld(dir, { now, conductorDir, gateMinutes: 5, relayRoom: async () => ({ slots: 20 }),
      stageSlots: (): StageSlots => ({ at, stages }) });
    const { root } = world;
    const put = (path: string, value: unknown) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(value) + '\n');
    };
    put(join(conductorDir, 'ledger.json'), { goals: { a: { status: 'verified' }, b: { status: 'done' } } });
    put(join(root, 'loop-agents/guardian/stage-signals.jsonl'), { at, stage: 'test', cap: 1, waiting: 3, done: 12 }); // source: R-TST16 · CAP-DEMAND-LEDGER §3 two-hour throughput fixture
    async function tick(red: boolean) {
      put(join(root, 'stage-capacity/latest.json'), { at, stages: [{ id: 'pregate', red }],
        readings: { flow: { judge: { queue: 1 }, 'rail-install': { queue: 1 } } } });
      await nodeFacts(world.deps());
      return JSON.parse(readFileSync(join(root, 'spot-workers/facts.json'), 'utf8')) as SpotFacts;
    }
    const files = ['apps/pwa/page.ts', 'apps/desktop/build.ts'];
    const map = buildOverlapMap([{ id: 'pr:1', pr: 1, stage: 'landing-queue', files, evidence: [{ source: 'push', atMs: +now }] }],
      loadOverlapPolicy(), loadLivenessPolicy(), +now, () => files);
    const council = () => gather(root, +now, { map, version: null, unmeasured: [] });
    council();
    const green = await tick(false);
    expect(green.demand?.plan?.find(r => r.stage === 'land')?.workers).toBeGreaterThan(0); // source: R-TST16 · CAP-DEMAND-LEDGER S12 green control
    expect(green.capabilityDemand?.bundles).toMatchObject({
      'B-PWA': { '15m': 10 }, 'B-WIN': { '15m': 15 }, 'B-FLEET': { '15m': 15 }, 'B-HAND': { '15m': 30 }, 'B-RELEASE': { '15m': 30 },
      'B-SHARD': { '15m': 520, '1h': 545, '4h': 680 }, 'B-REVIEW': { '15m': 15 },
    });
    const held = await tick(true);
    expect(held.demand?.plan?.some(r => r.stage === 'land')).toBe(false);
    expect(held.capabilityDemand?.bundles['B-PREGATE']?.['15m']).toBe(10);
    expect(held.capabilityDemand?.bundles['B-REVIEW']?.['15m']).toBe(0);
    expect(held.capabilityDemand?.bundles['B-SHARD']).toEqual({ '15m': 20, '1h': 45, '4h': 180 });
    expect(council().capabilityDemand).toEqual(held.capabilityDemand!);
    const rows = readFileSync(join(root, 'capability-demand.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows).toContainEqual({ at, source: 'land', window: '15m', producer: 'GATE', bundle: 'B-SHARD', slot_min: 500, servable: false });
    expect(new Set(rows.map(r => r.producer))).toEqual(new Set(['FLEET','REVIEW','GATE','RELEASE','DISPATCH']));
    expect(Object.keys(held.capabilityDemand!.bundles)).toHaveLength(13);
    expect((await tick(false)).capabilityDemand).toEqual(green.capabilityDemand);
    expect(readCapabilityDemand(root, +now + 3600000).bundles).toEqual({});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
