import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { loadRelayPolicy } from '../../llm/brain-relay/policy.js';
import { liveRelayPinFacts, readRelayUrl, relayPinFacts, writeRelayUrl } from '../../llm/brain-relay/serve-facts.js';
import { STATIC_LEASE_RECORD_FORMAT, writeStaticLeaseRecord, type StaticLeaseRecord } from '../../secret/static-lease.js';
import { recordBrainObservation } from '../../resource-ledger/resource-ledger.js';
import { BrainDoor } from '../brain-door/index.js';
import { accountPinFor, loadFleetConductorPolicy, type RelayPinFacts } from './graph-nodes.js';
import { missionBrainFor } from './mission-brain.js';

const { policy, errors } = loadRelayPolicy(resolve(import.meta.dir, '../../../graphs/policies/llm/mix.yaml'));
const acc = loadFleetConductorPolicy().placement.account;
const pick: Parameters<typeof accountPinFor>[2] = (payer) => payer === 'openrouter'
  ? { verdict: 'credits', provider: payer, account: null, model: 'fixture/fallback', why: 'credits available' }
  : { verdict: 'subscription', provider: payer, account: 'fixture-account', model: null, why: 'window open' };
const url = 'http://100.64.0.8:7841';
// the relayed brain = the first enabled backend of the live hq_relay.order (HQ-RELAY-SESSIONS-AGY-FIRST 12-11: agy first, was claude) —
// read from mix.yaml so a policy reorder does not break the placement scenes below
const first = policy.order.find(id => policy.backends[id]?.enabled)!;
// This host has no vendor login of its own: an HQ relay session, else the mirrored codex account.
const root = mkdtempSync(resolve(tmpdir(), 'fleet-relay-door-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const ledgerPath = resolve(root, 'door.jsonl');
const door = new BrainDoor({ ledgerPath, now: () => Date.parse('2026-12-22T01:30:00Z'), gradeSteps: () => [], append: f => { recordBrainObservation(f, ledgerPath); },
  buildFacts: () => ({ usage: [], pace: {}, caps: {}, defaultCapPct: 95, curvePolicy: null, routerUses: {}, routerRoutes: {} }) });
door.signin('hq', 'agy', true, 'sim');
door.signin('hq', 'claude', true, 'sim');
door.signin('hand-a', 'codex', true, 'sim', 'team');
const place = (facts: RelayPinFacts) => accountPinFor(false, acc, pick, facts, missionBrainFor(door, {
  backends: policy.order.map(id => ({ id, provider: id })), hqHost: 'hq', probe: () => 'not signed in', relay: () => facts.url ? { url: facts.url } : { why: facts.why },
}, { host: 'hand-a', native: true, relay: true, capsule: true }));
const pin = (onHq: boolean, mode: 'off' | 'remote' | 'all' = 'remote', serving: string | null = url, why?: string) =>
  place(relayPinFacts(serving, { ...policy, bodies: { ...policy.bodies, 'fleet-capsule': mode } }, why, { kind: 'fleet-capsule', onHq }));
const codexBecause = (why: string) => ({ account: 'team', why: expect.stringContaining(`HQ relay: ${why}`), ladder: ['terra-team', 'grok'] });

describe('permanent fleet capsule relay placement', () => {
  test('the shipped remote policy applies on a remote host even when the spot policy is off', () => {
    expect(errors).toEqual([]);
    expect(policy.bodies['fleet-capsule']).toBe('remote');
    const facts = relayPinFacts(url, { ...policy, bodies: { ...policy.bodies, 'spot-capsule': 'off' } }, undefined,
      { kind: 'fleet-capsule', onHq: false });
    expect(place(facts)).toMatchObject({
      account: null, brain: { route: 'gemini-acp-medium', payer: 'agy', relay: true },
      env: {
        ELANOUS_LLM_PROVIDER: 'openrouter',
        ELANOUS_LLM_MODEL: `hq:${first}`,
        ELANOUS_BRAIN_RELAY_URL: 'http://100.64.0.8:7841',
      },
    });
    expect(place(facts).env).not.toHaveProperty('ELANOUS_BRAIN_RELAY_FALLBACK_MODEL');   // the spare costs credits
  });

  test('remote keeps the HQ draw, all also relays on HQ, and off keeps the remote draw', () => {
    expect(door.status({ host: 'hand-a' }).some(row => row.provider === 'codex' && row.account === 'team' && row.factAccount === 'team' && row.signedIn === true)).toBe(true);
    expect(pin(true)).toMatchObject(codexBecause('hq_relay.bodies.fleet-capsule = remote and this body runs on HQ'));
    expect(pin(true, 'all').env?.ELANOUS_LLM_MODEL).toBe(`hq:${first}`);
    expect(pin(false, 'off')).toMatchObject(codexBecause('hq_relay.bodies.fleet-capsule is off'));
  });

  test('no usable token preserves the existing draw with a reason', () => {
    const facts = relayPinFacts(url, policy, undefined, { kind: 'fleet-capsule', onHq: false }, () => false);
    expect(place(facts)).toMatchObject(codexBecause('no usable brain-relay token for this host'));
  });

  test('live pin facts use the latest active lease metadata for the target host', () => {
    const state = mkdtempSync(resolve(tmpdir(), 'fleet-relay-lease-'));
    const previous = process.env.ELANOUS_STATE_DIR;
    const previousConfig = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    process.env.ELANOUS_STATE_DIR = state;
    setElanousConfigDir(state);
    try {
      writeRelayUrl(url);
      const body = { kind: 'fleet-capsule', onHq: false, host: 'fixture-host' };
      const lease: StaticLeaseRecord = {
        format: STATIC_LEASE_RECORD_FORMAT, kind: 'static', leaseId: 'fixture-lease',
        id: 'brain-relay', envName: 'ELANOUS_BRAIN_RELAY_TOKEN', cacheName: 'fixture-cache',
        target: 'fixture-host', targetType: 'host', fingerprint8: 'fixture',
        issuedAt: '2026-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z', ttlMs: 1,
      };
      writeStaticLeaseRecord(state, lease);
      expect(liveRelayPinFacts(body)).toMatchObject({ url, backend: first });
      writeStaticLeaseRecord(state, { ...lease, leaseId: 'revoked-lease', issuedAt: '2026-02-01T00:00:00Z', revokedAt: '2026-03-01T00:00:00Z' });
      expect(liveRelayPinFacts(body)).toMatchObject({ url: null, why: 'no usable brain-relay token for this host' });
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
      if (previousConfig === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previousConfig, previousSource);
      rmSync(state, { recursive: true, force: true });
    }
  });

  test('a stale serving PID preserves the draw and records the skip', () => {
    const serving = readRelayUrl(`${url}\n1234\n`, () => false);
    expect(pin(false, 'remote', serving.url, serving.why)).toMatchObject(codexBecause('relay process 1234 is gone (stale url file)'));
  });
});

test('preemptible capsules wait when every brain was rejected', () => {
  const result = accountPinFor(true, acc, pick, { url: null, backend: null, why: 'no live brain' }, { wait: 'no mission brain: login missing' }, true);
  expect(result).toMatchObject({ account: null, wait: 'no mission brain: login missing' });
  expect(result.env).toBeUndefined();
});

test('gateway capsules wait if the selected relay cannot be used', () => {
  const result = accountPinFor(true, acc, pick, { url: null, backend: null, why: 'relay unavailable' },
    { door: 'relay', agent: 'fixture', route: 'fixture', payer: 'fixture', model: 'fixture', account: null, pace: null, why: 'selected' }, true);
  expect(result.wait).toContain('relay unavailable');
  expect(result.env).toBeUndefined();
});
