import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { resourceFacts, type HostFact, type ResourceFacts } from '../kit/resource-facts/index.js';
import { writeGateVerdictRecord } from '../../scripts/release-loop/gate-node.js';
import { HARD_REHEARSAL_POD_SHARDS, hardRehearsalGateVersion } from '../../scripts/release-loop/gate-radius-live.js';
import { appendGateShardLedgerBatch, gateShardLedgerPath, type GateShardLedgerRow } from './gate-shard-ledger.js';
import { gateShardsPath, writeGateShards } from './gate-shards.js';
import type { CloudVmAdapter } from './cloud-vm-adapter.js';
import type { ReleaseSchedule } from './release-schedule.js';
import { runRehearsalTick, validateRehearsalPodPoolOverride, type RehearsalDeps, type StepId } from './rehearsal.js';
import {
  defaultRehearsalCloudHost,
  loadRehearsalPodPoolHostPolicy,
  registeredRehearsalGateHosts,
  resolveHardMidTargetHost,
  validateRehearsalPodPoolBinding,
} from './rehearsal-pod-pool-hosts.js';

const roots: string[] = [];
afterEach(() => {
  resetElanousConfigDir();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeHostFact(overrides: Partial<HostFact> & { host: string }): HostFact {
  return {
    roles: ['test', 'gate', 'burst'],
    paid: true,
    paidApproved: true,
    hq: false,
    health: 'healthy',
    priority: 10,
    ncpu: 16,
    note: null,
    source: 'ledger',
    ...overrides,
  };
}

function syntheticFacts(): ResourceFacts {
  const base = resourceFacts();
  return {
    ...base,
    hosts: [
      makeHostFact({ host: 'local-gate-alpha', roles: ['test', 'gate'], paid: false, priority: 1 }),
      makeHostFact({ host: 'cloud-gate-primary', roles: ['test', 'gate', 'burst'], paid: true, priority: 10 }),
      makeHostFact({ host: 'cloud-gate-alt', roles: ['test', 'gate', 'burst'], paid: true, priority: 11 }),
      makeHostFact({ host: 'hq-control-node', roles: ['hand', 'gate'], paid: false, hq: true, priority: 2 }),
    ],
  };
}

const CUT_TIME = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
const SCHEDULE = {
  version: '0.4.12',
  cutAt: CUT_TIME,
  publishAt: new Date(Date.parse(CUT_TIME) + 150 * 60_000).toISOString(),
} as ReleaseSchedule;
const atBeforeCut = (minutes: number): Date => new Date(Date.parse(CUT_TIME) - minutes * 60_000);

function readStamp(root: string, step: StepId) {
  return JSON.parse(readFileSync(join(root, 'release', SCHEDULE.version, 'rehearsal', `${step}.json`), 'utf8'));
}

async function runAltHostHardRehearsalFixture(options: {
  step: 'hard-mid' | 'hard-5h';
  remote?: string;
  podPool?: string;
  identityUnavailable?: boolean;
}) {
  const root = mkdtempSync(join(tmpdir(), 'rehearsal-alt-host-'));
  roots.push(root);
  const checkout = join(root, 'checkout');
  mkdirSync(checkout, { recursive: true });
  mkdirSync(join(root, 'release', SCHEDULE.version, 'rehearsal'), { recursive: true });
  mkdirSync(join(root, 'release', '0.4.11'), { recursive: true });
  writeFileSync(
    join(root, 'release', '0.4.11', 'release.json'),
    JSON.stringify({ version: '0.4.11', publishedAt: new Date(Date.now() - 48 * 60 * 60_000).toISOString() }),
  );
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({ release: { loop: { gatePodPool: 'pool-local-gate-alpha@local-gate-alpha:20' } } }),
  );
  if (options.step === 'hard-5h') {
    writeFileSync(
      join(root, 'release', SCHEDULE.version, 'rehearsal', 'hard-mid.json'),
      JSON.stringify({
        version: SCHEDULE.version,
        step: 'hard-mid',
        cutAt: CUT_TIME,
        outcome: 'ok',
        startedAt: atBeforeCut(720).toISOString(),
        endedAt: atBeforeCut(720).toISOString(),
        notifiedAt: atBeforeCut(720).toISOString(),
      }),
    );
  }
  setElanousConfigDir(root);

  const facts = syntheticFacts();
  const sha = 'a'.repeat(40);
  const digest = `sha256:${'b'.repeat(64)}`;
  const runtimeIdentity = { bunVersion: '1.4.2', platform: 'linux', architecture: 'arm64', envFingerprint: 'c'.repeat(64) };
  const graphPins = { graphSha: 'd'.repeat(64), recipeSha: 'e'.repeat(64) };
  const cloudCalls: string[] = [];
  let vmState: 'running' | 'stopped' = 'stopped';
  const cloudVmAdapter: CloudVmAdapter = {
    async start(host) { cloudCalls.push(`start:${host}`); vmState = 'running'; },
    async stop(host) { cloudCalls.push(`stop:${host}`); vmState = 'stopped'; },
    async status(host) { cloudCalls.push(`status:${host}`); return { host, state: vmState }; },
  };

  let spawnedArgv: string[] = [];
  let identityPool: string | undefined;
  const now = options.step === 'hard-mid' ? atBeforeCut(720) : atBeforeCut(300);

  const deps: RehearsalDeps = {
    now: () => now,
    schedules: () => [SCHEDULE],
    hardIntervalHours: 12,
    cloudVmAdapter,
    resourceFacts: facts,
    git: (args) => ({ rc: 0, stdout: args[0] === 'rev-parse' ? sha : '' }),
    leakCheck: () => ({ status: 0 }),
    realpathProbe: () => ({ outcome: 'skipped', reason: 'probe skipped in fixture', stages: [] }),
    notify: () => true,
    hardGateGraphPins: () => graphPins,
    hardGateIdentity: (pool) => {
      identityPool = pool;
      return options.identityUnavailable ? null : { ...runtimeIdentity, imageDigest: digest };
    },
    hardGateSpawn: (gate) => {
      spawnedArgv = gate.args;
      const versionIndex = gate.args.indexOf('--version');
      const gateVersion = gate.args[versionIndex + 1]!;
      mkdirSync(join(root, 'release', gateVersion), { recursive: true });
      const receipt = {
        valid: true,
        reason: 'complete clean full sweep',
        version: gateVersion,
        commit: sha,
        head40: sha,
        ...graphPins,
        envFingerprint: runtimeIdentity.envFingerprint,
        imageDigest: digest,
        executionIdentity: runtimeIdentity,
      };
      writeGateVerdictRecord(join(root, 'release', gateVersion, 'gate-verdict.json'), {
        commit: sha,
        outcome: 'ok',
        baselineReceipt: receipt,
      });
      const expectedShardIds = Array.from({ length: HARD_REHEARSAL_POD_SHARDS + 1 }, (_, idx) => `pod-${idx}`);
      writeGateShards(gateShardsPath(gateVersion, root), {
        v: 1,
        version: gateVersion,
        updatedAt: now.toISOString(),
        shards: expectedShardIds.map((id) => ({
          id,
          state: 'done' as const,
          rc: 0,
          startedAt: now.toISOString(),
          endedAt: now.toISOString(),
        })),
      });
      const rows: GateShardLedgerRow[] = expectedShardIds.map((shardId) => ({
        v: 1,
        version: gateVersion,
        phase: 'cut',
        shardId,
        files: [`test/${shardId}.test.ts`],
        host: options.remote ?? 'cloud-gate-primary',
        executor: 'pod',
        imageDigest: digest,
        measuredImageDigest: digest,
        currentImageDigest: digest,
        commit: sha,
        envFingerprint: runtimeIdentity.envFingerprint,
        startedAt: now.toISOString(),
        endedAt: now.toISOString(),
        observedAt: now.toISOString(),
        state: 'done',
        rc: 0,
        pass: 1,
        fail: 0,
        errors: 0,
        ran: 1,
        failureIds: [],
        errorIds: [],
        attribution: 'complete',
        logPath: null,
        junitPath: null,
        stopReason: null,
        attemptId: `attempt-${shardId}`,
      }));
      appendGateShardLedgerBatch(gateShardLedgerPath(gateVersion, root), rows, true, '123e4567-e89b-12d3-a456-426614174000');
      const runId = readStamp(root, options.step).hardGateRunId as string;
      const progressPath = join(root, 'release', SCHEDULE.version, 'rehearsal', `${runId}.gate-progress.jsonl`);
      writeFileSync(
        progressPath,
        `${expectedShardIds.map((shard, index) => JSON.stringify({
          phase: 'shard-planning',
          shard,
          shardIndex: index + 1,
          shardTotal: expectedShardIds.length,
        })).join('\n')}\n${JSON.stringify({ phase: 'collection', state: 'complete', shardCount: expectedShardIds.length })}\n`,
      );
      writeFileSync(gate.logPath, `${JSON.stringify({ outcome: 'ok', commit: sha, executor: 'pod', introduced: [], preexisting: 0 })}\n`);
      return { outcome: 'ok', commit: sha, executor: 'pod', introduced: [], preexisting: 0 };
    },
  };

  await runRehearsalTick(
    { ledgerRoot: root, checkout, apply: true, remote: options.remote, podPool: options.podPool },
    deps,
  );
  const state = readStamp(root, options.step);
  const gateVersion = state.hardGateRunId ? hardRehearsalGateVersion(SCHEDULE.version, state.hardGateRunId) : undefined;
  return { root, state, cloudCalls, spawnedArgv, identityPool, digest, gateVersion };
}

test('declarative YAML policy loads without hardcoded host literals', () => {
  const policy = loadRehearsalPodPoolHostPolicy();
  expect(policy.policyId).toBe('rehearsal-pod-pool-hosts');
  expect(policy.requireRegisteredGateHost).toBe(true);
  expect(policy.forbidHqHost).toBe(true);
  expect(policy.requireContextHostBinding).toBe(true);
  expect(policy.forbidMixedHosts).toBe(true);
  expect(policy.allowExplicitHardMidRemote).toBe(true);

  const facts = syntheticFacts();
  expect(registeredRehearsalGateHosts({ facts }).map((h) => h.host)).toEqual([
    'local-gate-alpha',
    'cloud-gate-primary',
    'cloud-gate-alt',
  ]);
  expect(defaultRehearsalCloudHost({ facts })).toBe('cloud-gate-primary');
});

test('hard-mid honors an approved alternate registered cloud host with isolated pool context, SSH, and Pod image binding', async () => {
  const altPool = 'pool-cloud-gate-alt@cloud-gate-alt:12#k3d-elanous-registry:5050';
  const fixture = await runAltHostHardRehearsalFixture({
    step: 'hard-mid',
    remote: 'cloud-gate-alt',
    podPool: altPool,
  });

  expect(fixture.state).toMatchObject({
    outcome: 'ok',
    selection: { shards: 12, remote: 'cloud-gate-alt' },
    hardGate: { receiptRecord: { available: true } },
  });
  expect(fixture.cloudCalls).toEqual(['start:cloud-gate-alt', 'status:cloud-gate-alt']);
  expect(fixture.identityPool).toBe(altPool);
  expect(fixture.spawnedArgv.slice(fixture.spawnedArgv.indexOf('--pod-pool'), fixture.spawnedArgv.indexOf('--pod-pool') + 2))
    .toEqual(['--pod-pool', altPool]);
  const verdict = JSON.parse(readFileSync(join(fixture.root, 'release', fixture.gateVersion!, 'gate-verdict.json'), 'utf8'));
  expect(verdict.baselineReceipt.imageDigest).toBe(fixture.digest);
});

test('hard-5h accepts an approved alternate host isolated --pod-pool outside release.loop.gatePodPool', async () => {
  const altPool = 'pool-cloud-gate-alt@cloud-gate-alt:12#k3d-elanous-registry:5050';
  const fixture = await runAltHostHardRehearsalFixture({
    step: 'hard-5h',
    remote: 'cloud-gate-alt',
    podPool: altPool,
  });

  expect(fixture.state).toMatchObject({
    outcome: 'ok',
    selection: { shards: 12, remote: 'cloud-gate-alt' },
    hardGate: { receiptRecord: { available: true } },
  });
  expect(fixture.identityPool).toBe(altPool);
});

test('hard-mid and pod-pool reject unregistered host, HQ host, mixed hosts, context mismatch, and missing sshHost', async () => {
  const facts = syntheticFacts();

  expect(() => resolveHardMidTargetHost('rogue-unregistered', { facts }))
    .toThrow('not an approved registered gate host');
  expect(() => resolveHardMidTargetHost('hq-control-node', { facts }))
    .toThrow('not an approved registered gate host');

  expect(() => validateRehearsalPodPoolBinding('rogue-unregistered', 'pool-rogue-unregistered@rogue-unregistered:12', { facts }))
    .toThrow('not an approved registered gate host');
  expect(() => validateRehearsalPodPoolBinding('hq-control-node', 'pool-hq-control-node@hq-control-node:12', { facts }))
    .toThrow('not an approved registered gate host');
  expect(() => validateRehearsalPodPoolBinding('cloud-gate-alt', 'pool-cloud-gate-alt@cloud-gate-alt:12,pool-cloud-gate-primary@cloud-gate-primary:12', { facts }))
    .toThrow('must isolate exactly one cloud-gate-alt Pod member');
  expect(() => validateRehearsalPodPoolBinding('cloud-gate-alt', 'pool-cloud-gate-primary@cloud-gate-alt:12', { facts }))
    .toThrow('context pool-cloud-gate-primary does not match --remote cloud-gate-alt');
  expect(() => validateRehearsalPodPoolOverride('cloud-gate-alt', 'pool-cloud-gate-alt:12', { facts }))
    .toThrow('must isolate exactly one cloud-gate-alt Pod member');

  const mixedFixture = await runAltHostHardRehearsalFixture({
    step: 'hard-mid',
    remote: 'cloud-gate-alt',
    podPool: 'pool-cloud-gate-alt@cloud-gate-alt:12,pool-cloud-gate-primary@cloud-gate-primary:12',
  });
  expect(mixedFixture.state.outcome).toBe('error');
  expect(mixedFixture.cloudCalls).toEqual([]);
  expect(mixedFixture.spawnedArgv).toEqual([]);

  const mismatchFixture = await runAltHostHardRehearsalFixture({
    step: 'hard-mid',
    remote: 'cloud-gate-alt',
    podPool: 'pool-cloud-gate-primary@cloud-gate-alt:12',
  });
  expect(mismatchFixture.state.outcome).toBe('error');
  expect(mismatchFixture.state.summary).toContain('context pool-cloud-gate-primary does not match --remote cloud-gate-alt');
  expect(mismatchFixture.cloudCalls).toEqual([]);
  expect(mismatchFixture.spawnedArgv).toEqual([]);
});

test('unavailable Pod execution identity on alternate host fails closed unmeasured without launching gate-node', async () => {
  const altPool = 'pool-cloud-gate-alt@cloud-gate-alt:12#k3d-elanous-registry:5050';
  const fixture = await runAltHostHardRehearsalFixture({
    step: 'hard-mid',
    remote: 'cloud-gate-alt',
    podPool: altPool,
    identityUnavailable: true,
  });

  expect(fixture.state).toMatchObject({
    outcome: 'unmeasured',
    selection: { remote: 'cloud-gate-alt' },
    hardGate: { outcome: 'unmeasured', receiptRecord: { available: false } },
  });
  expect(fixture.spawnedArgv).toEqual([]);
});
