import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFakeState, fakeServiceCloud, type FakeCloudState } from '../../../res-graphs/service-host-fake.js';
import { simCli } from '../../in-process-cli.js';
import { runServiceTrigger } from './res-service-lease-graph.js';
import { resRoot } from '../../../res-graphs/burst.js';
import { dueServices, loadServicePolicy, loadServices, reconcileServices, requestService, requestServiceStop } from '../../../res-graphs/service-host.js';

test('stop concurrent with the last failed attempt is reconciled on the next tick', () => {
  const root = mkdtempSync(join(tmpdir(), 'service-lease-'));
  try {
    const policy = loadServicePolicy();
    const now = new Date('2026-12-21T00:00:00Z');
    const cloudState = emptyFakeState();
    const cloud = fakeServiceCloud(cloudState);
    const deps = { policy, cloud, now: () => now, tailnetKey: () => null, stateRoot: root };
    expect(requestService(root, policy, { name: 'sim-service', dns: null, secrets: [], reason: 'simulation', requester: 'simulation' }, now).ok).toBe(true);
    for (let i = 1; i < policy.caps.maxAttempts; i++) {
      cloudState.failOnce.push('instance');
      reconcileServices(root, deps);
    }
    expect(cloudState.identities).not.toEqual([]);
    expect(cloudState.addresses).not.toEqual({});
    const original = cloud.ensureInstance;
    cloud.ensureInstance = target => {
      requestServiceStop(root, target.lease.id, now);
      throw new Error('simulated provider failure');
    };
    reconcileServices(root, deps);
    cloud.ensureInstance = original;
    expect(loadServices(root)[0]?.stopRequestedAt).toBeTruthy();
    expect(reconcileServices(root, deps)?.[0]?.to).toBe('stopped');
    expect(loadServices(root)[0]?.resources).toEqual({});
    expect(cloudState.identities).toEqual([]);
    expect(cloudState.addresses).toEqual({});
    expect(cloudState.firewalls).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an exhausted failure without a stop stays failed until retried', () => {
  const root = mkdtempSync(join(tmpdir(), 'service-lease-'));
  try {
    const policy = loadServicePolicy();
    const now = new Date('2026-12-21T00:00:00Z');
    const cloudState = emptyFakeState();
    const deps = { policy, cloud: fakeServiceCloud(cloudState), now: () => now, tailnetKey: () => null, stateRoot: root };
    expect(requestService(root, policy, { name: 'sim-service', dns: null, secrets: [], reason: 'simulation', requester: 'simulation' }, now).ok).toBe(true);
    for (let i = 0; i < policy.caps.maxAttempts; i++) {
      cloudState.failOnce.push('instance');
      expect(reconcileServices(root, deps)?.[0]?.to).toBe('failed');
    }
    const row = loadServices(root)[0];
    expect(row?.attempts).toBe(policy.caps.maxAttempts);
    expect(row?.stopRequestedAt).toBeUndefined();
    expect(reconcileServices(root, deps)).toEqual([]);
    expect(loadServices(root)[0]).toEqual(row);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failed teardown still respects the policy retry limit', () => {
  const root = mkdtempSync(join(tmpdir(), 'service-lease-'));
  try {
    const configured = loadServicePolicy();
    const policy = { ...configured, gcp: { ...configured.gcp, tailnetAuthkeySecret: null } };
    const now = new Date('2026-12-21T00:00:00Z');
    const cloudState = emptyFakeState();
    const deps = { policy, cloud: fakeServiceCloud(cloudState), now: () => now, tailnetKey: () => null, stateRoot: root };
    expect(requestService(root, policy, { name: 'sim-service', dns: null, secrets: [], reason: 'simulation', requester: 'simulation' }, now).ok).toBe(true);
    expect(reconcileServices(root, deps)?.[0]?.to).toBe('active');
    expect(requestServiceStop(root, 'sim-service', now)).not.toBeNull();
    for (let i = 0; i < policy.caps.maxAttempts; i++) {
      cloudState.failOnce.push('instance-delete');
      expect(reconcileServices(root, deps)?.[0]?.to).toBe('failed');
    }
    const row = loadServices(root)[0];
    expect(row?.attempts).toBe(policy.caps.maxAttempts);
    expect(row?.stopRequestedAt).toBeTruthy();
    expect(reconcileServices(root, deps)).toEqual([]);
    expect(loadServices(root)[0]).toEqual(row);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('isolated CLI service tick applies a persisted stop request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'service-lease-cli-'));
  try {
    const res = join(root, 'res');
    const cloudPath = join(root, 'cloud.json');
    const state = emptyFakeState();
    const policy = loadServicePolicy();
    const now = new Date('2026-12-21T00:00:00Z');
    const cloud = fakeServiceCloud(state, () => writeFileSync(cloudPath, JSON.stringify(state)));
    expect(requestService(res, policy, { name: 'sim-service', dns: null, secrets: [], reason: 'simulation', requester: 'simulation' }, now).ok).toBe(true);
    expect(reconcileServices(res, { policy, cloud, now: () => now, tailnetKey: () => 'sim-key' })?.[0]?.to).toBe('active');
    expect(requestServiceStop(res, 'sim-service', now)).not.toBeNull();
    const result = await simCli(['--config-dir', root, 'res', 'lease', 'service-tick', '--root', res, '--json'], {
      mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['res', 'lease', 'service-tick']],
      env: { ELANOUS_SERVICE_CLOUD_FAKE: cloudPath },
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).moved[0].to).toBe('stopped');
    const after = JSON.parse(readFileSync(cloudPath, 'utf8')) as FakeCloudState;
    expect({ identities: after.identities, bindings: after.bindings, addresses: after.addresses, firewalls: after.firewalls,
      instances: after.instances, records: after.records, tailnet: after.tailnet }).toEqual({ identities: [], bindings: [], addresses: {}, firewalls: [], instances: [], records: {}, tailnet: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // 출처: 기존 격리 CLI 장면 시험 시간 상한

test('exhausted service failure emits a guardian card in the isolated instance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'service-lease-card-'));
  try {
    const policy = loadServicePolicy();
    const now = new Date('2026-12-21T00:00:00Z');
    const state = emptyFakeState();
    const deps = { policy, cloud: fakeServiceCloud(state), now: () => now, tailnetKey: () => null, stateRoot: root };
    expect(requestService(join(root, 'res'), policy, { name: 'sim-service', dns: null, secrets: [], reason: 'simulation', requester: 'simulation' }, now).ok).toBe(true);
    for (let i = 0; i < policy.caps.maxAttempts; i++) {
      state.failOnce.push('instance');
      expect(reconcileServices(join(root, 'res'), deps)?.[0]?.to).toBe('failed');
    }
    const path = join(root, 'msg', 'messages.db');
    const store = existsSync(path) ? openMsgStoreReadOnly(path) : null;
    try {
      const cards = store?.list('GUARDIAN') ?? [];
      expect(cards.map(card => card.body)).toEqual([expect.stringContaining('sim-service')]);
      expect(cards[0]?.kind).toBe('request');
      expect(reconcileServices(join(root, 'res'), deps)).toEqual([]);
      expect(store?.list('GUARDIAN').map(card => card.id)).toEqual(cards.map(card => card.id));
      const receipts = readFileSync(join(root, 'res', 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(receipts).toContainEqual(expect.objectContaining({ event: 'guardian-handoff', outcome: 'opened', owner: 'GUARDIAN' }));
    } finally { store?.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('registered guardian scene runs in the isolated test universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'service-lease-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const runId = `service-lease-${seed}`;
      const result = await simCli(['--config-dir', root, 'sim', 'world', 'run', 'guardian', '--only', 'RES-SERVICE-LEASE-GRAPH', '--engine', 'both', '--seed', String(seed), '--run-id', runId], {
        mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']],
      });
      expect(result.exitCode, result.stderr).toBe(0);
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.map((row: { verdict: string }) => row.verdict)).toEqual(['pass', 'pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // 출처: 기존 격리 CLI 장면 시험 시간 상한

test('service-due dispatches a persisted stop through the registered graph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'service-lease-trigger-'));
  try {
    const result = await runServiceTrigger(root);
    expect(result.before?.state, result.before?.failReason).toBe('active');
    expect(result.before?.stopRequestedAt).toBeTruthy();
    expect(loadServices(resRoot(root))[0]?.state, JSON.stringify(result.events)).toBe('stopped');
    expect(result.after.instances).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // Same limit as the isolated CLI above.

test.each(['incident', 'msg'])('retries failed %s storage without retrying the cloud', (fault) => {
  const root = mkdtempSync(join(tmpdir(), 'service-lease-retry-'));
  try {
    const res = join(root, 'res');
    const policy = loadServicePolicy();
    const state = emptyFakeState();
    const blocked = join(root, fault);
    writeFileSync(blocked, 'unavailable');
    const deps = { policy, cloud: fakeServiceCloud(state), stateRoot: fault === 'incident' ? blocked : root };
    expect(requestService(res, policy, { name: 'sim-service', dns: null, secrets: [], reason: 'simulation', requester: 'simulation' }, new Date()).ok).toBe(true);
    for (let i = 0; i < policy.caps.maxAttempts; i++) {
      state.failOnce.push('instance');
      reconcileServices(res, deps);
    }
    expect(readFileSync(join(res, 'receipts.jsonl'), 'utf8')).toContain('guardian-handoff-failed');
    expect(dueServices(res, policy)).toHaveLength(1);
    const before = structuredClone(state);
    rmSync(blocked);
    expect(reconcileServices(res, deps)).toEqual([]);
    expect(dueServices(res, policy)).toEqual([]);
    expect(reconcileServices(res, deps)).toEqual([]);
    expect(state).toEqual(before);
    const store = openMsgStoreReadOnly(join(deps.stateRoot, 'msg', 'messages.db'));
    try {
      expect(store.list('GUARDIAN').map(card => card.body)).toEqual([expect.stringContaining('sim-service')]);
    } finally { store.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
