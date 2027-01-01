import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, submit } from '../../../kit/gate-desk/index.js';
import { jobKindsPath, liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { usernsEvidence } from './sim-isolation-capability-routing.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { hostRegistryPolicyPath, loadHostTagSchema, tagError } from '../../../kit/resource-facts/host-tags.js';

test('shipped host-registry.yaml and job-kinds.yaml agree on both simulation capabilities', () => {
  expect(hostRegistryPolicyPath()).toEndWith('graphs/policies/host-registry.yaml');
  expect(jobKindsPath()).toEndWith('graphs/policies/job-kinds.yaml');
  const schema = loadHostTagSchema();
  const kinds = loadJobKinds();
  for (const id of ['sim-scene', 'e4-evidence']) {
    const kind = kinds.kinds.get(id)!;
    expect(kind.requiredHostTag).toBe('capability:userns');
    expect(kind.excludedHostTag).toBe('capability:no-userns');
    expect(tagError(kind.requiredHostTag!, schema)).toBeNull();
    expect(tagError(kind.excludedHostTag!, schema)).toBeNull();
    expect(kind.infraRequeue).toBe(true);
  }
  expect(kinds.kinds.get('pr-facts')!.requiredHostTag).toBeUndefined();
});

test('host registry policy accepts both namespace capability facts', () => {
  const schema = loadHostTagSchema();
  expect(tagError('capability:userns', schema)).toBeNull();
  expect(tagError('capability:no-userns', schema)).toBeNull();
  expect(tagError('capability:unknown', schema)).not.toBeNull();
});

test('sim-scene waits without spending attempts on a host without userns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-routing-'));
  try {
    const kinds = loadJobKinds();
    const store = fileDeskStore(dir, () => 0);
    const before = submit(store, kinds, { kind: 'sim-scene', by: 'sim', params: { world: 'graph', scene: 'sim', pr: '1', head: 'sim' } }, 0).job;
    const report = dispatchOnce(store, kinds, { nowMs: 1, runnerHost: DEFAULT_HOSTS[1]!.host, alive: () => true, kill: () => {}, launch: () => process.pid,
      room: () => [{ host: DEFAULT_HOSTS[0]!.host, free: 1, tags: ['capability:no-userns'] }] });
    expect(report.launched).toEqual([]);
    expect(store.list()[0]?.status).toBe('queued');
    expect(store.list()[0]?.attempt).toBe(before.attempt);
    expect(store.list()[0]?.infraAttempts).toBe(before.infraAttempts);
    const conflicting = dispatchOnce(store, kinds, { nowMs: 1, runnerHost: DEFAULT_HOSTS[1]!.host, alive: () => true, kill: () => {}, launch: () => process.pid,
      room: () => [{ host: DEFAULT_HOSTS[0]!.host, free: 1, tags: ['capability:userns', 'capability:no-userns'] }] });
    expect(conflicting.launched).toEqual([]);
    expect(store.list()[0]?.attempt).toBe(before.attempt);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('an infrastructure failure on a capable host retains the existing retry behavior', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-routing-infra-'));
  try {
    const kinds = loadJobKinds();
    const store = fileDeskStore(dir, () => 0);
    const job = submit(store, kinds, { kind: 'sim-scene', by: 'sim', params: { world: 'graph', scene: 'sim', pr: '1', head: 'sim' } }, 0).job;
    const deps = { nowMs: 1, runnerHost: DEFAULT_HOSTS[1]!.host, alive: () => true, kill: () => {}, launch: () => process.pid,
      room: () => [{ host: DEFAULT_HOSTS[0]!.host, free: 1, tags: ['capability:userns'] }] };
    expect(dispatchOnce(store, kinds, deps).launched).toHaveLength(1);
    finish(store, job.key, job.attempt, { rc: null, failed: true, why: 'infra transport failure' }, 2);
    const report = dispatchOnce(store, kinds, { ...deps, nowMs: 3 });
    expect(report.infraRequeued).toHaveLength(1);
    expect(store.read(job.key)?.infraAttempts).toBe(1);
    expect(store.read(job.key)?.attempt).toBe(job.attempt + 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const kind of ['sim-scene', 'e4-evidence', 'pr-facts']) test(
  kind === 'sim-scene' ? 'shipped policies route live jobs using registry facts without consuming waiting attempts'
    : `shipped policies route live jobs using registry facts without consuming waiting attempts (${kind})`, () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-routing-live-'));
  const keys = ['RESOURCE_FACTS_POLICY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_PHASE_OFF', 'ELANOUS_STATE_DIR'] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.RESOURCE_FACTS_POLICY = join(root, 'facts.json');
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'ledger.jsonl');
    process.env.ELANOUS_PHASE_OFF = '1';
    process.env.ELANOUS_STATE_DIR = root;
    writeFileSync(process.env.RESOURCE_FACTS_POLICY, '{}');
    const [unsupported, supported] = DEFAULT_HOSTS.filter((h) => h.roles.includes('test')).map((h) => h.host);
    const schema = loadHostTagSchema();
    const kinds = loadJobKinds();
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    for (const tag of ['capability:userns', 'capability:no-userns']) expect(tagError(tag, schema)).toBeNull();
    recordWorldEvents([unsupported!, supported!].map((host) => ({ event: 'world-actor' as const, at: new Date().toISOString(), by: 'loop:heal/readiness', actor: {
      id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host, owner: 'RES',
      meta: { roles: ['test'], health: 'healthy', registryHealth: 'ready', ...usernsEvidence(host === supported) },
    } })), process.env.RESOURCE_FACTS_LEDGER);
    resetResourceFactsCache();
    {
      const state = join(root, kind);
      const store = liveDeskStore(state);
      const params: Record<string, string> = kind === 'sim-scene' ? { world: 'graph', scene: 'SIM-ISOLATION-CAPABILITY-ROUTING', pr: '1', head }
        : kind === 'e4-evidence' ? { cell: 'SIM', build: 'example' }
          : { pr: '1', head: 'example', old: 'example', policy: 'example' };
      const job = submit(store, kinds, { kind, by: 'SIM', params }, Date.now()).job;
      const dispatch = (hosts: string[]) => liveDispatch(state, Date.now(), {
        room: lane => lane === 'test-run' ? hosts.map((host) => ({ host, free: 1 })) : [], launch: () => process.pid,
      });
      const first = dispatch([unsupported!]);
      if (kind === 'pr-facts') {
        expect(first.launched.map((row) => row.host)).toEqual([unsupported]);
      } else {
        expect(first.launched).toEqual([]);
        expect(dispatch([unsupported!]).launched).toEqual([]);
        const empty = dispatch([]);
        expect(empty.launched).toEqual([]);
        if (kind === 'e4-evidence') {
          expect(empty.capabilityWaiting).toBeUndefined();
          expect(empty.waiting).toEqual([{ key: job.key, kind, lane: 'test-run', why: 'no room hosts, minim5 seats unread, msb1 seats unread' }]);
        } else expect(empty.capabilityWaiting?.[0]?.why).toContain('capability:userns');
        const missing = dispatch([DEFAULT_HOSTS.find((host) => host.host !== unsupported && host.host !== supported)!.host]);
        expect(missing.launched).toEqual([]);
        if (kind === 'e4-evidence') {
          expect(missing.capabilityWaiting).toBeUndefined();
          expect(missing.stalled?.['test-run']?.why).toContain('registry-miss');
        } else expect(missing.capabilityWaiting?.[0]?.why).toContain('capability:userns');
        expect(store.read(job.key)).toMatchObject({ status: 'queued', attempt: job.attempt });
        expect(store.read(job.key)?.infraAttempts).toBe(job.infraAttempts);
        expect(first.capabilityWaiting?.[0]?.why).toContain('capability:userns');
        expect(dispatch([unsupported!, supported!]).launched.map((row) => row.host)).toEqual([supported]);
      }
    }
  } finally {
    for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const seed of [1, 2, 3]) test(seed === 1 ? 'registered scene runs through both engines' : `registered scene runs through both engines (seed ${seed})`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-routing-scene-'));
  try {
    {
      const output = await runSimWorldPackInProcess({ world: 'graph', packRoot: SIM_WORLD_PACK_ROOT,
        only: 'SIM-ISOLATION-CAPABILITY-ROUTING', seed, engine: 'both',
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/graph/sim-isolation-capability-routing.json'), expectBaseFile: null, runDir: join(dir, String(seed)) });
      expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
