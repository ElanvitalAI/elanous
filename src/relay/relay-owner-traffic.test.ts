import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateDaemonKeyPair, serverIdFromPublicKey } from './channel.js';
import { connectRelayHost } from './host-connector.js';
import { managedHostAttestationMessage, managedHostKeyProofMessage, type ManagedHostRouteAttestationPayload } from './managed-host-enrollment.js';
import { startRelayServer } from './relay-server.js';
import { createRelayTrafficLedger } from './relay-traffic-ledger.js';

const publicKey = (key: KeyObject) =>
  (key.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');

test('only a listed owner is exempt; a managed member is still capped and cannot impersonate the owner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-owner-traffic-'));
  const store = createRelayTrafficLedger(join(root, 'usage.sqlite'), root);
  const ownerKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(31));
  const memberKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(32));
  const ownerId = serverIdFromPublicKey(ownerKeys.publicKey);
  const memberId = serverIdFromPublicKey(memberKeys.publicKey);
  const ownerSigning = generateKeyPairSync('ed25519');
  const memberSigning = generateKeyPairSync('ed25519');
  const issuer = generateKeyPairSync('ed25519');
  const now = Date.now();
  const relay = startRelayServer({ hostname: '127.0.0.1', port: 0,
    trustedHostKeys: new Map([[ownerId, publicKey(ownerSigning.publicKey)]]),
    hostOwnerMemberIds: new Map([[ownerId, 'listed-owner']]),
    managedHostEnrollment: { issuerPublicKeys: new Map([['test', publicKey(issuer.publicKey)]]) },
    memberRequired: true,
    validateMemberToken: async token => token === 'emt_owner' ? { memberId: 'listed-owner' }
      : token === 'emt_member' ? { memberId: 'ordinary-member' } : null,
    trafficCap: { free: { memberBytesPerMinute: 8, connectionBytesPerMinute: 8 }, exemptListedOwners: true },
    trafficStore: store,
  });
  const attestation: ManagedHostRouteAttestationPayload = {
    schema: 'elanous-relay-host-enroll/v1', issuerId: 'test', serverId: memberId,
    hostSigningPublicKey: publicKey(memberSigning.publicKey), ownerMemberId: 'ordinary-member',
    user: 'member', app: 'notes', nonce: 'owner-traffic-test-nonce',
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
  };
  expect(relay.enrollManagedHost({ attestation,
    issuerSignature: sign(null, managedHostAttestationMessage(attestation), issuer.privateKey).toString('base64url'),
    hostKeyProof: sign(null, managedHostKeyProofMessage(attestation), memberSigning.privateKey).toString('base64url'),
  }).ok).toBe(true);
  let ownerHost: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
  let memberHost: Awaited<ReturnType<typeof connectRelayHost>> | undefined;
  const sockets: WebSocket[] = [];
  const open = (serverId: string, token: string) => new Promise<WebSocket>((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${relay.port}/client?serverId=${serverId}`, [token]);
    sockets.push(socket);
    const timer = setTimeout(() => reject(new Error('client connection timed out')), 3000);
    socket.addEventListener('message', event => {
      if (typeof event.data === 'string' && JSON.parse(event.data).type === 'connected') { clearTimeout(timer); resolve(socket); }
    });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('client socket error')); }, { once: true });
  });
  try {
    ownerHost = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys: ownerKeys,
      hostSigningKey: ownerSigning.privateKey, getMemberToken: () => 'emt_owner', handleRequest: () => undefined });
    memberHost = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys: memberKeys,
      hostSigningKey: memberSigning.privateKey, getMemberToken: () => 'emt_member', handleRequest: () => undefined });
    const owner = await open(ownerId, 'emt_owner');
    const member = await open(memberId, 'emt_member');
    const memberClosed = new Promise<CloseEvent>(resolve => member.addEventListener('close', resolve, { once: true }));
    owner.send(new Uint8Array(9));
    member.send(new Uint8Array(9));
    expect((await memberClosed).code).toBe(1008);
    expect(owner.readyState).toBe(WebSocket.OPEN);
    const deadline = Date.now() + 3000;
    while (relay.trafficUsage('listed-owner')?.ingressBytes !== 9 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    expect(relay.trafficUsage('listed-owner')?.ingressBytes).toBe(9);
    const unauthorized = new WebSocket(`ws://127.0.0.1:${relay.port}/client?serverId=${ownerId}`, ['emt_member']);
    sockets.push(unauthorized);
    const close = await new Promise<CloseEvent>(resolve => unauthorized.addEventListener('close', resolve, { once: true }));
    expect(close.code).toBe(4401);
  } finally {
    for (const socket of sockets) socket.close();
    ownerHost?.close(); memberHost?.close(); relay.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
