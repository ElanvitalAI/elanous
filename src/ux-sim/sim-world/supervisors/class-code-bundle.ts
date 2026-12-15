import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ClassBundles, classCreditSpecs } from '../../../kit/compute-grant/class-bundle.js';
import { createClassCode, endClassSession } from '../../../kit/compute-grant/cli.js';
import { previewCode, readSeats, redeemCode, seatBadge, seatsFile } from '../../../kit/compute-grant/client.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

export async function exerciseClassBundle(root: string, edge?: 'full' | 'expired' | 'setup', endByGrant = false) {
  mkdirSync(root, { recursive: true });
  const policy = loadGrantPolicy();
  const provider = 'openrouter';
  const spec = policy.llmKeys[provider]!;
  const credits = classCreditSpecs('meshy,runpod', policy);
  const msPerDay = 24 * 60 * 60 * 1000;
  const now = () => new Date('2027-01-04T00:30:00Z');
  const store = new GrantStore(join(root, 'grant.db'), now);
  const keys = new Map<string, ProviderKeyInfo>();
  const client: LlmKeysClient = {
    async create(key) {
      const hash = `synthetic-${keys.size}`;
      keys.set(hash, { ...key, hash, disabled: false, usageUsd: 0 });
      return { hash, key: hash };
    },
    async list() { return [...keys.values()]; },
    async get(hash) { return keys.get(hash) ?? null; },
    async disable(hash) { keys.get(hash)!.disabled = true; },
    async enable(hash) { keys.get(hash)!.disabled = false; },
  };
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null,
    peer: () => 'test-student', record() {}, llmKeysFor: async () => client, now: () => now().getTime() });
  const base = policy.redeem.defaultRelay!;
  const fetchRelay = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  try {
    const made = createClassCode(store, policy, spec, {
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
    const first = await redeem();
    if (!first.ok) throw new Error(first.message);
    const seatsBefore = readSeats(path).map((seat) => seat.seat);
    const second = await redeem();
    if (!second.ok) throw new Error(second.message);
    const held = readSeats(path);
    const providers = await Promise.all(held.map(async (seat) => {
      const response = await fetchRelay(`${base}/v1/grant/me`, { headers: { authorization: `Bearer ${seat.token}` } });
      const body = await response.json() as { badge?: { provider: string } };
      return body.badge?.provider;
    }));
    const keyWasLive = [...keys.values()].some((key) => !key.disabled);
    const stopped = await endClassSession({ store, grantId: endByGrant ? made.grant.id : code,
      keysClient: async () => client, auditPath: join(root, 'audit.jsonl') });
    const after = await Promise.all(held.map((seat) => seatBadge(seat, fetchRelay, now)));
    const refused = await Promise.all(held.map((seat) => fetchRelay(`${base}/v1/grant/run`, { method: 'POST',
      headers: { authorization: `Bearer ${seat.token}` }, body: JSON.stringify({ job: seat.jobs[0] }) })));
    const late = await redeem();
    return {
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
    const full = await exerciseClassBundle(join(universeRoot, 'bundle'));
    const partial = await exerciseClassBundle(join(universeRoot, 'partial'), 'full', true);
    recorder.event('bundle-redeemed-and-ended', full);
    recorder.event('full-member-reported', partial);
    if (full.firstSeats !== 3 || full.providers.join(',') !== 'openrouter,meshy,runpod' ||
        full.missing.length || !full.sameSeats || !full.ended || !full.badgesWithdrawn ||
        !full.runsRefused || !full.keyWasLive || !full.keysDisabled || !full.lateRefused ||
        partial.firstSeats !== 2 || partial.missing[0]?.provider !== 'meshy' || !partial.sameSeats || !partial.ended) {
      return { ok: false, reason: 'class bundle contract', diff: JSON.stringify({ full, partial }) };
    }
    return { ok: true };
  },
}];
