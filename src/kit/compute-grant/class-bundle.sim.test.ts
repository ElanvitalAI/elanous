import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseClassBundle } from '../../ux-sim/sim-world/supervisors/class-code-bundle.js';
import { ClassBundles, classCreditSpecs } from './class-bundle.js';
import { createClassCode } from './cli.js';
import { readSeats, redeemCode, runOnSeat } from './client.js';
import type { LlmKeysClient, ProviderKeyInfo } from './llm-keys.js';
import { loadGrantPolicy } from './policy.js';
import type { GrantProviderAdapter } from './providers.js';
import { makeGrantRelay } from './relay.js';
import { GrantStore } from './store.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

async function exercise(edge?: 'full' | 'expired' | 'setup' | 'recovery' | 'cli', endByGrant?: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'class-bundle-'));
  try { return await exerciseClassBundle(root, edge, endByGrant); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('one public code returns three seats and ends them by code', async () => {
  const result = await exercise();
  expect(result).toMatchObject({
    preview: ['openrouter', 'meshy', 'runpod'], hidden: true,
    providers: ['openrouter', 'meshy', 'runpod'], firstSeats: 3, missing: [],
    sameSeats: true, ended: true, badgesWithdrawn: true, runsRefused: true,
    keyWasLive: true, keysDisabled: true, lateRefused: true,
  });
});

test('grant class --with meshy,runpod issues one redeemable bundle using the default relay', async () => {
  expect(await exercise('cli', true)).toMatchObject({
    firstSeats: 3, providers: [shipped.classDefaultProvider, 'meshy', 'runpod'], missing: [],
    sameSeats: true, keyWasLive: true, keysDisabled: true, ended: true,
    badgesWithdrawn: true, runsRefused: true, restarted: [true, true, true], lateRefused: true,
  });
}, 60_000);

test('failed writes preserve all seats or none, concurrent devices cannot split them, and end survives restart', async () => {
  expect(await exercise('recovery')).toMatchObject({
    residual: [0, 0, 0], competitor: 'seats-full', concurrentCounts: [1, 1, 1],
    firstSeats: 3, retryCounts: [1, 1, 1], preserved: ['openrouter', 'meshy', 'runpod'],
    sameSeats: true, providers: ['openrouter', 'meshy', 'runpod'], ended: true,
    runsRefused: true, restarted: [true, true, true], lateRefused: true,
  });
});

test.each([['full', 'seats-full'], ['expired', 'grant-expired']] as const)(
  'reports a %s member and keeps the other benefits', async (edge, code) => {
    expect(await exercise(edge, true)).toMatchObject({
      firstSeats: 2, providers: ['openrouter', 'runpod'], missing: [{ provider: 'meshy', code }],
      setups: ['openrouter', 'openrouter'], sameSeats: true, ended: true,
    });
  },
);

test('a failed LLM setup returns the LLM seat and keeps both credit seats', async () => {
  expect(await exercise('setup')).toMatchObject({
    firstSeats: 2, providers: ['meshy', 'runpod'], missing: [{ provider: 'openrouter', code: 'setup-failed' }],
    sameSeats: true, keyWasLive: false, keysDisabled: true, runsRefused: true,
  });
});

test('discovers and runs the supervisors scene from its own shards', async () => {
  const root = mkdtempSync(join(tmpdir(), 'class-bundle-world-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'CLASS-CODE-BUNDLE', stateRoot: root,
      runId: 'class-code-bundle', isolate: 'inline', expectBaseFile: null,
    });
    expect(summary.scenarios.map((row) => [row.scenario, row.verdict])).toEqual([['CLASS-CODE-BUNDLE', 'pass']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

// ── «실습 코드 손» additions (OP 12-15 03:3x · #46449 repair): each benefit its own share (대표 12-14 «예산 3분할») · `want` (an app takes
// only what it can put on the device — Atelier takes credits, not a class key seat) · a credit seat really runs its job.
const shipped = loadGrantPolicy();
function bundleWorld(withList: string) {
  const store = new GrantStore(':memory:', () => new Date('2027-01-04T00:30:00Z'));
  const keys = new Map<string, ProviderKeyInfo>();
  const client: LlmKeysClient = {
    async create(key) { const hash = `synthetic-${keys.size}`; keys.set(hash, { ...key, hash, disabled: false, usageUsd: 0 }); return { hash, key: hash }; },
    async list() { return [...keys.values()]; }, async get(hash) { return keys.get(hash) ?? null; },
    async disable(hash) { keys.get(hash)!.disabled = true; }, async enable(hash) { keys.get(hash)!.disabled = false; },
  };
  const meshy: GrantProviderAdapter = { id: 'meshy', run: async () => ({ ok: true, output: { taskId: 't1' }, seconds: 1, costMicros: 10_000 }) };
  const relay = makeGrantRelay({ store, policy: () => shipped, adapters: { meshy }, keyFor: async () => 'k', peer: () => 'p', record() {},
    llmKeysFor: async () => client, now: () => Date.parse('2027-01-04T00:30:00Z') });
  const fetchRelay = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  const spec = shipped.llmKeys.openrouter!;
  // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — two seats · the class key share = the policy's per-seat cap
  const made = createClassCode(store, shipped, spec, { label: 'Synthetic class', provider: 'openrouter', secretRef: spec.managementSecret,
    budgetMicros: spec.maxPerSeatMicros * 2, perSeatMicros: spec.maxPerSeatMicros, expiresAt: '2027-01-04T14:59:59.000Z', validFrom: null,
    keyPrefix: spec.keyNamePrefix, workspace: spec.workspace }, 2, classCreditSpecs(withList, shipped));
  if (!made.ok || !made.code) throw new Error('class did not issue a code');
  const dir = mkdtempSync(join(tmpdir(), 'class-bundle-want-'));
  const seatsPath = (who: string) => join(dir, who, 'seats.json');
  const redeem = (who: string, want?: string[]) => redeemCode(made.code!, { relay: shipped.redeem.defaultRelay!, install: `install-${who}-0000`, name: who,
    seatsPath: seatsPath(who), fetch: fetchRelay, ...(want ? { want } : {}), onLlm: async () => ({ ok: true }) });
  return { store, made, code: made.code, members: new ClassBundles(store).members(made.code), seatsPath, redeem, fetchRelay, dir };
}

test('each benefit has its own per-seat share (meshy=0.60 · runpod at the class share) · a bad or repeated amount writes nothing', () => {
  const w = bundleWorld('meshy=0.60,runpod');
  const [meshyGrant, runpodGrant] = w.members.map((m) => w.store.grant(m.grant_id)!);
  expect(meshyGrant).toMatchObject({ provider: 'meshy', per_seat_micros: 600_000, budget_micros: 1_200_000, secret_ref: 'MESHY_CLASS_API_KEY' });
  // the class Meshy seat runs the photo → 3D job too (GRANT-MESHY-IN-CODEX · #46494), not only text → 3D
  expect(JSON.parse(meshyGrant!.allow_json)).toEqual(['image-to-3d-meshy', 'text-to-3d']);
  expect(runpodGrant).toMatchObject({ provider: 'runpod', per_seat_micros: w.made.grant.per_seat_micros, secret_ref: 'RUNPOD_CLASS_API_KEY' });
  expect(() => classCreditSpecs('meshy=0', shipped)).toThrow(/above zero/);
  expect(() => classCreditSpecs('meshy=0.6,meshy=0.4', shipped)).toThrow(/twice/);
  expect(() => classCreditSpecs('higgsfield=1', shipped)).toThrow(/--with must list/);
  rmSync(w.dir, { recursive: true, force: true });
});

test('desktop redeem: the class key seat ⊕ a Meshy seat · the Meshy seat runs its job on its own share', async () => {
  const w = bundleWorld('meshy=0.60');
  const a = await w.redeem('a');
  expect(a).toMatchObject({ ok: true, llm: { applied: true } });
  const seats = readSeats(w.seatsPath('a'));
  expect(seats).toHaveLength(2);
  const meshySeat = seats.find((s) => s.grant === w.members[0]!.grant_id)!;
  expect((await runOnSeat(meshySeat, 'text-to-3d', { prompt: 'a chair' }, w.fetchRelay)).ok).toBe(true);
  rmSync(w.dir, { recursive: true, force: true });
});

test('an app that wants only credits (Atelier) takes the credit seats, not a class key seat · the desktop on that device later adds the key seat and keeps the same credit seats', async () => {
  const w = bundleWorld('meshy=0.60,runpod=0.40');
  const atelier = await w.redeem('a', ['credits']);
  expect(atelier).toMatchObject({ ok: true });
  expect(atelier.ok && atelier.llm).toBeFalsy();
  expect(w.store.seats(w.made.grant.id)).toHaveLength(0);
  const credit = readSeats(w.seatsPath('a'));
  expect(credit.map((s) => s.grant).sort()).toEqual(w.members.map((m) => m.grant_id).sort());
  expect(await w.redeem('a')).toMatchObject({ ok: true, llm: { applied: true } });
  const after = readSeats(w.seatsPath('a'));
  expect(after).toHaveLength(3);
  for (const s of credit) expect(after.find((x) => x.grant === s.grant)!.seat).toBe(s.seat);
  rmSync(w.dir, { recursive: true, force: true });
});

test('an app that wants nothing the code gives → nothing-wanted · no seat is taken', async () => {
  const w = bundleWorld('meshy=0.60');
  expect(await w.redeem('a', ['llm-relay'])).toMatchObject({ ok: false, code: 'nothing-wanted' });
  expect(w.store.seats(w.made.grant.id)).toHaveLength(0);
  expect(w.store.seats(w.members[0]!.grant_id)).toHaveLength(0);
  rmSync(w.dir, { recursive: true, force: true });
});

// review r1 (#46449): a one-benefit code is the common case — `want` holds there too (no early return past it)
test('a credits-only code (no bundle): an app that wants only a class key → nothing-wanted · no seat · an app that wants credits still gets its seat', async () => {
  const store = new GrantStore(':memory:', () => new Date('2027-01-04T00:30:00Z'));
  const relay = makeGrantRelay({ store, policy: () => shipped, adapters: {}, keyFor: async () => 'k', peer: () => 'p', record() {}, now: () => Date.parse('2027-01-04T00:30:00Z') });
  const fetchRelay = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — one Meshy credits grant, two seats
  const g = store.createGrant({ label: 'Class 3D', provider: 'meshy', secretRef: 'MESHY_CLASS_API_KEY', budgetMicros: 1_200_000, perSeatMicros: 600_000, expiresAt: '2027-01-04T14:59:59.000Z', allow: ['text-to-3d'], runsPerHour: 20, concurrent: 1 });
  const code = store.share(g.id, 2, null).code;
  const dir = mkdtempSync(join(tmpdir(), 'class-bundle-single-'));
  const redeem = (who: string, want: string[]) => redeemCode(code, { relay: shipped.redeem.defaultRelay!, install: `install-${who}-0000`, name: who,
    seatsPath: join(dir, who, 'seats.json'), fetch: fetchRelay, want });
  try {
    expect(await redeem('key-app', ['llm-key'])).toMatchObject({ ok: false, code: 'nothing-wanted' });
    expect(store.seats(g.id)).toHaveLength(0);
    expect(await redeem('atelier', ['credits'])).toMatchObject({ ok: true });
    expect(store.seats(g.id)).toHaveLength(1);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
