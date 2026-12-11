import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { loadRelayPolicy } from '../../llm/brain-relay/policy.js';
import { liveRelayPinFacts, readRelayUrl, relayPinFacts, writeRelayUrl } from '../../llm/brain-relay/serve-facts.js';
import { STATIC_LEASE_RECORD_FORMAT, writeStaticLeaseRecord, type StaticLeaseRecord } from '../../secret/static-lease.js';
import { accountPinFor, loadFleetConductorPolicy } from './graph-nodes.js';

const { policy, errors } = loadRelayPolicy(resolve(import.meta.dir, '../../../graphs/policies/llm/mix.yaml'));
const acc = loadFleetConductorPolicy().placement.account;
const draw = { order: ['openai-codex'], hostRefusal: () => null };
const pick: Parameters<typeof accountPinFor>[2] = (payer) => payer === 'openrouter'
  ? { verdict: 'credits', provider: payer, account: null, model: 'fixture/fallback', why: 'credits available' }
  : { verdict: 'subscription', provider: payer, account: 'fixture-account', model: null, why: 'window open' };
const url = 'http://100.64.0.8:7841';
// the relayed brain = the first enabled backend of the live hq_relay.order (HQ-RELAY-SESSIONS-AGY-FIRST 12-11: agy first, was claude) —
// read from mix.yaml so a policy reorder does not break the placement scenes below
const first = policy.order.find(id => policy.backends[id]?.enabled)!;
const pin = (onHq: boolean, mode: 'off' | 'remote' | 'all' = 'remote', serving: string | null = url, why?: string) =>
  accountPinFor(false, acc, pick, draw,
    relayPinFacts(serving, { ...policy, bodies: { ...policy.bodies, 'fleet-capsule': mode } }, why, { kind: 'fleet-capsule', onHq }));

describe('permanent fleet capsule relay placement', () => {
  test('the shipped remote policy applies on a remote host even when the spot policy is off', () => {
    expect(errors).toEqual([]);
    expect(policy.bodies['fleet-capsule']).toBe('remote');
    const facts = relayPinFacts(url, { ...policy, bodies: { ...policy.bodies, 'spot-capsule': 'off' } }, undefined,
      { kind: 'fleet-capsule', onHq: false });
    expect(accountPinFor(false, acc, pick, draw, facts)).toEqual({
      account: null,
      why: `relay fleet-capsule → ${first} · relay http://100.64.0.8:7841 · ${first}`,
      env: {
        ELANOUS_LLM_PROVIDER: 'openrouter',
        ELANOUS_LLM_MODEL: `hq:${first}`,
        ELANOUS_BRAIN_RELAY_URL: 'http://100.64.0.8:7841',
        ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fixture/fallback',
      },
    });
  });

  test('remote keeps the HQ draw, all also relays on HQ, and off keeps the remote draw', () => {
    expect(pin(true)).toEqual({
      account: 'fixture-account',
      why: 'mix hand-medium → openai-codex · window open | skipped: hq-relay: hq_relay.bodies.fleet-capsule = remote and this body runs on HQ',
    });
    expect(pin(true, 'all').env?.ELANOUS_LLM_MODEL).toBe(`hq:${first}`);
    expect(pin(false, 'off')).toEqual({
      account: 'fixture-account',
      why: 'mix hand-medium → openai-codex · window open | skipped: hq-relay: hq_relay.bodies.fleet-capsule is off',
    });
  });

  test('no usable token preserves the existing draw with a reason', () => {
    const facts = relayPinFacts(url, policy, undefined, { kind: 'fleet-capsule', onHq: false }, () => false);
    expect(accountPinFor(false, acc, pick, draw, facts)).toEqual({
      account: 'fixture-account',
      why: 'mix hand-medium → openai-codex · window open | skipped: hq-relay: no usable brain-relay token for this host',
    });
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
    expect(pin(false, 'remote', serving.url, serving.why)).toEqual({
      account: 'fixture-account',
      why: 'mix hand-medium → openai-codex · window open | skipped: hq-relay: relay process 1234 is gone (stale url file)',
    });
  });
});
