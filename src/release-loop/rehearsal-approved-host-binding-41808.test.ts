import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResourceFacts } from '../kit/resource-facts/index.js';
import { runRehearsalTick, validateRehearsalPodPoolOverride, type RehearsalDeps } from './rehearsal.js';
import type { ReleaseSchedule } from './release-schedule.js';
import { defaultRehearsalCloudHost, loadRehearsalPodPoolHostPolicy, resolveHardMidTargetHost, validateRehearsalPodPoolBinding } from './rehearsal-pod-pool-hosts.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('missing or incomplete host policy fails closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'rehearsal-policy-'));
  roots.push(root);
  const path = join(root, 'policy.yaml');
  expect(() => loadRehearsalPodPoolHostPolicy(path)).toThrow('rehearsal host policy unavailable');
  writeFileSync(path, 'schema: 1\npolicy_id: example\nrules: {}\n');
  expect(() => loadRehearsalPodPoolHostPolicy(path)).toThrow('invalid rehearsal host policy');
});

const fixtureHost = (host: string, paid: boolean, paidApproved: boolean) => ({
  host, roles: ['gate'], paid, paidApproved, hq: false,
  health: 'healthy', priority: 1, ncpu: 4, note: null, source: 'ledger',
});
const fixtureFacts = (...hosts: ReturnType<typeof fixtureHost>[]) => ({ hosts }) as unknown as ResourceFacts;

test('unapproved paid host is excluded from selection and explicit binding even on the allowlist', () => {
  const facts = fixtureFacts(fixtureHost('cloud-gate-alt', true, false), fixtureHost('local-gate', false, false));
  const opts = { facts, approvedHosts: ['cloud-gate-alt'] };
  expect(defaultRehearsalCloudHost(opts)).toBe('local-gate');
  expect(() => resolveHardMidTargetHost('cloud-gate-alt', opts)).toThrow('not an approved');
  expect(() => validateRehearsalPodPoolBinding('cloud-gate-alt', 'pool-cloud-gate-alt@cloud-gate-alt:12', opts)).toThrow('not an approved');
  expect(() => defaultRehearsalCloudHost({ facts: fixtureFacts(fixtureHost('cloud-gate-alt', true, false)) })).toThrow('requires at least one');
});

test('required context binding handles direct names and rejects mismatch or unverifiable names', () => {
  const facts = fixtureFacts(fixtureHost('cloud-gate-alt', true, true));
  expect(validateRehearsalPodPoolBinding('cloud-gate-alt', 'cloud-gate-alt@cloud-gate-alt:12', { facts }).remote).toBe('cloud-gate-alt');
  expect(validateRehearsalPodPoolBinding('cloud-gate-alt', 'pool-cloud-gate-alt@cloud-gate-alt:12', { facts }).remote).toBe('cloud-gate-alt');
  expect(() => validateRehearsalPodPoolBinding('cloud-gate-alt', 'other-context@cloud-gate-alt:12', { facts })).toThrow('does not match');
  expect(() => validateRehearsalPodPoolBinding('cloud-gate-alt', 'pool-@cloud-gate-alt:12', { facts })).toThrow('does not match');
});

test('unapproved hard-mid and rc-7h without paid host never invoke cloud adapter', async () => {
  for (const step of ['hard-mid', 'rc-7h'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'rehearsal-no-cloud-'));
    roots.push(root);
    const checkout = join(root, 'checkout');
    mkdirSync(checkout);
    const cut = '2026-10-10T13:00:00Z';
    const schedule = { version: '1.2.3', cutAt: cut, publishAt: '2026-10-10T15:30:00Z' } as ReleaseSchedule;
    const facts = fixtureFacts(fixtureHost('cloud-gate-alt', true, false), fixtureHost('local-gate', false, false));
    const calls: string[] = [];
    const deps: RehearsalDeps = {
      now: () => new Date(step === 'hard-mid' ? '2026-10-10T01:00:00Z' : '2026-10-10T06:00:00Z'),
      schedules: () => [schedule], hardIntervalHours: 12, resourceFacts: facts,
      git: args => ({ rc: 0, stdout: args[0] === 'rev-parse' ? 'a'.repeat(40) : '' }),
      leakCheck: () => ({ status: 0 }),
      realpathProbe: () => ({ outcome: 'skipped', reason: 'fixture', stages: [] }),
      notify: () => true,
      cloudVmAdapter: {
        async start(host) { calls.push(`start:${host}`); },
        async stop(host) { calls.push(`stop:${host}`); },
        async status(host) { calls.push(`status:${host}`); return { host, state: 'running' }; },
      },
    };
    const result = await runRehearsalTick({ ledgerRoot: root, checkout, apply: true, shards: 12,
      ...(step === 'hard-mid' ? { remote: 'cloud-gate-alt' } : {}) }, deps);
    const stamp = result.stamps?.find(row => row.step === step);
    expect(stamp?.outcome).toBe('error');
    expect(stamp?.summary).toContain(step === 'hard-mid' ? 'not an approved' : 'requires an approved paid cloud gate host');
    expect(calls).toEqual([]);
  }
});

for (const host of ['gate-alpha', 'gate-beta']) {
  test(`hard-mid binds the selected approved host ${host}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'rehearsal-binding-'));
    roots.push(root);
    const checkout = join(root, 'checkout');
    mkdirSync(checkout);
    const cut = '2026-10-10T13:00:00Z';
    const schedule = { version: '1.2.3', cutAt: cut, publishAt: '2026-10-10T15:30:00Z' } as ReleaseSchedule;
    const facts = { hosts: [{ host, roles: ['gate'], paid: true, paidApproved: true, hq: false,
      health: 'healthy', priority: 1, ncpu: 4, note: null, source: 'ledger' }] } as unknown as ResourceFacts;
    const calls: string[] = [];
    const pool = `pool-${host}@${host}:12`;
    validateRehearsalPodPoolOverride(host, pool, { facts });
    const deps: RehearsalDeps = {
      now: () => new Date('2026-10-10T01:00:00Z'), schedules: () => [schedule], hardIntervalHours: 12,
      resourceFacts: facts,
      git: args => ({ rc: 0, stdout: args[0] === 'rev-parse' ? 'a'.repeat(40) : '' }),
      leakCheck: () => ({ status: 0 }),
      realpathProbe: () => ({ outcome: 'skipped', reason: 'fixture', stages: [] }),
      notify: () => true,
      cloudVmAdapter: {
        async start(selected) { calls.push(`start:${selected}`); },
        async stop(selected) { calls.push(`stop:${selected}`); },
        async status(selected) { calls.push(`status:${selected}`); return { host: selected, state: 'running' }; },
      },
      hardGate: async (_version, _checkout, sha, _root, _runId, remote, selectedPool) => {
        calls.push(`gate:${remote}:${selectedPool}`);
        return { outcome: 'ok', commit: sha, executor: 'pod', introduced: [], preexisting: 0, receiptRecord: { available: true } };
      },
    };
    const result = await runRehearsalTick({ ledgerRoot: root, checkout, apply: true, remote: host, podPool: pool }, deps);
    expect(result.stamps?.[0]?.selection?.remote).toBe(host);
    expect(calls).toEqual([`start:${host}`, `status:${host}`, `gate:${host}:${pool}`]);
  });
}
