import { expect, test } from 'bun:test';
import { stageSlotsTick, type StageSlotsSnapshotLand } from './index.js';
import { liveStageSlotsPolicy } from './live.js';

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
