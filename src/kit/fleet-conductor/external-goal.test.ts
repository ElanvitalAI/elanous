// ELAN-CODE-BODY-PLACEMENT — a code Elan's organ on a host with no slot rides the conductor ledger (12-06 dev-mission rehearsal:
// «no organ capacity on world host (cpu: 0 slots)» on the HQ).
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withObservedPlaces } from '../../loop-agent/v5/elan-cli';
import { loadFleetConductorPolicy, nodePlace, type ConductorPorts } from './graph-nodes.js';
import { conductorOverflowFleet, elanGoalId, goalOutcome, withConductorLock } from './external-goal';

const dir = mkdtempSync(join(tmpdir(), 'conductor-overflow-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const now = new Date('2026-12-06T12:00:00Z');
const ledger = () => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, { status: string; priority: string; goal: string; why: string; pr?: number; host?: string }> };

test('spawn writes one P0 verified goal row the conductor places · collect follows it to done with its PR · stop fails a queued row', async () => {
  // 출처: 내부 문서 `ELAN-STAGE-UX` §9 — the conductor's lock rule (stale_min) as a literal of this test
  const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now, runId: 'elan-test' });
  const r = await fleet.spawn({ target: 'child-harness', goal: 'booth-glb-place\nimplement GLB placement', owner: 'elan-dev-mission-1', params: { elan: 'elan-dev-mission-1' } } as never);
  expect(r).toMatchObject({ ok: true, driver: 'conductor' });
  const id = elanGoalId('elan-dev-mission-1', 'booth-glb-place');
  expect(id).toBe('ELAN-ELAN-DEV-MISSION-1-BOOTH-GLB-PLACE');
  expect(ledger().goals[id]).toMatchObject({ status: 'verified', priority: 'P0', goal: 'booth-glb-place\nimplement GLB placement' });
  const launched: string[] = [];
  const ports = { hosts: () => ['worker'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
    accountPin: () => ({ account: null, why: 'test' }), launch: (_host: string, _batch: string, goals: Array<{ id: string }>) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
  expect(nodePlace({ dir, now, runId: 'conductor-test', policy: loadFleetConductorPolicy(), ports }).outcome).toBe('placed');
  expect(launched).toEqual([id]);
  const wid = (r as { workerId: string }).workerId;
  expect(await fleet.collect(wid)).toMatchObject({ final: false, state: 'working' });
  // the conductor's harvest marks it done with the PR (what nodeHarvest writes)
  const l = ledger(); l.goals[id]!.status = 'done'; l.goals[id]!.pr = 43200; l.goals[id]!.host = 'minim5'; writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  expect(await fleet.collect(wid)).toMatchObject({ final: true, state: 'done', result: { ok: true, outputPr: '43200' } });
  // a second unit, stopped while still queued, is failed with the Elan's reason
  const r2 = await fleet.spawn({ target: 'child-harness', goal: 'booth-lang-ko', owner: 'e', params: { elan: 'e' } } as never);
  expect(await fleet.stop((r2 as { workerId: string }).workerId, 'cancelled')).toMatchObject({ ok: true, detail: 'stopped' });
  expect(ledger().goals[elanGoalId('e', 'booth-lang-ko')]).toMatchObject({ status: 'failed', why: 'stopped by its Elan: cancelled' });
});

test('a live conductor run holding the ledger = busy (the Elan retries) · a stale lock is taken over', () => {
  writeFileSync(join(dir, 'conductor.lock'), JSON.stringify({ run: 'conductor-run', at: new Date(now.getTime() - 5 * 60_000).toISOString() }));
  expect(withConductorLock(dir, 'elan-test', now, 30, () => 1)).toEqual({ ok: false, busy: 'conductor run conductor-run holds the ledger' });
  writeFileSync(join(dir, 'conductor.lock'), JSON.stringify({ run: 'conductor-run', at: new Date(now.getTime() - 45 * 60_000).toISOString() }));
  expect(withConductorLock(dir, 'elan-test', now, 30, () => 2)).toEqual({ ok: true, value: 2 });
});

test('goalOutcome: placed is still running · carded/failed carry the conductor\'s why', () => {
  expect(goalOutcome({ status: 'placed', host: 'minim5' })).toEqual({ final: false });
  expect(goalOutcome({ status: 'carded', cls: 'infra-persistent', why: 'infra failures 3×' })).toMatchObject({ final: true, ok: false, summary: 'conductor carded (infra-persistent): infra failures 3×' });
});

test('a code Elan\'s world names the gate the guide declares and the land train this universe runs (no hint)', () => {
  const root = join(dir, 'universe'); mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
  const base = { locations: { repo: '/repo' }, workdir: { gate: { value: { tool: 'pregate', hosts: ['minim5'], mode: 'light' }, source: 'world-guide v1 (federation)' } } } as never;
  expect((withObservedPlaces(root, base) as { locations: Record<string, string> }).locations).toEqual({ repo: '/repo', gate: 'pregate@minim5' });
  writeFileSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), '');
  expect((withObservedPlaces(root, base) as { locations: Record<string, string> }).locations.train).toBe(join(root, 'land-graph', 'train', 'hq-lane.queue'));
});

test('overflow goals respect measured one-slot capacity', async () => {
  const root = mkdtempSync(join(tmpdir(), 'overflow-slots-'));
  try {
    const fleet = conductorOverflowFleet({ dir: root, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', now: () => now, runId: 'overflow' });
    await fleet.spawn({ target: 'child-harness', goal: 'first', owner: 'e', params: { elan: 'e' } } as never);
    await fleet.spawn({ target: 'child-harness', goal: 'second', owner: 'e', params: { elan: 'e' } } as never);
    const launched: number[] = [];
    const ports = { hosts: () => ['worker'], batchHost: () => ({ hostname: 'worker', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }), accountPin: () => ({ account: null, why: '' }), launch: (_h: string, _b: string, goals: unknown[]) => { launched.push(goals.length); return { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
    expect(nodePlace({ dir: root, now, runId: 'test', policy: loadFleetConductorPolicy(), ports }).outcome).toBe('placed');
    expect(launched).toEqual([1]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
