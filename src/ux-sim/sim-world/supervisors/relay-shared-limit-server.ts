// Separate real relay process for the shared-member and restart scenario.
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { managedHostAttestationMessage, managedHostKeyProofMessage, type ManagedHostRouteAttestationPayload } from '../../../relay/managed-host-enrollment.js';
import { startRelayServer } from '../../../relay/relay-server.js';
import { createRelayTrafficLedger } from '../../../relay/relay-traffic-ledger.js';

type Entry = { serverId: string; publicKey: string; privateKey: string; user: string; member: string; owner?: boolean };
const root = process.argv[2];
if (!root) throw new Error('missing shared scenario root');
const entries = JSON.parse(readFileSync(join(root, 'fixture.json'), 'utf8')) as Entry[];
const owner = entries.find(entry => entry.owner);
if (!owner) throw new Error('missing synthetic owner');
const issuer = generateKeyPairSync('ed25519');
const issuerKey = (issuer.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
const store = createRelayTrafficLedger(join(root, 'usage.sqlite'), root);
const relay = startRelayServer({ hostname: '127.0.0.1', port: 0,
  trustedHostKeys: new Map([[owner.serverId, owner.publicKey]]), hostOwnerMemberIds: new Map([[owner.serverId, owner.member]]),
  managedHostEnrollment: { issuerPublicKeys: new Map([['fixture', issuerKey]]) },
  memberRequired: true, validateMemberToken: async token => {
    const memberId = token === 'emt_member' ? 'shared-member' : token === 'emt_other' ? 'other-member' : token === 'emt_owner' ? 'listed-owner' : undefined;
    return memberId ? { memberId } : null;
  },
  publicDomain: 'elanous.app', publicDispatchRoutes: new Map([[owner.user, { serverId: owner.serverId, ownerMemberId: owner.member }]]),
  trafficCap: { free: { memberBytesPerMinute: 100_000, connectionBytesPerMinute: 100_000 }, pacedHostFrames: true },
  trafficStore: store, trafficNowForTesting: () => Number(readFileSync(join(root, 'clock.txt'), 'utf8')),
});
for (const [index, entry] of entries.entries()) {
  if (entry.owner) continue;
  const now = Date.now();
  const attestation: ManagedHostRouteAttestationPayload = {
    schema: 'elanous-relay-host-enroll/v1', issuerId: 'fixture', serverId: entry.serverId,
    hostSigningPublicKey: entry.publicKey, ownerMemberId: entry.member, user: entry.user, app: 'notes',
    nonce: `shared-fixture-nonce-${String(index).padStart(8, '0')}`,
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 900_000).toISOString(),
  };
  const hostKey = createPrivateKey({ key: Buffer.from(entry.privateKey, 'base64url'), format: 'der', type: 'pkcs8' });
  const result = relay.enrollManagedHost({ attestation,
    issuerSignature: sign(null, managedHostAttestationMessage(attestation), issuer.privateKey).toString('base64url'),
    hostKeyProof: sign(null, managedHostKeyProofMessage(attestation), hostKey).toString('base64url'),
  });
  if (!result.ok) throw new Error(`synthetic host enrollment failed: ${result.code}`);
}
const readyTimer = setInterval(() => {
  if (entries.every(entry => relay.publicHostReady(entry.serverId))) {
    writeFileSync(join(root, 'all-hosts-ready'), 'ready', { mode: 0o600 });
    clearInterval(readyTimer);
  }
}, 25);
readyTimer.unref();
process.stdin.setEncoding('utf8');
process.stdin.on('data', data => {
  if (String(data).includes('stats')) {
    const next = join(root, 'shared-stats.json.tmp');
    writeFileSync(next, JSON.stringify(relay.trafficPacingStats()), { mode: 0o600 });
    renameSync(next, join(root, 'shared-stats.json'));
  }
});
process.stdout.write(`${relay.port}\n`);
process.on('SIGTERM', () => { relay.stop(); process.exit(0); });
