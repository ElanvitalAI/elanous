import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUS_V1_CORE_KINDS,
  BUS_V1_SCHEMA_VERSION,
  BusV1Broker,
  ELN_BUS_KINDS,
  EXTERNAL_FIELD_MAPPINGS,
  EXTERNAL_KIND_MAPPINGS,
  HostGrantAuthority,
  RFC_SPEECH_KINDS,
  authorizeBusV1Write,
  isValidBusV1Kind,
  lintAgentBusManifest,
  loadBusV1PermissionsPolicy,
  loadBusV1Schema,
  mapA2AToBusV1,
  mapBusV1ToA2A,
  validateBusV1Envelope,
  validateInteropCoverage,
  type BusV1Envelope,
} from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmpDir = () => { const d = mkdtempSync(join(tmpdir(), 'bus-v1-test-')); dirs.push(d); return d; };

const nowEpoch = Date.UTC(2026, 11, 1, 3, 15, 0); // Source: #41295 deterministic test clock anchor.
const grantTtl = 60 * 60 * 1000; // Source: #41295 1h grant TTL for unit tests.

function sampleEnvelope(overrides: Partial<BusV1Envelope> = {}): BusV1Envelope {
  return {
    schemaVersion: BUS_V1_SCHEMA_VERSION,
    eventId: 'evt-unit-001',
    kind: 'request',
    fromRole: 'loop:vendor-bot',
    toRole: 'loop:coordinator',
    space: 'MARKET',
    scopeRef: { lifeId: 'life-7', runId: 'run-7', cellId: 'BUS-PUBLIC-CONTRACT' },
    correlationId: 'corr-7',
    origin_key: 'origin-unit-001',
    generation: 2,
    deadline: new Date(nowEpoch + grantTtl).toISOString(),
    evidenceRefs: ['receipt:r-1', 'sha256:abcdef0123456789'],
    boardRef: 'board:BUS-PUBLIC-CONTRACT',
    decisionRef: 'decision:d-7',
    at: new Date(nowEpoch).toISOString(),
    ...overrides,
  };
}

describe('bus/v1 public contract (BUS-PUBLIC-CONTRACT)', () => {
  test('schemas/bus-v1.json and unified vocabulary merge RFC §8 + eln BUS_TYPES + x-<ns>.<kind>', () => {
    const schema = loadBusV1Schema();
    expect(schema.$id).toBe('https://elanous.dev/schemas/bus-v1.json');
    expect(schema.additionalProperties).toBe(false);

    const expected = [...new Set([...ELN_BUS_KINDS, ...RFC_SPEECH_KINDS])].sort();
    expect([...BUS_V1_CORE_KINDS].sort()).toEqual(expected);
    expect(BUS_V1_CORE_KINDS).toHaveLength(11);

    expect(isValidBusV1Kind('request')).toBe(true);
    expect(isValidBusV1Kind('ceo-request')).toBe(true);
    expect(isValidBusV1Kind('x-vendor.custom-quote')).toBe(true);
    expect(isValidBusV1Kind('x-Invalid.Name')).toBe(false);
    expect(isValidBusV1Kind('random-unknown')).toBe(false);
  });

  test('envelope validation enforces pointer-only contract and preserves all required fields', () => {
    const env = sampleEnvelope();
    const ok = validateBusV1Envelope(env);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value).toEqual(env);

    // Rejects raw inline body/payload fields
    const withBody = validateBusV1Envelope({ ...env, body: 'raw text not allowed' });
    expect(withBody.ok).toBe(false);

    // Rejects non-pointer evidenceRefs
    const badEvidence = validateBusV1Envelope({ ...env, evidenceRefs: ['plain text instead of uri'] });
    expect(badEvidence.ok).toBe(false);

    // Rejects non-role fromRole (e.g. PID or session id)
    const badFrom = validateBusV1Envelope({ ...env, fromRole: 'pid:12345' });
    expect(badFrom.ok).toBe(false);
  });

  test('permission profile write allowlist restricts decision and commitment strictly to coordinator and super', () => {
    const policy = loadBusV1PermissionsPolicy();
    for (const [profile, rule] of Object.entries(policy.profiles)) {
      const canDecide = rule.writes.includes('decision') || rule.writes.includes('commitment');
      expect(canDecide).toBe(profile === 'coordinator' || profile === 'super');
    }
  });

  test('manifest bus: linter accepts valid 3rd-party declaration and rejects decision write / reserved namespace / profile escalation', () => {
    const policy = loadBusV1PermissionsPolicy();
    const ok = lintAgentBusManifest(
      {
        name: 'vendor-bot',
        bus: {
          address: 'loop:vendor-bot',
          profile: 'third-party',
          spaces: ['MARKET'],
          reads: ['request', 'decision'],
          writes: ['status', 'request', 'x-vendor.quote'],
        },
      },
      policy,
      { enforcedProfile: 'third-party', grantedNamespaces: ['vendor'] },
    );
    expect(ok.ok).toBe(true);
    expect(ok.issues).toEqual([]);

    const badWrite = lintAgentBusManifest(
      {
        name: 'vendor-bot',
        bus: {
          address: 'loop:vendor-bot',
          reads: ['request'],
          writes: ['status', 'decision', 'x-core.override'],
        },
      },
      policy,
      { enforcedProfile: 'third-party', grantedNamespaces: ['vendor'] },
    );
    expect(badWrite.ok).toBe(false);
    expect(badWrite.issues.map((i) => i.code)).toContain('profile-write-forbidden');
    expect(badWrite.issues.map((i) => i.code)).toContain('reserved-namespace');

    const badEscalation = lintAgentBusManifest(
      {
        name: 'vendor-bot',
        bus: {
          address: 'loop:vendor-bot',
          profile: 'coordinator',
          reads: ['request'],
          writes: ['status'],
        },
      },
      policy,
      { enforcedProfile: 'third-party' },
    );
    expect(badEscalation.ok).toBe(false);
    expect(badEscalation.issues.map((i) => i.code)).toContain('profile-escalation-forbidden');
  });

  test('host-owned principal-to-loop grant authentication, expiry, revocation, and undeclared write enforcement', () => {
    const policy = loadBusV1PermissionsPolicy();
    const authority = new HostGrantAuthority('unit-test-secret');
    const grant = authority.issueGrant(
      {
        grantId: 'g-1',
        principalId: 'plugin:vendor-bot@1.0',
        boundRole: 'loop:vendor-bot',
        profile: 'third-party',
        allowedSpaces: ['MARKET'],
        allowedNamespaces: ['vendor'],
        declaredWrites: ['status', 'request', 'x-vendor.quote'],
        issuedAt: new Date(nowEpoch).toISOString(),
        expiresAt: new Date(nowEpoch + grantTtl).toISOString(),
      },
      policy,
    );

    expect(authorizeBusV1Write(sampleEnvelope({ kind: 'request' }), grant, authority, policy, nowEpoch).ok).toBe(true);
    expect(authorizeBusV1Write(sampleEnvelope({ kind: 'opinion' }), grant, authority, policy, nowEpoch)).toMatchObject({
      ok: false,
      code: 'undeclared-manifest-write',
    });
    expect(authorizeBusV1Write(sampleEnvelope({ kind: 'decision' }), grant, authority, policy, nowEpoch)).toMatchObject({
      ok: false,
      code: 'profile-write-forbidden',
    });
    expect(authorizeBusV1Write(sampleEnvelope({ space: 'OP' }), grant, authority, policy, nowEpoch)).toMatchObject({
      ok: false,
      code: 'space-not-granted',
    });
    expect(authorizeBusV1Write(sampleEnvelope(), grant, authority, policy, nowEpoch + grantTtl + 1)).toMatchObject({
      ok: false,
      code: 'grant-expired',
    });

    authority.revokeGrant('g-1');
    expect(authorizeBusV1Write(sampleEnvelope(), grant, authority, policy, nowEpoch)).toMatchObject({
      ok: false,
      code: 'grant-revoked',
    });
  });

  test('BusV1Broker enforces idempotency, generation fence, and external A2A/MCP/ACP interop mapping', () => {
    const policy = loadBusV1PermissionsPolicy();
    const authority = new HostGrantAuthority('broker-test-secret');
    const broker = new BusV1Broker({ stateRoot: tmpDir(), authority, policy });
    const grant = authority.issueGrant(
      {
        grantId: 'g-broker',
        principalId: 'plugin:vendor-bot@1.0',
        boundRole: 'loop:vendor-bot',
        profile: 'third-party',
        allowedSpaces: ['MARKET'],
        allowedNamespaces: ['vendor'],
        declaredWrites: ['status', 'request'],
        issuedAt: new Date(nowEpoch).toISOString(),
        expiresAt: new Date(nowEpoch + grantTtl).toISOString(),
      },
      policy,
    );

    const env = sampleEnvelope({ eventId: 'evt-b1', origin_key: 'ok-1', generation: 3 });
    expect(broker.publish(env, grant, nowEpoch)).toMatchObject({ ok: true, status: 'accepted' });
    expect(broker.publish({ ...env, eventId: 'evt-b1-retry' }, grant, nowEpoch)).toMatchObject({ ok: true, status: 'duplicate' });
    expect(broker.publish(sampleEnvelope({ eventId: 'evt-b2', origin_key: 'ok-2', generation: 2 }), grant, nowEpoch)).toMatchObject({
      ok: false,
      code: 'stale-generation',
    });

    const cov = validateInteropCoverage();
    expect(cov).toEqual({ ok: true, missingKinds: [] });
    expect(EXTERNAL_FIELD_MAPPINGS.length).toBe(14);
    expect(EXTERNAL_KIND_MAPPINGS.length).toBe(11);

    const a2a = mapBusV1ToA2A(env);
    const back = mapA2AToBusV1(a2a);
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.value).toEqual(env);
  });
});
