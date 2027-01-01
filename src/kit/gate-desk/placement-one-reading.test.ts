// A pass of the desk judges its servers by one reading: a server measured while the pass runs is a measured one, and the split between the landing
// checks and the others does not change between the room list and the placement (12-29: every waiting check was refused at such a server).
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healMeasurements } from '../host-readiness/capability.js';
import { resetOpsValuesMemo, setOpsValue } from '../ops-values/live.js';
import { barredGateHostSet, withPoolSplits, type PoolHostCandidate, type PoolSplits } from '../resource-facts/check-pool.js';
import { gatePlacement, routeSkipReason } from './placement.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); resetOpsValuesMemo(); });

test('a server measured while the pass runs is taken, one measured ahead of the clock is not', () => {
  const now = Date.now(), iso = (ms: number) => new Date(now + ms).toISOString();
  const fact = (host: string, measured: number) => {
    const readiness = { verdict: 'ready' as const, at: iso(measured), failed: [], repoLagH: 0,
      passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn'] };
    return { host, roles: ['hand'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 0, ncpu: 32, loadAt: iso(0), load1: 0, memAvailGb: 256,
      diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements({ ...readiness, at: iso(0) }, null) };
  };
  const facts = [fact('before', -5_000), fact('meanwhile', 5_000), fact('ahead', 600_000)], rows: Array<Record<string, unknown>> = [];
  const place = gatePlacement(now, { event(r) { rows.push(r); } }, undefined, { slots: null, facts: facts as never }, undefined, performance.now() - 20_000);
  expect(place({ purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: facts.map(f => ({ host: f.host })) }).sort()).toEqual(['before', 'meanwhile']);
  expect((rows[0]!.skipped as Record<string, string>).ahead).toBe('readiness time lies ahead');
});

test('one split of the check servers per pass, and its own word for a server that is kept', async () => {
  const root = mkdtempSync(join(tmpdir(), 'one-split-')); roots.push(root); mkdirSync(join(root, 'gate-desk'));
  const set = await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 100, by: 'OP', why: 'synthetic' }, { stateRoot: root });
  if (!set.ok) throw new Error(set.error);
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  const hosts = names.map((host, priority): PoolHostCandidate => ({ host, roles: ['gate'], priority, health: 'healthy', hq: false, paid: false, paidApproved: true, state: 'active' }));
  const count = (busy: string) => writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({ lanes: [
    { lane: 'cheap-check', queued: 0, running: 1, capRoom: names.length, hosts: Object.fromEntries(names.map(h => [h, { running: Number(h === busy), free: 3 }])) },
    { lane: 'pregate', queued: 50, running: 0, hosts: {} } ] }));
  const kept = () => [...barredGateHostSet(hosts, { stateRoot: root })].sort();
  const pass: PoolSplits = new Map();
  count('a'); const first = withPoolSplits(pass, kept);
  count('f'); const later = kept();
  expect(first).toContain('a'); expect(later).toContain('f'); expect(later).not.toEqual(first);
  expect(withPoolSplits(pass, kept)).toEqual(first);
  expect([routeSkipReason('moved to cheap-check pool'), routeSkipReason('short of room: disk 91 %'), routeSkipReason('no role pregate'), routeSkipReason('readiness row missing')])
    .toEqual(['moved to cheap-check pool', 'short of room', 'tag-mismatch', 'not-ready']);
});
