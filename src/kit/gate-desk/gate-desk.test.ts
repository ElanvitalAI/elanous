// GATE-DESK kit — the shipped kinds parse, a malformed pack throws, the launchKey depends only on the dedupe params, and the
// e4 room is narrowed to the nexus host registry (the evidence door's test hosts).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, launchKey, parseJobKinds, submit } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));

test('shipped kinds: e4-evidence and sim-scene with their dedupe fields', () => {
  expect([...kinds.kinds.keys()]).toEqual(['e4-evidence', 'sim-scene', 'phase-dryrun']);
  expect([...kinds.kinds.values()].map((k) => `${k.id}:${k.wired}`)).toEqual(['e4-evidence:true', 'sim-scene:true', 'phase-dryrun:false']);
  expect(kinds.kinds.get('e4-evidence')!.dedupe).toEqual(['cell', 'build']);
  expect(kinds.kinds.get('e4-evidence')!.hostRegistry).toBe(true);
  expect(kinds.kinds.get('sim-scene')!.hostRegistry).toBe(false);
});

test('a declared seat (wired: false) refuses submit with the reason', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  expect(() => submit(fileDeskStore(dir, () => 0), kinds, { kind: 'phase-dryrun', by: 'COS', params: { plan: 'p1', build: 'abc' } }, 0)).toThrow('not wired yet');
});

test('a malformed pack throws (no silent default)', () => {
  expect(() => parseJobKinds('version: 2\nkinds: {}\n')).toThrow('version 1');
  expect(() => parseJobKinds('version: 1\nkinds:\n  x: { dedupe: [], lane: tsc }\n')).toThrow('x.dedupe');
});

test('launchKey: only the dedupe params count · a missing one throws', () => {
  const k = kinds.kinds.get('e4-evidence')!;
  const a = launchKey(k, { cell: 'C-1', build: 'abc', version: '0.4.3' });
  expect(a).toBe(launchKey(k, { cell: 'C-1', build: 'abc', version: '0.4.4' }));
  expect(a).not.toBe(launchKey(k, { cell: 'C-1', build: 'abd', version: '0.4.3' }));
  expect(a.startsWith('e4-evidence-')).toBe(true);
  expect(() => launchKey(k, { cell: 'C-1' })).toThrow('param build is required');
});

test('e4-evidence lands only on a registry host; sim-scene may use any room host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: 'C-1', build: 'abc', version: '0.4.3' } }, 0);
  submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'w', scene: 's', pr: '1', head: 'h' } }, 0);
  const r = dispatchOnce(store, kinds, { nowMs: 1, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
    room: () => [{ host: 'vm1', free: 1 }, { host: 'vm3', free: 1 }], registryHosts: () => new Set(['vm3']) });
  expect(r.launched.map((l) => `${l.kind}@${l.host}`).sort()).toEqual(['e4-evidence@vm3', 'sim-scene@vm1']);
});

test('2b capacity: the shipped hysteresis numbers (GATE-INTAKE §6) and a missing block throws', () => {
  const { parseCapacityPolicy } = require('./capacity.js') as typeof import('./capacity.js');
  const p = parseCapacityPolicy(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
  expect([p.scaleUpAfterMin, p.scaleDownIdleMin, p.minLeaseMin, p.cooldownMin, p.stepMaxSlots]).toEqual([3, 20, 30, 10, 4]);
  expect(p.flap).toEqual({ failsMax: 2, windowMin: 60, cooldownMin: 30 });
  expect(() => parseCapacityPolicy('version: 1\nkinds: {}\n')).toThrow('capacity: block required');
});

test('2b capacity: a request no one answers expires; an unsigned plan refuses (room only)', () => {
  const { decideCapacity, parseCapacityPolicy } = require('./capacity.js') as typeof import('./capacity.js');
  const p = parseCapacityPolicy(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
  const reason = { queued: 9, oldestAgeMin: 4, estMin: 5, targetMin: 15, running: 0, room: 0, needSlots: 3 };
  const req = (id: string, at: string, exp: string) => ({ v: 1 as const, id, type: 'request' as const, at, by: 'GATE-DESK', why: 'w', kind: 'scale-up' as const, lane: 'test-run', slots: 3, reason, ttlMin: 10, expiresAt: exp });
  const ports = { requestLease: () => { throw new Error('must not lease'); }, releaseLease: () => {}, card: () => 'c' };
  const d = decideCapacity({ rows: [req('r1', '2026-12-01T22:00:00.000Z', '2026-12-01T22:10:00.000Z'), req('r2', '2026-12-01T22:11:00.000Z', '2026-12-01T22:21:00.000Z')], policy: p,
    nowMs: Date.UTC(2026, 11, 1, 22, 12), candidates: [{ host: 'vm3', lanes: ['test-run'], ratePerHourUsd: 1 }], leases: [], failures: [], spend: { estKrw: 0, capKrw: 3000000, usdKrw: 1400 }, planCapSlots: null }, ports);
  expect(d.responses.map((r) => `${r.requestId} ${r.decision}`)).toEqual(['r1 expired', 'r2 refused']);
  expect(d.responses[1]!.why).toContain('서명된 자원 계획 없음');
});
