import { expect, test } from 'bun:test';
import { stageSlotsTick, type StageSlotsSnapshotLand } from './index.js';
import { liveStageSlotsPolicy } from './live.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/GOAL-LAND-STAGE-QUEUE-SIGNAL-PROOF.js';

const now = Date.parse('2026-12-21T03:00:00Z');
const policy = liveStageSlotsPolicy();
const hosts = [{ host: 'host-a', ok: true, why: 'test', capacity: 64, active: 0, ncpu: 64, load1: 0 }]; // 출처: #53521 synthetic roomy host, not a production limit
const row = (waiting: number, at: number, source?: string) => ({
  stage: 'land', at: new Date(at).toISOString(), waiting, cap: 8, done: 0, refused: {}, ...(source ? { source } : {}), // 출처: #53521 historical consumer cap fixture
});
const tick = (signalRows: unknown[]) => stageSlotsTick({ now, policy, signalRows, prev: null, hosts, ghShareLeft: 1 }).snapshot.stages.land as StageSlotsSnapshotLand;

test('fresh train demand is the land queue depth even when a consumer row is fresh', () => {
  expect(tick([row(2, now - 1000), row(3, now, 'train')]).queueDepth).toBe(3);
  expect(tick([row(2, now - 1000), row(0, now, 'train')]).queueDepth).toBe(0);
  expect(tick([row(2, now), row(3, now - 24 * 60 * 60 * 1000, 'train')]).queueDepth).toBe(2);
});

test('land line shows only the latest fresh valid train oldest wait', () => {
  const line = (signalRows: unknown[]) => stageSlotsTick({ now, policy, signalRows, prev: null, hosts, ghShareLeft: 1 }).snapshot.line;
  const train = (at: number, oldestWaitMinutes: unknown) => ({ ...row(3, at, 'train'), oldestWaitMinutes });
  expect(line([train(now, 7.25)])).toContain('열차 최장 대기 7.3분');
  expect(line([train(now - 24 * 60 * 60_000, 7)])).not.toContain('열차 최장 대기');
  expect(line([train(now - 1, 7), { ...row(0, now, 'train'), oldestWaitMinutes: null }])).not.toContain('열차 최장 대기');
  for (const bad of [-1, '7', null]) expect(line([train(now, bad)])).not.toContain('열차 최장 대기');
});

test('train queue proof uses an isolated outside source', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-train-proof-'));
  const entrance = process.env.ELANOUS_HARNESS_ENTRANCE;
  process.env.ELANOUS_HARNESS_ENTRANCE = 'fleet-child-harness';
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never);
    expect(outcome).toEqual({ ok: true });
  } finally {
    if (entrance === undefined) delete process.env.ELANOUS_HARNESS_ENTRANCE;
    else process.env.ELANOUS_HARNESS_ENTRANCE = entrance;
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000); // source: #65106 — the real train service loads its dependencies before the simulated clock runs.
