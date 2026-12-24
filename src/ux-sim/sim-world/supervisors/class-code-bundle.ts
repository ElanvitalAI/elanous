import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, type ClassLlmSetup } from '../../../kit/compute-grant/codex-setup.js';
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
    let setup: ClassLlmSetup | undefined;
    const home = join(root, 'student-home');
    const codex = { home, platform: process.platform, env: edge === 'setup' ? { CODEX_HOME: join(root, 'missing-codex-home') } : {} };
    const redeem = () => redeemCode(code, { relay: base, install: 'student-device', name: 'Student', seatsPath: path, fetch: fetchRelay,
      onLlm: async (llm, ctx) => {
        setups.push(llm.provider);
        setup = llm;
        return applyClassLlm(llm, codex, ctx.grant);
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
    const statePath = codexClassStatePath(home, codex.env);
    const configPath = codexConfigPath(home, codex.env);
    const envPath = codexEnvPath(home, codex.env);
    const config = existsSync(configPath) ? Bun.TOML.parse(readFileSync(configPath, 'utf8')) as any : null;
    const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : null;
    const llmSetupComplete = !!setup && !!config && state?.owner === first.seats[0]?.grant &&
      config.model_providers?.[setup.providerId]?.env_key === setup.envKey &&
      config.model_provider === setup.providerId && config.model === setup.model &&
      existsSync(envPath) && readFileSync(envPath, 'utf8').split('\n').includes(`${setup.envKey}=${setup.key}`);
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
      answerKinds: first.seats.map((seat) => seat.benefit?.kind),
      answerGrants: first.seats.map((seat) => seat.grant),
      secondAnswerSeats: second.seats.map((seat) => `${seat.grant}:${seat.seat}`),
      firstAnswerSeats: first.seats.map((seat) => `${seat.grant}:${seat.seat}`),
      memberGrants: ids, llmApplied: first.llm?.applied, llmSetupComplete,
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
    const expired = await exerciseClassBundle(join(universeRoot, 'expired'), 'expired');
    const cli = await exerciseClassBundle(join(universeRoot, 'cli'), 'cli', true);
    recorder.event('bundle-redeemed-and-ended', full);
    recorder.event('full-member-reported', partial);
    recorder.event('expired-member-reported', expired);
    recorder.event('cli-relay-roundtrip', cli);
    const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    // C1: the actual CLI mints a single code whose one redeem answer names each grant and benefit.
    if (cli.firstSeats !== 3 || !equal(cli.answerKinds, ['provider-credential', 'credits', 'credits']) ||
        !equal(cli.answerGrants, cli.memberGrants) || new Set(cli.answerGrants).size !== 3 || cli.missing.length)
      return { ok: false, reason: 'C1: CLI bundle redeem answer', diff: JSON.stringify(cli) };
    // E2: compare the answer's grant/seat pairs, not merely the locally cached seat count.
    if (!equal(cli.firstAnswerSeats, cli.secondAnswerSeats) || cli.firstAnswerSeats.length !== 3)
      return { ok: false, reason: 'E2: repeated device redeem', diff: JSON.stringify(cli) };
    // C2: exercise both code and grant targets, then try every held seat.
    if (!full.ended || !full.runsRefused || !full.badgesWithdrawn || !cli.ended || !cli.runsRefused || !cli.badgesWithdrawn)
      return { ok: false, reason: 'C2: bundle withdrawal', diff: JSON.stringify({ full, cli }) };
    // U1: CLI issuance, real relay redeem and /me, then end by grant in the isolated universe.
    if (cli.firstSeats !== 3 || !equal(cli.providers, [loadGrantPolicy().classDefaultProvider, 'meshy', 'runpod']) ||
        !cli.ended || !cli.badgesWithdrawn || !cli.runsRefused)
      return { ok: false, reason: 'U1: CLI to relay roundtrip', diff: JSON.stringify(cli) };
    // E1: independently test full and expired pools and the real completed device setup.
    for (const [label, result, code] of [['full', partial, 'seats-full'], ['expired', expired, 'grant-expired']] as const) {
      if (result.firstSeats !== 2 || !equal(result.providers, ['openrouter', 'runpod']) ||
          !equal(result.missing, [{ provider: 'meshy', code }]) || !result.llmApplied || !result.llmSetupComplete ||
          !equal(result.answerKinds, ['provider-credential', 'credits']))
        return { ok: false, reason: `E1: ${label} member`, diff: JSON.stringify(result) };
    }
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
