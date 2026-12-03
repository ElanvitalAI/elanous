// SIM-WORLD supervisors · BUS-PUBLIC-CONTRACT (0.4.6 P1) — unified bus/v1 public contract,
// manifest lint, 3rd-party synthetic agent status/request accept & decision/commitment refusal,
// host-owned principal-to-loop grant verification/revocation, pointer-only invariant, and A2A interop.
import { join } from 'node:path';
import {
  BUS_V1_CORE_KINDS,
  BUS_V1_SCHEMA_VERSION,
  BusV1Broker,
  ELN_BUS_KINDS,
  HostGrantAuthority,
  RFC_SPEECH_KINDS,
  lintAgentBusManifest,
  loadBusV1PermissionsPolicy,
  loadBusV1Schema,
  mapA2AToBusV1,
  mapBusV1ToA2A,
  validateInteropCoverage,
  type BusV1Envelope,
} from '../../../bus-v1/index.js';
import { readBus } from '../../../op-context-bus/bus.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const canonicalJson = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, val]) => val !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${canonicalJson(val)}`).join(',')}}`;
  }
  return JSON.stringify(v);
};

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const baseEpoch = Date.UTC(2026, 11, 1, 3, 0, 0); // Source: #41295 deterministic virtual clock anchor.
const grantTtl = 60 * 60 * 1000; // Source: #41295 1h grant TTL in simulation.

function makeEnvelope(overrides: Partial<BusV1Envelope> = {}): BusV1Envelope {
  return {
    schemaVersion: BUS_V1_SCHEMA_VERSION,
    eventId: 'evt-acme-001',
    kind: 'status',
    fromRole: 'loop:acme-quoter',
    toRole: 'loop:coordinator',
    space: 'MARKET',
    scopeRef: { lifeId: 'life-1', runId: 'run-1', cellId: 'BUS-PUBLIC-CONTRACT' },
    correlationId: 'corr-1',
    origin_key: 'origin-acme-001',
    generation: 1,
    evidenceRefs: ['receipt:sim-001', 'file:src/bus-v1/contract.ts'],
    boardRef: 'board:BUS-PUBLIC-CONTRACT',
    at: new Date(baseEpoch).toISOString(),
    ...overrides,
  };
}

const supBusV1Contract: SimWorldScenario = {
  id: 'SUP-BUS-V1-CONTRACT',
  title: 'bus/v1 public contract: schema + merged RFC/eln vocabulary + manifest lint + 3rd-party agent status/request/x-ext accept & decision/commitment refuse + A2A round-trip',
  async run(ctx) {
    const schema = loadBusV1Schema();
    const policy = loadBusV1PermissionsPolicy();
    const authority = new HostGrantAuthority('sim-bus-v1-host-secret');
    const broker = new BusV1Broker({
      stateRoot: join(ctx.universeRoot, 'state'),
      authority,
      policy,
    });

    // 1) Unified vocabulary check: all RFC §8 + all eln BUS_TYPES merged into BUS_V1_CORE_KINDS.
    const mergedExpected = [...new Set([...ELN_BUS_KINDS, ...RFC_SPEECH_KINDS])].sort();
    const actualCore = [...BUS_V1_CORE_KINDS].sort();
    const vocabOk = JSON.stringify(actualCore) === JSON.stringify(mergedExpected);

    // 2) Manifest lint: valid 3rd-party manifest passes; manifest declaring decision write fails.
    const validManifest = {
      name: 'acme-quoter',
      bus: {
        address: 'loop:acme-quoter',
        profile: 'third-party' as const,
        spaces: ['MARKET'],
        reads: ['request', 'status', 'decision'],
        writes: ['status', 'request', 'x-acme.quote'],
      },
    };
    const invalidManifest = {
      name: 'acme-escalation-attempt',
      bus: {
        address: 'loop:acme-quoter',
        profile: 'third-party' as const,
        reads: ['request'],
        writes: ['status', 'decision'],
      },
    };
    const lintValid = lintAgentBusManifest(validManifest, policy, {
      enforcedProfile: 'third-party',
      grantedNamespaces: ['acme'],
    });
    const lintInvalid = lintAgentBusManifest(invalidManifest, policy, {
      enforcedProfile: 'third-party',
      grantedNamespaces: ['acme'],
    });

    // 3) Issue authenticated principal-to-loop grant to the installed 3rd-party agent.
    const grant = authority.issueGrant(
      {
        grantId: 'grant-acme-1',
        principalId: 'plugin:acme-quoter@1.0.0',
        boundRole: 'loop:acme-quoter',
        profile: 'third-party',
        allowedSpaces: ['MARKET'],
        allowedNamespaces: ['acme'],
        declaredWrites: validManifest.bus.writes,
        issuedAt: new Date(baseEpoch).toISOString(),
        expiresAt: new Date(baseEpoch + grantTtl).toISOString(),
      },
      policy,
    );

    // 4) Inject status, request, x-acme.quote (accepted) + duplicate origin_key + decision/commitment (refused).
    const statusEnv = makeEnvelope({ eventId: 'evt-1', kind: 'status', origin_key: 'k-status-1', generation: 1 });
    const reqEnv = makeEnvelope({ eventId: 'evt-2', kind: 'request', origin_key: 'k-req-1', generation: 2, reply_to: 'evt-1' });
    const extEnv = makeEnvelope({ eventId: 'evt-3', kind: 'x-acme.quote', origin_key: 'k-ext-1', generation: 3, reply_to: 'evt-2' });
    const dupEnv = makeEnvelope({ eventId: 'evt-1-dup', kind: 'status', origin_key: 'k-status-1', generation: 3 });
    const decEnv = makeEnvelope({ eventId: 'evt-4', kind: 'decision', origin_key: 'k-dec-1', generation: 4, decisionRef: 'decision:d-1' });
    const comEnv = makeEnvelope({ eventId: 'evt-5', kind: 'commitment', origin_key: 'k-com-1', generation: 4 });

    const rStatus = broker.publish(statusEnv, grant, baseEpoch);
    const rReq = broker.publish(reqEnv, grant, baseEpoch + 1000);
    const rExt = broker.publish(extEnv, grant, baseEpoch + 2000);
    const rDup = broker.publish(dupEnv, grant, baseEpoch + 3000);
    const rDec = broker.publish(decEnv, grant, baseEpoch + 4000);
    const rCom = broker.publish(comEnv, grant, baseEpoch + 5000);

    // 5) Verify persisted bus/v1 log + bridged op-context-bus pointers.
    const stored = broker.readSpace('MARKET');
    const opBusItems = readBus(join(ctx.universeRoot, 'state'), 'MARKET');

    // 6) Verify external protocol (A2A/MCP/ACP) coverage and A2A round-trip pointer preservation.
    const interopCov = validateInteropCoverage();
    const a2aWire = mapBusV1ToA2A(reqEnv);
    const roundTrip = mapA2AToBusV1(a2aWire);

    ctx.recorder.event('bus-v1-contract', {
      schemaTitle: schema.title,
      vocabOk,
      lintValid: lintValid.ok,
      lintInvalid: lintInvalid.ok,
      storedCount: stored.length,
      opBusCount: opBusItems.length,
      decCode: rDec.ok ? null : rDec.code,
      comCode: rCom.ok ? null : rCom.code,
      interopOk: interopCov.ok,
      roundTripOk: roundTrip.ok,
    });

    const ok =
      schema.$id === 'https://elanous.dev/schemas/bus-v1.json'
      && vocabOk
      && lintValid.ok === true
      && lintInvalid.ok === false
      && lintInvalid.issues.some((i) => i.code === 'profile-write-forbidden')
      && rStatus.ok && rStatus.status === 'accepted'
      && rReq.ok && rReq.status === 'accepted'
      && rExt.ok && rExt.status === 'accepted'
      && rDup.ok && rDup.status === 'duplicate'
      && !rDec.ok && rDec.code === 'profile-write-forbidden'
      && !rCom.ok && rCom.code === 'profile-write-forbidden'
      && stored.length === 3
      && stored.every((e) => e.evidenceRefs.length === 2 && e.boardRef === 'board:BUS-PUBLIC-CONTRACT')
      && opBusItems.length === 3
      && interopCov.ok === true
      && roundTrip.ok === true
      && canonicalJson(roundTrip.value) === canonicalJson(reqEnv);

    if (ok) return { ok: true };
    return fail(
      'bus/v1 public contract invariant failed',
      JSON.stringify({ vocabOk, lintValid, lintInvalid, rStatus, rReq, rExt, rDup, rDec, rCom, stored: stored.length, opBus: opBusItems.length, interopCov, roundTrip }),
    );
  },
};

const supBusV1Security: SimWorldScenario = {
  id: 'SUP-BUS-V1-SECURITY',
  title: 'bus/v1 security gates (TC #216640): forged signature, role spoof, revoked grant, unowned x-ns, inline body blob, stale generation all refused; coordinator decision accepted',
  async run(ctx) {
    const policy = loadBusV1PermissionsPolicy();
    const authority = new HostGrantAuthority('sim-bus-v1-sec-secret');
    const broker = new BusV1Broker({
      stateRoot: join(ctx.universeRoot, 'state-sec'),
      authority,
      policy,
    });

    const tpGrant = authority.issueGrant(
      {
        grantId: 'grant-tp-sec',
        principalId: 'plugin:acme@1.0.0',
        boundRole: 'loop:acme-quoter',
        profile: 'third-party',
        allowedSpaces: ['MARKET'],
        allowedNamespaces: ['acme'],
        declaredWrites: ['status', 'request', 'x-acme.*'],
        issuedAt: new Date(baseEpoch).toISOString(),
        expiresAt: new Date(baseEpoch + grantTtl).toISOString(),
      },
      policy,
    );

    const coordGrant = authority.issueGrant(
      {
        grantId: 'grant-coord-sec',
        principalId: 'core:coordinator',
        boundRole: 'loop:coordinator',
        profile: 'coordinator',
        allowedSpaces: ['MARKET', 'OP'],
        allowedNamespaces: [],
        declaredWrites: ['decision', 'commitment', 'status'],
        issuedAt: new Date(baseEpoch).toISOString(),
        expiresAt: new Date(baseEpoch + grantTtl).toISOString(),
      },
      policy,
    );

    // 1) Forged signature
    const forgedGrant = { ...tpGrant, signature: '0'.repeat(64) };
    const rForged = broker.publish(makeEnvelope({ eventId: 's-1', origin_key: 'sk-1' }), forgedGrant, baseEpoch);

    // 2) Role spoofing (using tpGrant bound to loop:acme-quoter to emit fromRole=loop:coordinator)
    const rSpoof = broker.publish(
      makeEnvelope({ eventId: 's-2', origin_key: 'sk-2', fromRole: 'loop:coordinator' }),
      tpGrant,
      baseEpoch,
    );

    // 3) Unowned extension namespace
    const rUnownedNs = broker.publish(
      makeEnvelope({ eventId: 's-3', origin_key: 'sk-3', kind: 'x-other.hijack' }),
      tpGrant,
      baseEpoch,
    );

    // 4) Pointer-only violation (raw inline body field)
    const rBlob = broker.publish(
      { ...makeEnvelope({ eventId: 's-4', origin_key: 'sk-4' }), body: 'raw inline blob forbidden' },
      tpGrant,
      baseEpoch,
    );

    // 5) Generation fence: accept gen=5 then refuse stale gen=4 on same correlationId
    const rGen5 = broker.publish(makeEnvelope({ eventId: 's-5', origin_key: 'sk-5', generation: 5 }), tpGrant, baseEpoch);
    const rStale = broker.publish(makeEnvelope({ eventId: 's-6', origin_key: 'sk-6', generation: 4 }), tpGrant, baseEpoch);

    // 6) Host revocation: revoke tpGrant -> immediate refusal
    authority.revokeGrant(tpGrant.grantId);
    const rRevoked = broker.publish(makeEnvelope({ eventId: 's-7', origin_key: 'sk-7', generation: 6 }), tpGrant, baseEpoch);

    // 7) Authorized coordinator writes decision + commitment -> accepted
    const rCoordDec = broker.publish(
      makeEnvelope({
        eventId: 's-8',
        origin_key: 'sk-8',
        fromRole: 'loop:coordinator',
        kind: 'decision',
        generation: 6,
        decisionRef: 'decision:d-42',
      }),
      coordGrant,
      baseEpoch,
    );
    const rCoordCom = broker.publish(
      makeEnvelope({
        eventId: 's-9',
        origin_key: 'sk-9',
        fromRole: 'loop:coordinator',
        kind: 'commitment',
        generation: 7,
      }),
      coordGrant,
      baseEpoch,
    );

    ctx.recorder.event('bus-v1-security', {
      forged: rForged.ok ? null : rForged.code,
      spoof: rSpoof.ok ? null : rSpoof.code,
      unownedNs: rUnownedNs.ok ? null : rUnownedNs.code,
      blob: rBlob.ok ? null : rBlob.code,
      stale: rStale.ok ? null : rStale.code,
      revoked: rRevoked.ok ? null : rRevoked.code,
      coordDecOk: rCoordDec.ok,
      coordComOk: rCoordCom.ok,
      auditTotal: broker.audit().length,
    });

    const ok =
      !rForged.ok && rForged.code === 'invalid-grant-signature'
      && !rSpoof.ok && rSpoof.code === 'role-binding-mismatch'
      && !rUnownedNs.ok && rUnownedNs.code === 'namespace-not-granted'
      && !rBlob.ok && rBlob.code === 'invalid-envelope'
      && rGen5.ok && rGen5.status === 'accepted'
      && !rStale.ok && rStale.code === 'stale-generation'
      && !rRevoked.ok && rRevoked.code === 'grant-revoked'
      && rCoordDec.ok && rCoordDec.status === 'accepted'
      && rCoordCom.ok && rCoordCom.status === 'accepted'
      && broker.readSpace('MARKET').length === 3;

    if (ok) return { ok: true };
    return fail(
      'bus/v1 security gate invariant failed',
      JSON.stringify({ rForged, rSpoof, rUnownedNs, rBlob, rGen5, rStale, rRevoked, rCoordDec, rCoordCom }),
    );
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  supBusV1Contract,
  supBusV1Security,
];
