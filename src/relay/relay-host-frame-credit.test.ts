import { expect, test } from 'bun:test';
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateDaemonKeyPair, serverIdFromPublicKey } from './channel.js';
import { connectRelayHost } from './host-connector.js';
import { startRelayServer } from './relay-server.js';
import { createRelayTrafficLedger } from './relay-traffic-ledger.js';
import { managedHostAttestationMessage, managedHostKeyProofMessage, type ManagedHostRouteAttestationPayload } from './managed-host-enrollment.js';

function managedFixture(serverId: string, publicKey: string, signingKey: KeyObject) {
  const issuer = generateKeyPairSync('ed25519');
  const issuerKey = (issuer.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  return {
    managedHostEnrollment: { issuerPublicKeys: new Map([['fixture', issuerKey]]) },
    enroll(relay: ReturnType<typeof startRelayServer>) {
      const now = Date.now();
      const attestation: ManagedHostRouteAttestationPayload = {
        schema: 'elanous-relay-host-enroll/v1', issuerId: 'fixture', serverId,
        hostSigningPublicKey: publicKey, ownerMemberId: 'member', user: 'alice', app: 'notes',
        nonce: 'credit-fixture-nonce-000001', issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 900_000).toISOString(),
      };
      const result = relay.enrollManagedHost({ attestation,
        issuerSignature: sign(null, managedHostAttestationMessage(attestation), issuer.privateKey).toString('base64url'),
        hostKeyProof: sign(null, managedHostKeyProofMessage(attestation), signingKey).toString('base64url'),
      });
      if (!result.ok) throw new Error(`fixture enrollment failed: ${result.code}`);
    },
  };
}

test('an updated host waits for per-member credit without closing the public request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-host-credit-'));
  const store = createRelayTrafficLedger(join(root, 'usage.sqlite'), root);
  const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(43));
  const serverId = serverIdFromPublicKey(daemonKeys.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const publicKey = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const fixture = managedFixture(serverId, publicKey, signing.privateKey);
  let now = 0;
  const relay = startRelayServer({ hostname: '127.0.0.1', port: 0, managedHostEnrollment: fixture.managedHostEnrollment, memberRequired: true,
    validateMemberToken: async token => token === 'emt_test' ? { memberId: 'member' } : null,
    publicDomain: 'elanous.app', publicDispatchRoutes: new Map(),
    trafficCap: { free: { memberBytesPerMinute: 8192, connectionBytesPerMinute: 8192 }, pacedHostFrames: true },
    trafficStore: store, trafficNowForTesting: () => now });
  fixture.enroll(relay);
  let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
  try {
    host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys,
      hostSigningKey: signing.privateKey, getMemberToken: () => 'emt_test',
      handleRequest: () => {
        const used = store.read('member', 0);
        const target = 8192 - Math.floor(8192 / 20) - 50;
        store.charge({ memberId: 'member', connectionId: 'filler', minute: 0, direction: 'egress', // 출처: 내부 문서 `FREE-MEMBERSHIP` §1
          bytes: Math.max(0, target - used.ingressBytes - used.egressBytes) });
        return new Response('x'.repeat(120), { headers: { 'content-type': 'application/octet-stream' } });
      } });
    let done = false;
    const response = fetch(`http://127.0.0.1:${relay.port}/file`, { headers: {
      host: 'notes--alice.elanous.app', authorization: 'Bearer emt_test',
    }, signal: AbortSignal.timeout(5000) }).then(async value => { const body = await value.text(); done = true; return { status: value.status, body }; });
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(done).toBe(false);
    expect(host.readyState).toBe(WebSocket.OPEN);
    now += 60_000;
    const result = await response;
    expect(result.status).toBe(200);
    expect(result.body).toBe('x'.repeat(120));
    expect(host.readyState).toBe(WebSocket.OPEN);
  } finally { host?.close(); relay.stop(); rmSync(root, { recursive: true, force: true }); }
});


test('an updated WebSocket client waits for its own ingress credit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-client-credit-'));
  const store = createRelayTrafficLedger(join(root, 'usage.sqlite'), root);
  const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(44));
  const serverId = serverIdFromPublicKey(daemonKeys.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const publicKey = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const fixture = managedFixture(serverId, publicKey, signing.privateKey);
  let now = 0;
  const relay = startRelayServer({ hostname: '127.0.0.1', port: 0, managedHostEnrollment: fixture.managedHostEnrollment, memberRequired: true,
    validateMemberToken: async token => token === 'emt_test' ? { memberId: 'member' } : null,
    trafficCap: { free: { memberBytesPerMinute: 8192, connectionBytesPerMinute: 8192 }, pacedHostFrames: true },
    trafficStore: store, trafficNowForTesting: () => now });
  fixture.enroll(relay);
  let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
  let socket: WebSocket | undefined;
  try {
    host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys,
      hostSigningKey: signing.privateKey, getMemberToken: () => 'emt_test', handleRequest: () => undefined });
    store.charge({ memberId: 'member', connectionId: 'filler', minute: 0, direction: 'egress', bytes: 8192 - Math.floor(8192 / 20) }); // 출처: 내부 문서 `FREE-MEMBERSHIP` §1
    socket = new WebSocket(`ws://127.0.0.1:${relay.port}/client?serverId=${serverId}`, ['emt_test']);
    const messages: Record<string, unknown>[] = [];
    let wake: (() => void) | undefined;
    socket.addEventListener('message', event => {
      if (typeof event.data === 'string') { messages.push(JSON.parse(event.data)); wake?.(); wake = undefined; }
    });
    const next = async () => {
      const deadline = Date.now() + 3000;
      while (!messages.length && Date.now() < deadline) await Promise.race([
        new Promise<void>(resolve => { wake = resolve; }), new Promise<void>(resolve => setTimeout(resolve, 25)),
      ]);
      if (!messages.length) throw new Error('client credit response timed out');
      return messages.shift()!;
    };
    const connected = await next();
    expect(connected.capabilities).toEqual(['client-frame-credit-v1']);
    const first = randomUUID();
    socket.send(JSON.stringify({ type: 'client-frame-credit', requestId: first, bytes: 32, trafficClass: 'bulk' }));
    expect((await next()).status).toBe('wait');
    expect(socket.readyState).toBe(WebSocket.OPEN);
    now = 60_000;
    const second = randomUUID();
    socket.send(JSON.stringify({ type: 'client-frame-credit', requestId: second, bytes: 32, trafficClass: 'bulk' }));
    expect((await next()).status).toBe('granted');
    socket.send(new Uint8Array(32));
    const deadline = Date.now() + 3000;
    while (store.read('member', 1).ingressBytes !== 32 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    expect(store.read('member', 1).ingressBytes).toBe(32);
    expect(socket.readyState).toBe(WebSocket.OPEN);
  } finally { socket?.close(); host?.close(); relay.stop(); rmSync(root, { recursive: true, force: true }); }
});

test('paced public streaming preserves irregular binary chunks across coalescing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-coalesced-stream-'));
  const store = createRelayTrafficLedger(join(root, 'usage.sqlite'), root);
  const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(45));
  const serverId = serverIdFromPublicKey(daemonKeys.publicKey);
  const signing = generateKeyPairSync('ed25519');
  const publicKey = (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const relay = startRelayServer({ hostname: '127.0.0.1', port: 0, trustedHostKeys: new Map([[serverId, publicKey]]),
    hostOwnerMemberIds: new Map([[serverId, 'member']]), memberRequired: true,
    validateMemberToken: async token => token === 'emt_test' ? { memberId: 'member' } : null,
    publicDomain: 'elanous.app', publicServerId: serverId, publicUserId: 'alice',
    trafficCap: { free: { memberBytesPerMinute: 4_000_000, connectionBytesPerMinute: 4_000_000 }, pacedHostFrames: true },
    trafficStore: store });
  let host: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
  try {
    const expected = Uint8Array.from({ length: 130_007 }, (_, i) => i % 251);
    host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys,
      hostSigningKey: signing.privateKey, getMemberToken: () => 'emt_test',
      handleRequest: () => {
        let offset = 0;
        const sizes = [7, 31_999, 2, 64_001, 33_998];
        return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
          if (offset >= expected.length) { controller.close(); return; }
          const end = Math.min(expected.length, offset + (sizes.shift() ?? 4096));
          controller.enqueue(expected.slice(offset, end));
          offset = end;
        } }), { headers: { 'content-type': 'application/octet-stream' } });
      } });
    const deadline = Date.now() + 3000;
    while (!relay.publicHostReady(serverId) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    expect(relay.publicHostReady(serverId)).toBe(true);
    const response = await fetch(`http://127.0.0.1:${relay.port}/file`, { headers: {
      host: 'notes--alice.elanous.app', authorization: 'Bearer emt_test',
    }, signal: AbortSignal.timeout(5000) });
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(expected);
  } finally { host?.close(); relay.stop(); rmSync(root, { recursive: true, force: true }); }
});
