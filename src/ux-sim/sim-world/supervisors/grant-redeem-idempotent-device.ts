import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redeemCode, readSeats } from '../../../kit/compute-grant/client.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'grant-redeem-scene-'));
  const store = new GrantStore(':memory:');
  const policy = loadGrantPolicy();
  const provider = Object.keys(policy.llmKeys)[0]!;
  const spec = policy.llmKeys[provider]!;
  const keys: ProviderKeyInfo[] = [];
  const client: LlmKeysClient = {
    async create(k) {
      const hash = `sim-key-${keys.length}`;
      keys.push({ hash, name: k.name, disabled: false, limitUsd: k.limitUsd, usageUsd: 0, expiresAt: k.expiresAt });
      return { hash, key: `sim-secret-${hash}` };
    },
    async list() { return keys; },
    async get(hash) { return keys.find(k => k.hash === hash) ?? null; },
    async disable(hash) { const key = keys.find(k => k.hash === hash); if (key) key.disabled = true; },
    async enable(hash) { const key = keys.find(k => k.hash === hash); if (key) key.disabled = false; },
  };
  const audit: GrantAuditRow[] = [];
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => 'sim-peer', record: row => audit.push(row), llmKeysFor: async () => client });
  const fetchRelay = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: request => relay.handle(request) });
  try {
    // Fixture: two seats are the smallest capacity that shows both a second device and exhaustion.
    const grant = store.createGrant({ label: 'Sim class', provider, secretRef: spec.managementSecret, budgetMicros: 6000000, perSeatMicros: 2000000, expiresAt: '2099-01-01T00:00:00.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
    const code = store.share(grant.id, 2, null).code;
    const path = (device: string) => join(root, device, 'seats.json');
    const requestKeys: string[] = [];
    const capture = async (url: string, init?: RequestInit) => {
      requestKeys.push(JSON.parse(String(init?.body)).redeemKey);
      return fetchRelay(url, init);
    };
    const redeem = (device: string) => redeemCode(code, { relay: 'http://relay.test', install: `sim-install-${device}`, name: device, seatsPath: path(device), fetch: capture, onLlm: async () => ({ ok: true }) });
    const first = await redeem('device-a');
    const held = readSeats(path('device-a'))[0];
    const second = await redeem('device-a');
    const count = () => store.db.query<{ n: number }, []>('SELECT COUNT(*) n FROM compute_grant_seats WHERE revoked_at IS NULL AND released_at IS NULL').get()!.n;
    const afterRepeat = count();
    const third = await redeem('device-b');
    const full = await redeem('device-c');
    const invalid = await redeemCode('!', { install: 'invalid', name: 'invalid', seatsPath: path('invalid') });
    const evidence = { firstOk: first.ok, secondOk: second.ok, thirdOk: third.ok, sameSeat: first.ok && second.ok && first.seat === second.seat, differentSeat: first.ok && third.ok && first.seat !== third.seat, full: full.ok ? 'unexpected-success' : full.message, invalid: invalid.ok ? 'unexpected-success' : invalid.code, afterRepeat, count: count(), keysOff: keys.map(k => k.disabled), retryStored: !!held?.redeemKey, retryReused: requestKeys[0] === held?.redeemKey && requestKeys[0] === requestKeys[1] };
    if (!first.ok || !second.ok || !third.ok || first.seat !== second.seat || first.seat === third.seat || afterRepeat !== 1 || count() !== 2 || keys[0]?.disabled !== true || keys[1]?.disabled !== false || full.ok || full.message !== 'Every seat on this code is taken.' || invalid.ok || invalid.code !== 'invalid-code' || !evidence.retryStored || !evidence.retryReused) return { ok: false, reason: 'redeem-invariant', diff: JSON.stringify(evidence) };
    recorder.event('redeem-invariants', { ...evidence, audit: audit.map(({ event, outcome, code }) => ({ event, outcome, code })) });

    // A separate credits grant exercises the real tree CLI without modifying a user's local AI configuration.
    const plain = store.createGrant({ label: 'Sim credits', provider: 'sim-credit', secretRef: 'sim-secret', budgetMicros: 6000000, perSeatMicros: 2000000, expiresAt: '2099-01-01T00:00:00.000Z', allow: [], runsPerHour: 0, concurrent: 0 });
    const plainCode = store.share(plain.id, 2, null).code;
    const cliRoot = join(root, 'cli');
    const args = ['--config-dir', cliRoot, 'grant', 'redeem', plainCode, '--relay', server.url.origin, '--yes'];
    const options = { mode: 'spawn' as const, stateRoot: cliRoot, configRoot: cliRoot, allowPaths: [['grant', 'redeem']], env: { HOME: cliRoot } };
    const cliFirst = await simCli(args, options);
    const cliSecond = await simCli(args, options);
    const cliRows = store.db.query<{ id: string }, [string]>('SELECT id FROM compute_grant_seats WHERE grant_id = ?').all(plain.id);
    const cliEvidence = { firstExit: cliFirst.exitCode, secondExit: cliSecond.exitCode, seats: cliRows.length };
    if (cliFirst.exitCode !== 0 || cliSecond.exitCode !== 0 || cliRows.length !== 1) return { ok: false, reason: 'cli-redeem', diff: JSON.stringify(cliEvidence) };
    recorder.event('test-universe-cli', cliEvidence);
    return { ok: true };
  } finally { server.stop(true); store.close(); rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRANT-REDEEM-IDEMPOTENT-DEVICE', title: 'Same device retains its seat and retry key', run }];
