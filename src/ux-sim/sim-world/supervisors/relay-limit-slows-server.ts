// Child process for RELAY-LIMIT-SLOWS-NOT-CUTS. All identities are synthetic.
import { createRelayTrafficLedger } from '../../../relay/relay-traffic-ledger.js';
import { loadRelayTrafficCap, startRelayServer } from '../../../relay/relay-server.js';
import { join } from 'node:path';
import { renameSync, writeFileSync } from 'node:fs';
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { managedHostAttestationMessage, managedHostKeyProofMessage, type ManagedHostRouteAttestationPayload } from '../../../relay/managed-host-enrollment.js';

const [root, serverId, signingPublicKey, privateKeyDer, limitArg, ownerArg] = process.argv.slice(2);
const limit = limitArg === 'old-small' ? 1 : (limitArg === 'paced-small' || limitArg === 'legacy-minute') ? 8192 : limitArg === undefined || limitArg === 'measure-only' || limitArg === 'paced' ? 20 * 1024 * 1024 : Number(limitArg);
if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('invalid fixture limit');
if (!root || !serverId || !signingPublicKey || !privateKeyDer) throw new Error('missing fixture arguments');
const ledger = createRelayTrafficLedger(join(root, 'traffic.sqlite'), root);
const startedAt = Date.now();
let clockOffsetMs = 0;
const issuer = generateKeyPairSync('ed25519');
const issuerPublicKey = (issuer.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
const hostPrivateKey = createPrivateKey({ key: Buffer.from(privateKeyDer, 'base64url'), format: 'der', type: 'pkcs8' });
const capFile = join(root, 'traffic-config.json');
writeFileSync(capFile, JSON.stringify(limitArg === 'measure-only' ? { mode: 'measure-only' } : {
  free: { memberBytesPerMinute: limit, connectionBytesPerMinute: limit },
  ...(limitArg === '1' ? { localizedRefusals: true, exemptListedOwners: true } : {}),
  ...(['paced', 'paced-small'].includes(limitArg ?? '') ? { pacedHostFrames: true } : {}),
}), { mode: 0o600 });
const trafficCap = loadRelayTrafficCap(capFile);
const relay = startRelayServer({
  hostname: '127.0.0.1', port: 0,
  trustedHostKeys: ownerArg === 'owner' ? new Map([[serverId, signingPublicKey]]) : new Map(),
  hostOwnerMemberIds: ownerArg === 'owner' ? new Map([[serverId, 'fixture-member']]) : new Map(),
  managedHostEnrollment: { issuerPublicKeys: new Map([['fixture', issuerPublicKey]]) },
  memberRequired: true,
  validateMemberToken: async token => token === 'emt_fixture' ? { memberId: 'fixture-member' } : null,
  publicDomain: 'elanous.app', ...(ownerArg === 'owner' ? { publicServerId: serverId, publicUserId: 'alice' } : { publicDispatchRoutes: new Map() }),
  trafficCap,
  trafficStore: ledger,
  // A simulated minute takes 22 real seconds. This keeps the existing 1 MiB/s guard in force.
  trafficNowForTesting: () => Math.floor((Date.now() - startedAt) / 22_000) * 60_000 + clockOffsetMs,
});
const attestation: ManagedHostRouteAttestationPayload = {
  schema: 'elanous-relay-host-enroll/v1', issuerId: 'fixture', serverId, hostSigningPublicKey: signingPublicKey,
  ownerMemberId: 'fixture-member', user: 'alice', app: 'notes', nonce: 'synthetic-nonce-0000001',
  issuedAt: new Date(startedAt).toISOString(), expiresAt: new Date(startedAt + 900_000).toISOString(),
};
if (ownerArg !== 'owner') {
  const enrollment = relay.enrollManagedHost({ attestation,
    issuerSignature: sign(null, managedHostAttestationMessage(attestation), issuer.privateKey).toString('base64url'),
    hostKeyProof: sign(null, managedHostKeyProofMessage(attestation), hostPrivateKey).toString('base64url'),
  });
  if (!enrollment.ok) throw new Error(`synthetic enrollment rejected: ${enrollment.code}`);
}
const readyTimer = setInterval(() => {
  if (relay.publicHostReady(serverId)) {
    writeFileSync(join(root, 'host-ready'), 'ready', { mode: 0o600 });
    clearInterval(readyTimer);
  }
}, 25);
readyTimer.unref();
process.stdout.write(`${relay.port}\n`);
process.stdin.setEncoding('utf8');
process.stdin.on('data', data => {
  if (String(data).includes('advance')) clockOffsetMs += 60_000;
  if (String(data).includes('stats')) {
    const next = join(root, 'pacing-stats.json.tmp');
    writeFileSync(next, JSON.stringify(relay.trafficPacingStats()), { mode: 0o600 });
    renameSync(next, join(root, 'pacing-stats.json'));
  }
});
process.on('SIGTERM', () => { relay.stop(); process.exit(0); });
