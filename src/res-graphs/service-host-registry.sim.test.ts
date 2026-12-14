import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { hostRowOf } from '../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';
import { emptyFakeState, fakeServiceCloud } from './service-host-fake.js';
import { loadServicePolicy, reconcileServices, requestService, requestServiceStop, serviceNames } from './service-host.js';

test('active service is registered and verified stop retires the same host', () => {
  const root = mkdtempSync(join(tmpdir(), 'service-registry-'));
  try {
    const policy = loadServicePolicy();
    const now = new Date();
    const name = 'registry-relay';
    const deps = { policy, cloud: fakeServiceCloud(emptyFakeState()), now: () => now, tailnetKey: () => 'synthetic-key', ledgerPath: resourceLedgerPath(root) };
    const host = serviceNames(name, policy.gcp.project).instance;
    const row = () => hostRowOf(foldWorld(readResourceLedger(deps.ledgerPath), now).actors, host);
    expect(requestService(root, policy, { name, dns: null, secrets: [], reason: 'synthetic relay', requester: 'OP' }, now).ok).toBe(true);
    expect(row()).toBeNull();
    expect(reconcileServices(root, deps)?.map(r => r.to)).toEqual(['active']);
    expect(row()).toMatchObject({ registered: true, kind: 'vm', state: 'active', tags: expect.arrayContaining(['role:service']) });
    expect(requestServiceStop(root, name, now)).toBeTruthy();
    expect(reconcileServices(root, deps)?.map(r => r.to)).toEqual(['stopped']);
    expect(row()).toMatchObject({ registered: true, state: 'retired', tags: expect.arrayContaining(['role:service']) });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed registry write names the step and retries after cloud work completes', () => {
  const root = mkdtempSync(join(tmpdir(), 'service-registry-retry-'));
  try {
    const policy = loadServicePolicy();
    const now = new Date();
    const name = 'registry-retry';
    const cloud = fakeServiceCloud(emptyFakeState());
    const ledgerPath = resourceLedgerPath(root);
    const deps = { policy, cloud, now: () => now, tailnetKey: () => 'synthetic-key', ledgerPath };
    const host = serviceNames(name, policy.gcp.project).instance;
    const row = () => hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, host);

    expect(requestService(root, policy, { name, dns: null, secrets: [], reason: 'synthetic relay', requester: 'OP' }, now).ok).toBe(true);
    // The directory cannot be opened as the ledger file.
    expect(reconcileServices(root, { ...deps, ledgerPath: root })?.[0])
      .toMatchObject({ to: 'failed', step: 'register-host', error: expect.stringMatching(/^register-host:/) });
    expect(row()).toBeNull();
    const noProvision = { ...cloud, preflight: () => { throw new Error('unexpected provisioning'); } };
    expect(reconcileServices(root, { ...deps, cloud: noProvision })?.[0]).toMatchObject({ to: 'active' });

    expect(requestServiceStop(root, name, now)).toBeTruthy();
    expect(reconcileServices(root, { ...deps, ledgerPath: root })?.[0])
      .toMatchObject({ to: 'failed', step: 'retire-host', error: expect.stringMatching(/^retire-host:/) });
    expect(row()).toMatchObject({ state: 'active' });
    const noTeardown = { ...cloud, deleteInstance: () => { throw new Error('unexpected teardown'); } };
    expect(reconcileServices(root, { ...deps, cloud: noTeardown })?.[0]).toMatchObject({ to: 'stopped' });
    expect(row()).toMatchObject({ state: 'retired' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('supervisors shard proves active, failed stop and retired in the test universe', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'service-registry-scene-'));
  const packRoot = resolve(import.meta.dir, '../ux-sim/worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'RES-SERVICE-HOST-REGISTRY',
      seed: 1, // 출처: one deterministic seed for this fixed-input scene
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/res-service-host-registry.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
