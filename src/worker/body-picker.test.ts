import { expect, test } from 'bun:test';
import { bodyManifest, bodyPickKpi, loadBodyPickPolicy, pickBody, type BodyCapability, type BodyNeeds, type BodyPickRow } from './body-picker.js';
import { loadWorkerFleetPolicy } from './fleet-policy.js';
const p = loadBodyPickPolicy();
// source: R-TST36 — synthetic boundary/count fixture; the trial ratio comes from body-picker.yaml.
const capability: BodyCapability = { verbs: ['verify'], levels: [1, 2], maxRuntimeMs: 100,
  idleTimeoutMs: null, checkpoint: true, resume: true, relay: true, paths: ['src'], brains: ['test-brain'],
  hosts: [{ host: 'test-host', os: 'linux', spot: true, available: true, brains: ['test-brain'], tools: ['read'], expiresAt: 200 }] };
const needs: BodyNeeds = { verbs: ['verify'], tools: ['read'], paths: ['src/a'], risk: 'low', expectedMs: 50 };
const manifest = (c = capability) => bodyManifest(loadWorkerFleetPolicy(), [{ id: 'subagent', capabilities: () => c }]);

test('unavailable, stale, incompatible and unsafe requests never get a body', () => {
  for (const c of [
// source: R-TST36 — synthetic boundary/count fixture; the trial ratio comes from body-picker.yaml.
    { ...capability, relay: false }, { ...capability, maxRuntimeMs: 1 },
    { ...capability, brains: [] }, { ...capability, verbs: [] },
    { ...capability, hosts: capability.hosts.map(h => ({ ...h, expiresAt: 100 })) },
  ]) expect(() => pickBody(manifest(c), needs, p, [], 100)).toThrow('No capable body');
  for (const n of [{ ...needs, paths: ['src/../secret'] }, { ...needs, risk: 'unknown' }, { ...needs, expectedMs: NaN }])
    expect(() => pickBody(manifest(), n, p, [], 100)).toThrow('Invalid body needs');
  expect(() => pickBody(manifest(), { ...needs, tools: ['absent'] }, p, [], 100)).toThrow('No capable body');
});
test('metrics aggregate by verb and brain, missing measurements remain unknown', () => {
  const rows = bodyManifest(loadWorkerFleetPolicy(), [], [
    { body: 'subagent', verb: 'verify', brain: 'test-brain', ok: false, lostMinutes: 3 },
    { body: 'subagent', verb: 'verify', brain: 'test-brain', ok: true, lostMinutes: 0 },
  ]);
// source: R-TST36 — synthetic boundary/count fixture; the trial ratio comes from body-picker.yaml.
  expect(rows[0]!.measured).toEqual([{ verb: 'verify', brain: 'test-brain', successes: 1, attempts: 2, lostMinutes: 3 }]);
  expect(rows[0]!.capability).toBeNull();
  expect(bodyPickKpi([], 100, p).capsuleShare).toBeNull();
});
test('heavy trial uses the ledger share and promotion never retries L1', () => {
  const rows = bodyManifest(loadWorkerFleetPolicy(), ['subagent', 'hand'].map(id => ({ id, capabilities: () => capability })));
  const ledger: BodyPickRow[] = [];
  for (let i = 0; i < 10; i++) ledger.push(pickBody(rows, { ...needs, heavy: true }, p, ledger, 100));
  expect(ledger.filter(r => r.body === 'subagent')).toHaveLength(3);
  expect(pickBody(rows, { ...needs, failedLevel: 1 }, p, [], 100).level).toBe(2);
  expect(() => pickBody(rows, { ...needs, failedLevel: 2 }, p, [], 100)).toThrow('No capable body');
// source: R-TST36 — synthetic boundary/count fixture; the trial ratio comes from body-picker.yaml.
  expect(bodyPickKpi([...ledger, { ...ledger[0]!, at: 101 }], 100, p)).toEqual({ picksPerHour: { subagent: 3, hand: 7 }, capsuleShare: 0.3 });
});
