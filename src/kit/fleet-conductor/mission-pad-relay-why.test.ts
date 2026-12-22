// SIM — RELAY-REFUSAL-SAYS-WHY: «no relay» names the missing fact. 12-22 13:03 eight placements all read «CLI lacks HQ relay support» on a
// host that supported it; nobody had checked it (not a spot) and it held no token.
import { expect, test } from 'bun:test';
import { healMeasurements } from '../host-readiness/capability.js';
import type { HostFact } from '../resource-facts/types.js';
import { missionPad } from './mission-pad.js';

const now = Date.now();
const fact = (relay: boolean, over: Partial<HostFact> = {}, at = new Date(now).toISOString()): HostFact => {
  const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
    passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'impl_role', 'worker_identity', 'root_disk', 'root_scratch', 'data_disk', 'repo_fresh', 'pty_spawn', 'brain_login', 'brain:codex', ...(relay ? ['relay_status'] : [])] };
  return { host: 'h', roles: ['hand'], paid: true, paidApproved: true, preemptible: true, hq: false, health: 'healthy', priority: 0, ncpu: 16, load1: 0,
    loadAt: at, memAvailGb: 30, diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null), ...over } as HostFact;
};
const pad = (f: HostFact, token?: boolean) => missionPad(f, true, 'http://relay', now, true, token === undefined ? undefined : () => token);

test('relay ready → open', () => { expect(pad(fact(true))).toMatchObject({ door: 'relay' }); });
test('checked and failed: no token and a live token read differently', () => {
  expect(pad(fact(false), false)).toEqual({ door: 'none', why: 'HQ relay status check failed on this host · it holds no live relay token lease' });
  expect(pad(fact(false), true).why).toBe('HQ relay status check failed on this host · its relay token lease is live');
});
test('a host that is not a spot was never asked', () => {
  expect(pad(fact(false, { tags: ['billing:fixed'] } as Partial<HostFact>), false).why).toBe('HQ relay is checked on spot hosts only, and this host is not one · it holds no live relay token lease');
});
test('never measured is not «failed»', () => {
  const f = fact(false); const { relay_status: _gone, ...rest } = f.capability as Record<string, unknown>;
  expect(pad({ ...f, capability: rest } as HostFact).why).toBe('HQ relay check on this host is missing or stale');
});
