import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { runIdleCapacity } from '../../../kit/res-organs/idle-capacity.js';
import { idleFixture } from './guardian-idle-while-queued.js';
import { liveScaleTick, liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { planScale, type ResponseRow } from '../../../kit/gate-desk/capacity.js';
import { loadCapacityPolicy } from '../../../kit/gate-desk/live.js';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './guardian-idle-while-queued.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-idle-'));
  try {
    const r = await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(r).toMatchObject({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('desk snapshot retains binding evidence and never scales while usable room remains', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-desk-'));
  try {
    const now = Date.UTC(2026, 11, 21); const kinds = loadJobKinds(); const store = liveDeskStore(root);
    for (let n = 0; n < 20; n++) submit(store, kinds, { kind: 'sim-scene', by: 'SIM', params: { world: 'synthetic', scene: `scene-${n}`, pr: String(n + 1), head: 'a'.repeat(40) } }, now);
    const boundary = { room: () => [{ host: 'synthetic-idle', free: 15, tags: ['capability:userns'] }], laneCap: () => 100 };
    liveScaleTick(root, { nowMs: now + 400 * 60_000 }, boundary);
    const r = liveScaleTick(root, { nowMs: now + 438 * 60_000 }, boundary);
    expect(r.lanes.find(l => l.jobKind === 'sim-scene')).toMatchObject({ hostRoom: 15, capRoom: 100, room: 15, queued: 20 });
    expect(r.requested).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live placement consumes the expiring weight and keeps idle eligible peers first', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-placement-'));
  try {
    const input = idleFixture(); const now = Date.parse(input.desk!.at);
    runIdleCapacity(root, new Date(now), { post: () => 1, reprobe: () => true }, input);
    const readiness = { verdict: 'ready' as const, at: new Date(now).toISOString(), failed: [], repoLagH: 0,
      passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn'] };
    const facts = input.hosts.map(h => ({ ...h, roles: ['hand'] as const, load1: 4, ncpu: 32, memAvailGb: 256, diskFreeMb: 65536,
      readiness, capability: healMeasurements(readiness, null) }));
    const place = gatePlacement(now, { event() {} }, root, { slots: null, facts });
    expect(place({ purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: facts.map(h => ({ host: h.host })) })).toEqual(['synthetic-idle', 'synthetic-busy']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('confirmed urgent pregate reaches guardian; after a refusal existing room is used unless more is missing than it holds', () => {
  const now = Date.UTC(2026, 11, 21); const at = new Date(now - 60 * 60_000).toISOString();
  const jobs: Job[] = Array.from({ length: 31 }, (_, n) => ({ schema: 1, key: String(n), kind: 'pregate-light', by: 'SIM', params: {}, status: 'queued', attempt: 0, submittedAt: at, queuedAt: at, updatedAt: at }));
  const input = { jobs, kinds: loadJobKinds(), policy: loadCapacityPolicy(), room: { pregate: 5 }, nowMs: now,
    state: { lanes: { pregate: { overSince: now - 60_000, emptySince: null } } } };
  const first = planScale({ ...input, rows: [] });
  expect(first.requests).toHaveLength(1);
  const request = first.requests[0]!;
  const refused: ResponseRow = { v: 1, id: 'synthetic-refusal', at: new Date(now).toISOString(), by: 'GUARDIAN', why: 'catalog-empty',
    type: 'response', requestId: request.id, requestKind: 'scale-up', lane: 'pregate', decision: 'refused', grantedSlots: 0, hosts: [], leaseIds: [], costEstKrw: 0 };
  const later = { ...input, nowMs: now + (input.policy.cooldownMin + 1) * 60_000, state: first.state };
  // five free slots take half of ten jobs: the room is used, no host is asked for
  const retry = planScale({ ...later, jobs: jobs.slice(0, 10), rows: [request, refused] });
  expect(retry.requests).toEqual([]);
  expect(retry.lanes.find(l => l.lane === 'pregate' && !l.jobKind)?.action).toBe('over · dispatcher underfill with usable room');
  // DESK-ASK-WHEN-SHORT: more is missing than the room holds — hosts are short, so the ask is repeated once per cooldown
  expect(planScale({ ...later, rows: [request, refused] }).requests).toMatchObject([{ kind: 'scale-up', lane: 'pregate', reason: { room: 5 } }]);
  expect(planScale({ ...later, nowMs: now + (input.policy.cooldownMin - 1) * 60_000, rows: [request, refused] }).requests).toEqual([]);
  expect(planScale({ ...later, room: { pregate: 0 }, rows: [request, refused] }).requests).toHaveLength(1);
});
