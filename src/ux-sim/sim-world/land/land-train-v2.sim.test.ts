import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldScenarios } from './land-train-v2.js';

setDefaultTimeout(120_000); // 출처: graphs/policies/sim-at-land.yaml (graph runner per scene · two runs in some scenes)
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const IDS = ['LAND-TRAIN-V2-FLAKY-VS-REAL', 'LAND-TRAIN-V2-AUTOPSY-LESSON', 'LAND-TRAIN-V2-SECURITY-REVIEW', 'LAND-TRAIN-REVIEW-CWD', 'LAND-TRAIN-V2-HUMAN-ONLY-UNRESOLVED',
  'LAND-TRAIN-V2-ARG-SHRINK', 'LAND-TRAIN-V2-ARG-HOST', 'LAND-TRAIN-V2-SPECULATIVE-KEPT', 'LAND-TRAIN-V2-SPECULATIVE-INVALIDATED',
  'LAND-TRAIN-V2-PREEMPTED-SHARD', 'LAND-TRAIN-V2-QUEUE-VS-V1'];

test('LAND-TRAIN-V2 scenes are registered in the land pack and expected green', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(IDS);
  const root = resolve(import.meta.dir, '../../../..');
  const yaml = readFileSync(join(root, 'src/ux-sim/worlds/packs/land/land-train-v2.yaml'), 'utf8');
  const exp = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/land/land-train-v2.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  for (const id of IDS) {
    expect(yaml).toContain(`id: ${id}`);
    expect(exp.entries[`land/${id}`]?.expect).toBe('green');
  }
});

// The speculative-invalidation scene picks its bad car by seed — seeds 1..3 cover three positions in train 1.
const seedsOf = (id: string) => (id === 'LAND-TRAIN-V2-SPECULATIVE-INVALIDATED' ? [1, 2, 3] : [1]);
for (const scene of simWorldScenarios) {
  for (const seed of seedsOf(scene.id)) {
    test(`${scene.id} seed ${seed} green`, async () => {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-land-train-v2-${scene.id}-${seed}-`));
      dirs.push(universeRoot);
      const events: { kind: string; data: unknown }[] = [];
      const ctx = {
        world: 'land', scenarioId: scene.id, seed, engine: 'graph', universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      expect(r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`).toBe('ok');
      expect(events.length).toBe(1);
    });
  }
}

test('shard placement reads replacement policies without rebuilding the checker', async () => {
  const base = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  let policy = base;
  const hosts: string[] = [];
  const check = createTrainCheck({
    check: async () => { throw new Error('expected shard placement'); },
    now: () => 0,
    ledger: () => {},
    shards: {
      pool: async () => [{ host: 'wk-a', spot: false }, { host: 'wk-b', spot: false }],
      run: async (_kind, host) => { hosts.push(host.host); return { verdict: 'green', detail: 'measured' }; },
    },
  }, () => policy);
  // Replace the policy after construction, as the graph's adapt node does.
  policy = { ...base, check: { ...base.check, shards: ['tsc'], avoidHosts: ['wk-a'] } };
  expect((await check('candidate', 'base', [], false)).verdict).toBe('green');
  expect(hosts).toEqual(['wk-b']);
  hosts.length = 0;
  policy = { ...base, check: { ...base.check, shards: ['tsc'], avoidHosts: ['wk-b'] } };
  expect((await check('next-candidate', 'base', [], false)).verdict).toBe('green');
  expect(hosts).toEqual(['wk-a']);
});

test('sim clock overlaps checks and schedules retries at their completion time', async () => {
  const { createSimClock } = await import('./land-train-v2.js');
  const clock = createSimClock();
  const finishes: string[] = [];
  const first = clock.timed(() => { finishes.push(`first:${clock.now()}`); }).then(() =>
    clock.timed(() => { finishes.push(`retry:${clock.now()}`); }, 5));
  const second = clock.timed(() => { finishes.push(`second:${clock.now()}`); }, 10);
  await Promise.all([first, second]);
  expect(finishes).toEqual(['second:10', 'first:300000', 'retry:300005']);
  expect(clock.now()).toBe(300005);
  const empty = createSimClock();
  expect(empty.now()).toBe(0);
  await Promise.all([empty.timed(() => undefined, 0), empty.timed(() => undefined, 0)]);
  expect(empty.now()).toBe(0);
});
