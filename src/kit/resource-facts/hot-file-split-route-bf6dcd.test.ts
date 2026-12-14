import { test, expect } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/hot-file-split-route-bf6dcd.js';
import { resolveFacts } from './facts.js';
import { pulseProbeHosts, sanitizeHosts, reachableForSweep, bootPushBlocks, repoMissingQuarantine, newWorkHold } from './route.js';

test('routing responsibilities live in separate modules and retain their public behavior', () => {
  expect(existsSync(new URL('./sweep-hosts.ts', import.meta.url))).toBe(true);
  expect(existsSync(new URL('./boot-quarantine.ts', import.meta.url))).toBe(true);
  const route = readFileSync(new URL('./route.ts', import.meta.url), 'utf8');
  expect(route).not.toContain('function pulseProbeHosts(');
  expect(route).not.toContain('function bootPushBlocks(');
  const hosts = [
    { host: 'worker', paid: false, paidApproved: false, health: 'unhealthy' as const, hq: false },
    { host: 'vm', paid: true, paidApproved: true, health: 'healthy' as const, hq: false },
    { host: 'hq', paid: false, paidApproved: false, health: 'healthy' as const, hq: true },
  ];
  expect(pulseProbeHosts(hosts)).toEqual(['worker', 'vm']);
  expect(sanitizeHosts(hosts)).toEqual(['worker', 'vm', 'hq']);   // CLEANUP-SCOPE-FC-AND-UNREGISTERED: paid VMs are swept too
  expect(reachableForSweep(['worker', 'vm'], [{ host: 'worker', reachable: false }])).toEqual({ hosts: ['vm'], skipped: ['worker'] });
  expect(bootPushBlocks({ host: 'spot-test', preemptible: true, bootPush: 'missing' })).toBe('repository does not exist');
  expect(bootPushBlocks({ host: 'worker', preemptible: false, bootPush: 'missing' })).toBeNull();
  expect(repoMissingQuarantine(2)).toEqual({ state: 'off', replace: true });
  expect(repoMissingQuarantine(1)).toBeNull();
});

test('supervisors scenario exercises the public route entry points', async () => {
  expect(await simWorldScenarios[0].run({ recorder: { event: () => {} } } as never)).toEqual({ ok: true });
});

test('new work honors active reservations before a host registers', () => {
  const facts = resolveFacts({
    actors: [], policy: null, ledger: null,
    now: new Date('2026-12-13T12:00:00Z'),
    reservations: [{ host: 'spot-held', reason: 'capture', device: 'capture', startsAt: Date.parse('2026-12-13T00:00:00Z'), expiresAt: null }],
  });
  expect(newWorkHold('runner@SPOT-HELD', facts)).toBe('reserved (reservation: capture (capture))');
  expect(newWorkHold('spot-ready', facts)).toBeNull();
});
