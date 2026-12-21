import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClassBundles, classCreditSpecs } from '../../../kit/compute-grant/class-bundle.js';
import { createClassCode, endClassSession, grantDbPath } from '../../../kit/compute-grant/cli.js';
import { previewCode, readSeats, redeemCode, seatBadge, seatsFile } from '../../../kit/compute-grant/client.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { makeLlmRelay } from '../../../kit/compute-grant/llm-relay.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export async function exerciseClassBundle(root: string, edge?: 'full' | 'expired' | 'setup' | 'recovery' | 'cli', endByGrant = false) {
  mkdirSync(root, { recursive: true });
  const policy = loadGrantPolicy();
  const provider = edge === 'cli' ? policy.classDefaultProvider! : 'openrouter';
  const spec = policy.llmKeys[provider]!;
  const credits = classCreditSpecs('meshy,runpod', policy);
  const msPerDay = 24 * 60 * 60 * 1000;
  const now = () => new Date('2027-01-04T00:30:00Z');
  const db = edge === 'cli' ? grantDbPath(root) : join(root, 'grant.db');
  let issued: { grant: string; codeFile: string } | undefined;
  if (edge === 'cli') {
    const secrets = Object.fromEntries([spec.managementSecret, ...credits.map(c => c.secretRef)].map(id => [id, 'fixture']));
    writeFileSync(join(root, 'secrets.json'), JSON.stringify({ version: 1, secrets }), { mode: 0o600 });
    const result = await simCli(['--config-dir', root, 'grant', 'class', '--workspace', 'default',
      '--with', 'meshy,runpod', '--seats', '1', '--per-seat-limit', '1', '--valid-until', '2099-01-01', '--json'],
      { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['grant', 'class']], env: { HOME: root } });
    if (result.exitCode !== 0) throw new Error(result.stderr);
    issued = JSON.parse(result.stdout);
  }
  let store = new GrantStore(db, now);
  const keys = new Map<string, ProviderKeyInfo>();
  let duringMint: (() => Promise<void>) | undefined;
  const client: LlmKeysClient = {
    async create(key) {
      const compete = duringMint;
      duringMint = undefined;
      await compete?.();
      const hash = `synthetic-${keys.size}`;
      keys.set(hash, { ...key, hash, disabled: false, usageUsd: 0 });
      return { hash, key: hash };
    },
    async list() { return [...keys.values()]; },
    async get(hash) { return keys.get(hash) ?? null; },
    async disable(hash) { keys.get(hash)!.disabled = true; },
    async enable(hash) { keys.get(hash)!.disabled = false; },
  };
  const connect = () => makeGrantRelay({ store,
    llm: makeLlmRelay({ store, policy: () => policy, llmKeysFor: async () => client, record() {}, now: () => now().getTime() }), policy: () => policy, adapters: {}, keyFor: async () => null,
    peer: () => 'test-student', record() {}, llmKeysFor: async () => client, now: () => now().getTime() });
  let relay = connect();
  const base = policy.redeem.defaultRelay!;
  const fetchRelay = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  try {
    const made = issued ? { ok: true as const, grant: store.grant(issued.grant)!,
      code: readFileSync(issued.codeFile, 'utf8').split('\n')[0] } : createClassCode(store, policy, spec, {
      label: 'Synthetic class', provider, secretRef: spec.managementSecret, budgetMicros: spec.maxPerSeatMicros,
      perSeatMicros: spec.maxPerSeatMicros, expiresAt: new Date(now().getTime() + msPerDay).toISOString(),
      validFrom: null, keyPrefix: spec.keyNamePrefix, workspace: spec.workspace,
    }, 1, credits);
    if (!made.ok || !made.code) throw new Error('class did not issue a code');
    const code = made.code;
    const bundles = new ClassBundles(store);
    const [meshy] = bundles.members(code);
    if (!meshy) throw new Error('class did not make a Meshy seat pool');
    if (edge === 'full') {
      if (!store.redeem(meshy.code, 'other-device', 'Another student').ok) throw new Error('fixture did not fill Meshy');
    }
    if (edge === 'expired') {
      store.db.query('UPDATE compute_grants SET expires_at = ? WHERE id = ?').run(now().toISOString(), meshy.grant_id);
    }
    const path = seatsFile(root);
    const preview = await previewCode(code, { relay: base, fetch: fetchRelay, seatsPath: path });
    const hidden = await previewCode(meshy.code, { relay: base, fetch: fetchRelay });
    const setups: string[] = [];
    const redeem = () => redeemCode(code, { relay: base, install: 'student-device', name: 'Student', seatsPath: path, fetch: fetchRelay,
      onLlm: async (llm) => {
        setups.push(llm.provider);
        return edge === 'setup' ? { ok: false, detail: 'synthetic setup failure' } : { ok: true };
      } });
    const ids = bundles.grantIds(code);
    const counts = () => ids.map((id) => store.seats(id).length);
    const failWrite = async (operation: 'INSERT' | 'UPDATE') => {
      store.db.exec(`CREATE TEMP TRIGGER fail_last BEFORE ${operation} ON compute_grant_seats
        WHEN NEW.grant_id = (SELECT member_grant FROM compute_class_bundle_members ORDER BY rowid DESC LIMIT 1)
        BEGIN SELECT RAISE(ABORT, 'synthetic seat write failure'); END`);
      try {
        const result = await redeem();
        if (result.ok) throw new Error('Faulted redeem succeeded');
        return counts();
      } finally { store.db.exec('DROP TRIGGER fail_last'); }
    };
    let competitor: string | undefined;
    const residual = edge === 'recovery' ? await failWrite('INSERT') : undefined;
    if (edge === 'recovery') {
      // A different device competes for the last place while the first key is still being minted.
      duringMint = async () => {
        const other = await redeemCode(code, { relay: base, install: 'other-device', name: 'Other',
          seatsPath: seatsFile(join(root, 'other')), fetch: fetchRelay, onLlm: async () => ({ ok: true }) });
        competitor = other.ok ? 'accepted' : other.code;
      };
    }
    const first = await redeem();
    if (!first.ok) throw new Error(first.message);
    const seatsBefore = readSeats(path).map((seat) => seat.seat);
    const concurrentCounts = counts();
    const retryCounts = edge === 'recovery' ? await failWrite('UPDATE') : undefined;
    const heldProviders = async () => Promise.all(readSeats(path).map(async (seat) => {
      const response = await fetchRelay(`${base}/v1/grant/me`, { headers: { authorization: `Bearer ${seat.token}` } });
      const body = await response.json() as { badge?: { provider: string } };
      return body.badge?.provider;
    }));
    const preserved = edge === 'recovery' ? await heldProviders() : undefined;
    const second = await redeem();
    if (!second.ok) throw new Error(second.message);
    const held = readSeats(path);
    const providers = await heldProviders();
    const keyWasLive = [...keys.values()].some((key) => !key.disabled);
    const stopped = await endClassSession({ store, grantId: endByGrant ? made.grant.id : code,
      keysClient: async () => client, auditPath: join(root, 'audit.jsonl') });
    const after = await Promise.all(held.map((seat) => seatBadge(seat, fetchRelay, now)));
    const refused = await Promise.all(held.map((seat) => fetchRelay(`${base}/v1/grant/run`, { method: 'POST',
      headers: { authorization: `Bearer ${seat.token}` }, body: JSON.stringify({ job: seat.jobs[0] }) })));
    store.close();
    store = new GrantStore(db, now);
    relay = connect();
    const restarted = await Promise.all(held.map(async (seat) => {
      const badge = await seatBadge(seat, fetchRelay, now);
      const run = await fetchRelay(`${base}/v1/grant/run`, { method: 'POST',
        headers: { authorization: `Bearer ${seat.token}` }, body: JSON.stringify({ job: seat.jobs[0] }) });
      return badge.ok && badge.badge.ended === 'withdrawn' && run.status === 403;
    }));
    const late = await redeem();
    return {
      residual, competitor, concurrentCounts, retryCounts, preserved, restarted,
      preview: preview.ok ? preview.offers?.map((offer) => offer.provider) : [],
      hidden: !hidden.ok, firstSeats: first.seats.length, providers,
      missing: first.missing.map(({ provider, code }) => ({ provider, code })), setups,
      sameSeats: JSON.stringify(seatsBefore) === JSON.stringify(held.map((seat) => seat.seat)),
      ended: stopped.exitCode === 0 && stopped.codes === 3,
      badgesWithdrawn: after.every((result) => result.ok && result.badge.ended === 'withdrawn'),
      runsRefused: refused.every((response) => response.status === 403),
      keyWasLive, keysDisabled: [...keys.values()].every((key) => key.disabled),
      lateRefused: !late.ok && late.code === 'code-revoked',
    };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CODE-BUNDLE', title: 'One class code, three benefits, one withdrawal',
  async run({ universeRoot, recorder }) {
    const full = await exerciseClassBundle(join(universeRoot, 'bundle'), 'recovery');
    const partial = await exerciseClassBundle(join(universeRoot, 'partial'), 'full', true);
    recorder.event('bundle-redeemed-and-ended', full);
    recorder.event('full-member-reported', partial);
    if (full.residual?.join() !== '0,0,0' || full.competitor !== 'seats-full' ||
        full.concurrentCounts.join() !== '1,1,1' || full.retryCounts?.join() !== '1,1,1' ||
        full.preserved?.join() !== 'openrouter,meshy,runpod' || !full.restarted.every(Boolean) ||
        full.firstSeats !== 3 || full.providers.join(',') !== 'openrouter,meshy,runpod' ||
        full.missing.length || !full.sameSeats || !full.ended || !full.badgesWithdrawn ||
        !full.runsRefused || !full.keyWasLive || !full.keysDisabled || !full.lateRefused ||
        partial.firstSeats !== 2 || partial.missing[0]?.provider !== 'meshy' || !partial.sameSeats || !partial.ended) {
      return { ok: false, reason: 'class bundle contract', diff: JSON.stringify({ full, partial }) };
    }
    return { ok: true };
  },
}];
