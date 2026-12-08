import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadDesktopAppsPolicy } from '../../nexus/apps/app-catalog.js';
import { publishAppFolder } from './app-share.js';
import { redeemAppCode } from './client.js';
import { loadGrantPolicy } from './policy.js';
import { makeGrantRelay, REFUSAL_TEXT } from './relay.js';
import { GrantStore } from './store.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const manifest = { id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor', description: 'Take a photo.', permissions: ['camera'], entry: 'https://photo-booth--kd.elanous.app/' };
const RELAY = 'https://relay.test';

function world(now = () => new Date('2026-12-06T12:00:00Z')) {
  const root = mkdtempSync(join(tmpdir(), 'app-share-'));
  roots.push(root);
  const folder = join(root, 'photo-booth');
  mkdirSync(folder);
  writeFileSync(join(folder, 'elanous-app.json'), JSON.stringify(manifest));
  const store = new GrantStore(':memory:', now);
  const relay = makeGrantRelay({ store, policy: loadGrantPolicy, adapters: {}, keyFor: async () => null, peer: () => '10.0.0.1', record: () => {} });
  const fetch = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  return { root, folder, store, fetch };
}

test('publish → code · link · deep link; the same door previews and redeems the app (no token) · one install = one seat', async () => {
  const w = world();
  const r = publishAppFolder(w.folder, { store: w.store, policy: loadDesktopAppsPolicy(), base: RELAY, from: 'KD class', seats: 1 });
  if (!r.ok) throw new Error(r.error);
  expect(r.share.code).toMatch(/^ELN-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  expect([r.link, r.deepLink]).toEqual([`${RELAY}/g/${r.share.code}`, `elanous://grant/${r.share.code}?relay=${encodeURIComponent(RELAY)}`]);
  const landing = await w.fetch(r.link);
  expect(await landing.text()).toContain('You were given an app');
  const got = await redeemAppCode(r.link, { install: 'install-aaaa-1111', name: 'student', fetch: w.fetch });
  expect(got.ok && [got.from, (got.app as { id: string }).id, 'token' in got]).toEqual(['KD class', 'photo-booth', false]);
  // The same device again: the same answer (no second seat) · another device: the code's one seat is taken.
  expect((await redeemAppCode(r.share.code, { install: 'install-aaaa-1111', name: 'student', relay: RELAY, fetch: w.fetch })).ok).toBe(true);
  expect(await redeemAppCode(r.share.code, { install: 'install-bbbb-2222', name: 'other', relay: RELAY, fetch: w.fetch })).toEqual({ ok: false, code: 'seats-full', message: REFUSAL_TEXT['seats-full'] });
});

test('withdrawn and expired codes answer the door\'s own words · a bare code with no relay asks for the link · a credit code is not an app', async () => {
  let clock = new Date('2026-12-06T12:00:00Z');
  const w = world(() => clock);
  const policy = loadDesktopAppsPolicy();
  const a = publishAppFolder(w.folder, { store: w.store, policy, base: RELAY, expiresAt: '2026-12-07T00:00:00.000Z' });
  const b = publishAppFolder(w.folder, { store: w.store, policy, base: RELAY });
  if (!a.ok || !b.ok) throw new Error('publish');
  w.store.revokeAppShare(b.share.code);
  expect((await redeemAppCode(b.link, { install: 'install-aaaa-1111', name: 's', fetch: w.fetch }))).toEqual({ ok: false, code: 'code-revoked', message: REFUSAL_TEXT['code-revoked'] });
  clock = new Date('2026-12-08T00:00:00Z');
  expect((await redeemAppCode(a.link, { install: 'install-aaaa-1111', name: 's', fetch: w.fetch }))).toEqual({ ok: false, code: 'code-expired', message: REFUSAL_TEXT['code-expired'] });
  expect((await redeemAppCode(a.share.code, { install: 'install-aaaa-1111', name: 's', fetch: w.fetch })).ok).toBe(false);
  expect(await redeemAppCode('not a code', { install: 'install-aaaa-1111', name: 's', fetch: w.fetch })).toEqual({ ok: false, code: 'unknown-code', message: 'This code is not valid.' });
  // A broken deep link (bad %-escape) is one line, not a throw · a well-formed code nobody minted is «not valid», not «credit».
  expect((await redeemAppCode('elanous://grant/ELN-2345-6789?relay=%E0%A4%A', { install: 'install-aaaa-1111', name: 's', fetch: w.fetch })).ok).toBe(false);
  expect(await redeemAppCode('ELN-2345-6789', { install: 'install-aaaa-1111', name: 's', relay: RELAY, fetch: w.fetch })).toEqual({ ok: false, code: 'unknown-code', message: REFUSAL_TEXT['unknown-code'] });
  // 출처: 내부 문서 `COMPUTE-GRANT` — a test credit; its numbers are not checked here, only that its code is not an app.
  const grant = w.store.createGrant({ label: 'GPU', provider: 'runpod', secretRef: 'RUNPOD_API_KEY', budgetMicros: 1_000_000, perSeatMicros: 100_000, expiresAt: '2027-01-31T00:00:00.000Z', allow: ['gpu-probe'], runsPerHour: 5, concurrent: 1 });
  const credit = w.store.share(grant.id, 2, null);
  const notApp = await redeemAppCode(credit.code, { install: 'install-cccc-3333', name: 's', relay: RELAY, fetch: w.fetch });
  expect(notApp.ok ? 'ok' : notApp.code).toBe('not-an-app');
  // Pasting a credit code in Apps takes no seat: the same device can still accept the credit afterwards.
  expect(w.store.seatsUsed(credit.code)).toBe(0);
  expect(w.store.redeem(credit.code, 'install-cccc-3333', 's').ok).toBe(true);
  // The credit side reading an app code says where it goes (no crash on an offer it has not).
  const { previewCode } = await import('./client.js');
  const appCode = publishAppFolder(w.folder, { store: w.store, policy, base: RELAY });
  if (!appCode.ok) throw new Error('publish');
  expect(await previewCode(appCode.link, { fetch: w.fetch })).toEqual({ ok: false, code: 'not-credit', message: 'This code is for an app — add it in Apps.' });
  // The credit redeem on an app code takes no app seat and does not crash.
  const { redeemCode } = await import('./client.js');
  const seatsPath = join(w.root, 'seats.json');
  const asCredit = await redeemCode(appCode.link, { install: 'install-dddd-4444', name: 's', seatsPath, fetch: w.fetch });
  expect([asCredit.ok, asCredit.ok ? null : asCredit.code, w.store.appRedeems(appCode.share.code)]).toEqual([false, 'not-credit', 0]);
});

test('a folder without a manifest, or with a bad one, is refused before any code is made', () => {
  const w = world();
  const policy = loadDesktopAppsPolicy();
  expect(publishAppFolder(join(w.root, 'missing'), { store: w.store, policy, base: RELAY }).ok).toBe(false);
  writeFileSync(join(w.folder, 'elanous-app.json'), JSON.stringify({ ...manifest, entry: 'http://example.com/' }));
  const bad = publishAppFolder(w.folder, { store: w.store, policy, base: RELAY });
  expect(bad.ok ? 'ok' : bad.error).toBe('elanous-app.json: entry must be a public https address (not this computer, a private network or a link-local address).');
  expect(w.store.appShares()).toEqual([]);
});

test('two stores on one file minting both kinds never hand out the same code twice', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-share-mint-'));
  roots.push(root);
  const path = join(root, 'grants.db');
  const a = new GrantStore(path);
  const b = new GrantStore(path);
  // 출처: 내부 문서 `COMPUTE-GRANT` — a test credit; only its code matters here.
  const grant = a.createGrant({ label: 'GPU', provider: 'runpod', secretRef: 'RUNPOD_API_KEY', budgetMicros: 1, perSeatMicros: 1, expiresAt: '2027-01-31T00:00:00.000Z', allow: ['gpu-probe'], runsPerHour: 1, concurrent: 1 });
  const codes: string[] = [];
  for (let i = 0; i < 50; i += 1) {
    codes.push(a.share(grant.id, 1, null).code);
    codes.push(b.shareApp({ appId: 'photo-booth', label: 'KD class', manifestJson: JSON.stringify(manifest), seats: null, expiresAt: null }).code);
  }
  expect(new Set(codes).size).toBe(codes.length);
  expect(codes.filter((c) => a.code(c) && a.appShare(c))).toEqual([]);
  a.close();
  b.close();
});
