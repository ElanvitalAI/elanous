import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directBrain } from '../../../kit/host-readiness/direct-brain.js';
import { liveRelayPolicy, relayFreeSlots, relayHealth } from '../../../llm/brain-relay/policy.js';
import { simWorldScenarios } from './GOAL-FLEET-DEMAND-ONE-COUNT-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'one-count-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('only a spot measured on its own login lifts the relay bound; a fixed server does not', () => {
  const host = { roles: [], paid: true, health: 'healthy' };
  const as = (tier: string, bundles: string[]) => () => ({ tier, bundles });
  expect(directBrain([host], 0, as('fixed', ['B-MISSION']))).toBe(false);
  expect(directBrain([host], 0, as('spot', ['B-FLEET', 'B-RELAY']))).toBe(false);
  expect(directBrain([host], 0, as('spot', ['B-MISSION']))).toBe(true);
  expect(directBrain([{ ...host, health: 'degraded' }], 0, as('spot', ['B-MISSION']))).toBe(false);
});

test('relay room adds every backend in use and leaves out a cooling one and a payer at its cap', () => {
  const { policy } = liveRelayPolicy();
  const rows = Object.values(policy.backends).map(b => ({ backend: b.id, running: 0, max: b.maxSessions, queued: 0, coolingDownSec: 0 }));
  const all = rows.reduce((n, r) => n + r.max, 0);
  const [first, second] = rows;
  expect(relayFreeSlots(policy, rows)).toBe(all);
  expect(relayFreeSlots(policy, rows.map(r => r === first ? { ...r, coolingDownSec: 1 } : r))).toBe(all - first!.max);
  expect(relayFreeSlots(policy, rows, payer => payer === policy.backends[second!.backend]!.payer ? 0 : 1)).toBe(all - second!.max);
});

test('relay health counts failures and response time inside the window', () => {
  const at = (s: number) => new Date(s * 1000).toISOString();
  const line = (s: number, outcome: string, ms = 0) => JSON.stringify({ at: at(s), backend: 'agy', outcome, ms });
  expect(relayHealth([line(1, 'ok', 9), line(20, 'ok', 100), line(21, 'ok', 300), line(22, 'error'), line(23, 'refused'), 'broken'], 10_000))
    .toEqual({ turns: 4, failed: 1, refused: 1, p50Ms: 300, p90Ms: 300 });
});
