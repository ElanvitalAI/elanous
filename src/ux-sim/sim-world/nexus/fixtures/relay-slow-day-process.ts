// A real relay ledger and meter in a separate process; the parent controls only transport and clock.
import { generateKeyPairSync, sign } from 'node:crypto';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { challengeMessage, serverIdFromPublicKey } from '../../../../relay/channel.js';
import { createRelayTrafficLedger } from '../../../../relay/relay-traffic-ledger.js';
import { createRelayTrafficMeter, startRelayServer } from '../../../../relay/relay-server.js';
import { startRelayUsageReporter } from '../../../../relay/relay-usage-reporter.js';

const [root, relayId, origin, memberId = 'member-c'] = process.argv.slice(2) as [string, string, string, string?];
let now = Date.parse('2026-12-29T03:00:00Z');
const ledger = createRelayTrafficLedger(join(root, `${relayId}.sqlite`), root, relayId, () => now);
ledger.charge({ memberId, connectionId: 'seed', minute: Math.floor(now / 60_000), direction: 'ingress', bytes: 10 });
// source: 내부 문서 `nexus-backend-in-a-box` — small fixture values exercise the two slow rates.
const meter = createRelayTrafficMeter({ free: { memberBytesPerMinute: 1000, connectionBytesPerMinute: 1000,
  monthBytes: 10, slowBytesPerSecond: 10, slowBurstBytes: 10, slowDayBytes: 5, slowestBytesPerSecond: 1 } }, () => now, ledger);
const sharedMeter = createRelayTrafficMeter({ free: { memberBytesPerMinute: 1000, connectionBytesPerMinute: 1000,
  monthBytes: 10, slowBytesPerSecond: 10, slowBurstBytes: 2, slowDayBytes: 4, slowestBytesPerSecond: 1 } }, () => now, ledger);
let lastNotice: string | null = null;
sharedMeter.onNotice((id, state) => { if (id === memberId) lastNotice = state; });
const signing = generateKeyPairSync('ed25519');
const publicKey = signing.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
const hostKey = generateKeyPairSync('x25519');
const serverId = serverIdFromPublicKey(new Uint8Array(hostKey.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
const relay = startRelayServer({
  hostname: '127.0.0.1',
  port: 0,
  trustedHostKeys: new Map([[serverId, publicKey]]),
  hostOwnerMemberIds: new Map([[serverId, memberId]]),
  memberRequired: true,
  validateMemberToken: async token => token === 'emt_valid' ? { memberId } : null,
  trafficCap: { free: { memberBytesPerMinute: 1000, connectionBytesPerMinute: 1000,
    monthBytes: 10, slowBytesPerSecond: 10, slowBurstBytes: 10, slowDayBytes: 5, slowestBytesPerSecond: 1 } },
  trafficStore: ledger,
  trafficNowForTesting: () => now,
});
const reporter = startRelayUsageReporter({ nexusUrl: 'https://example.invalid', credential: 'eru_' + 'a'.repeat(32), ledger,
  fetcher: ((url: string | URL | Request, init?: RequestInit) => fetch(new URL(new URL(String(url)).pathname, origin), init)) as typeof fetch });
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const command = JSON.parse(line) as { id: number; op: string; nonce?: string };
    try {
      let value: unknown;
      if (command.op === 'offline') {
        await reporter.synchronize(memberId, '2026-12-29');
        value = ledger.slowDayLocalOnly();
      } else if (command.op === 'server-info') {
        value = { port: relay.port, serverId, publicKey };
      } else if (command.op === 'sign-challenge') {
        value = sign(null, challengeMessage(serverId, command.nonce ?? ''), signing.privateKey).toString('base64url');
      } else if (command.op === 'slow-state') {
        value = { slowUntil: sharedMeter.slowUntil(memberId) ?? null, notice: lastNotice };
      } else if (command.op === 'charge') {
        value = meter.charge(memberId, relayId, 2);
      } else if (command.op === 'charge-shared-2') {
        value = sharedMeter.charge(memberId, `${relayId}-shared`, 2);
      } else if (command.op === 'charge-shared-1') {
        value = sharedMeter.charge(memberId, `${relayId}-shared`, 1);
      } else if (command.op === 'advance-1s') {
        now += 1000;
        value = now;
      } else if (command.op === 'sync-shared') {
        await reporter.synchronize(memberId, '2026-12-29', 4, 2);
        value = ledger.slowDayLeaseRemaining(memberId, Math.floor(now / 60_000)) ?? null;
      } else if (command.op === 'usage') {
        value = ledger.slowDayUsage(memberId, Math.floor(now / 60_000));
      } else if (command.op === 'flush') {
        now += 60_000; // source: 내부 문서 `nexus-backend-in-a-box` — reports seal at most once per member per minute.
        await reporter.flush();
        value = ledger.reportedUsage(memberId, '2026-12').pendingBytes;
      } else if (command.op === 'close') {
        process.stdout.write(JSON.stringify({ id: command.id, value: true }) + '\n');
        break;
      } else throw new Error('unknown relay fixture command');
      process.stdout.write(JSON.stringify({ id: command.id, value }) + '\n');
    } catch (error) {
      process.stdout.write(JSON.stringify({ id: command.id, error: String(error) }) + '\n');
      process.exitCode = 1;
      break;
    }
  }
} finally {
  relay.stop();
  reporter.stop();
  ledger.close();
}
// Close the fixture after its SQLite handle is closed; Bun's HTTP keep-alive can otherwise keep stdin alive.
process.exit(Number(process.exitCode ?? 0));
