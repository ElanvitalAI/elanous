// Real relay process with synthetic enrollment and a shared simulated clock.
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { managedHostAttestationMessage, managedHostKeyProofMessage, type ManagedHostRouteAttestationPayload } from '../../../relay/managed-host-enrollment.js';
import { createNexusRelayMemberVerifier } from '../../../relay/relay-member-verifier.js';
import { createRelayTrafficLedger } from '../../../relay/relay-traffic-ledger.js';
import { loadRelayTrafficCap, startRelayServer } from '../../../relay/relay-server.js';
import { startRelayUsageReporter } from '../../../relay/relay-usage-reporter.js';
import { readRelayUsageCredential } from '../../../relay/relay-usage-credential.js';

type Identity = { name: string; relay: string; user: string; serverId: string; publicKey: string; privateKey: string };
const [root, relayId, memberPort] = process.argv.slice(2);
if (!root || !relayId || !memberPort) throw new Error('missing relay fixture arguments');
const identities = (JSON.parse(readFileSync(join(root, 'identities.json'), 'utf8')) as Identity[]).filter(item => item.relay === relayId);
const members = JSON.parse(readFileSync(join(root, 'members.json'), 'utf8')) as Record<string, { memberId: string; token: string }>;
const owner = identities.find(item => item.name === 'owner');
const issuer = generateKeyPairSync('ed25519');
const issuerKey = (issuer.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
const now = () => Number(readFileSync(join(root, 'clock.txt'), 'utf8'));
const ledger = createRelayTrafficLedger(join(root, `${relayId}.sqlite`), root, relayId, now);
const url = `https://127.0.0.1:${memberPort}`;
const relay = startRelayServer({ hostname: '127.0.0.1', port: 0,
  trustedHostKeys: new Map(owner ? [[owner.serverId, owner.publicKey]] : []),
  hostOwnerMemberIds: new Map(owner ? [[owner.serverId, members.owner!.memberId]] : []),
  managedHostEnrollment: { issuerPublicKeys: new Map([['fixture', issuerKey]]) },
  memberRequired: true, validateMemberToken: createNexusRelayMemberVerifier(url),
  publicDomain: 'elanous.app', publicDispatchRoutes: new Map(owner
    ? [[owner.user, { serverId: owner.serverId, ownerMemberId: members.owner!.memberId }]] : []),
  trafficCap: loadRelayTrafficCap(join(root, `${relayId}-settings.json`)), trafficStore: ledger, trafficNowForTesting: now, globalNearCoordination: true,
});
for (const [index, identity] of identities.entries()) {
  if (identity.name === 'owner') continue;
  const realNow = Date.now();
  const attestation: ManagedHostRouteAttestationPayload = {
    schema: 'elanous-relay-host-enroll/v1', issuerId: 'fixture', serverId: identity.serverId,
    hostSigningPublicKey: identity.publicKey, ownerMemberId: members[identity.name]!.memberId,
    user: identity.user, app: 'notes', nonce: `month-scene-nonce-${relayId}-${String(index).padStart(8, '0')}`,
    issuedAt: new Date(realNow).toISOString(), expiresAt: new Date(realNow + 900_000).toISOString(),
  };
  const key = createPrivateKey({ key: Buffer.from(identity.privateKey, 'base64url'), format: 'der', type: 'pkcs8' });
  const enrolled = relay.enrollManagedHost({ attestation,
    issuerSignature: sign(null, managedHostAttestationMessage(attestation), issuer.privateKey).toString('base64url'),
    hostKeyProof: sign(null, managedHostKeyProofMessage(attestation), key).toString('base64url'),
  });
  if (!enrolled.ok) throw new Error(`managed fixture enrollment failed: ${enrolled.code}`);
}
const credential = readRelayUsageCredential(join(root, 'report-credential'));
if (!credential) throw new Error('synthetic report credential unavailable');
const reporter = startRelayUsageReporter({ nexusUrl: url, credential, ledger,
  canNotifyNear: memberId => relay.canNotifyNear(memberId),
  onNearClaimed: (memberId, month) => relay.notifyClaimedNear(memberId, month) });
// The parent waits for every host's public key after startup and reconnection.
let allReady = false;
const ready = setInterval(() => {
  const current = identities.every(identity => relay.publicHostReady(identity.serverId));
  if (current && !allReady) {
    writeFileSync(join(root, `${relayId}-hosts-ready`), 'ready', { mode: 0o600 });
  } else if (!current && allReady) rmSync(join(root, `${relayId}-hosts-ready`), { force: true });
  allReady = current;
}, 25);
ready.unref();
process.stdout.write(`${relay.port}\n`);
process.on('SIGTERM', () => { clearInterval(ready); reporter.stop(); relay.stop(); process.exit(0); });
