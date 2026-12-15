// CLASS-SEAT-ONE-PER-DEVICE — one PC holds one seat per credit part even when the student uses both the standalone Atelier app and
// the Elanous desktop. Real parts: the relay (makeGrantRelay ⊕ an in-memory GrantStore ⊕ the shipped policy), a real class bundle
// (createClassCode · openrouter ⊕ meshy ⊕ runpod), the real Atelier class-code session (first-run.ts · its policy `want`), the
// desktop's real redeem identity (code-default-relay.ts deviceRedeemIdentity — what main.ts uses) and accept IPC (registerCodeIpc) ·
// fakes: the provider key client. U1 one PC, Atelier then desktop → 1 seat per part · E1 a second PC → 2 · the old per-app seat
// file moves into the device file with nothing lost · two separate identities (the old way) count twice. 🔗 내부 문서 `COMPUTE-GRANT` §9k
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClassCodeSession } from '../../../../apps/desktop/src/atelier-app/first-run.js';
import { deviceRedeemIdentity, registerCodeIpc } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { ClassBundles, classCreditSpecs } from '../../../kit/compute-grant/class-bundle.js';
import { createClassCode } from '../../../kit/compute-grant/cli.js';
import { adoptSeatsInto, deviceInstallIdFile, deviceSeatsFile, readSeats, redeemCode, seatsFile } from '../../../kit/compute-grant/client.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

const NOW = '2027-01-04T00:30:00Z';

function relayWorld() {
  const shipped = loadGrantPolicy();
  const store = new GrantStore(':memory:', () => new Date(NOW));
  const keys = new Map<string, ProviderKeyInfo>();
  const client: LlmKeysClient = {
    async create(key) { const hash = `synthetic-${keys.size}`; keys.set(hash, { ...key, hash, disabled: false, usageUsd: 0 }); return { hash, key: hash }; },
    async list() { return [...keys.values()]; }, async get(hash) { return keys.get(hash) ?? null; },
    async disable(hash) { keys.get(hash)!.disabled = true; }, async enable(hash) { keys.get(hash)!.disabled = false; },
  };
  const relay = makeGrantRelay({ store, policy: () => shipped, adapters: {}, keyFor: async () => 'k', peer: () => 'p', record() {},
    llmKeysFor: async () => client, now: () => Date.parse(NOW) });
  const fetchRelay = (url: string | URL | Request, init?: RequestInit) => relay.handle(new Request(String(url), init));
  const spec = shipped.llmKeys.openrouter!;
  // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — six seats (enough for every PC here) · the class key share = the policy cap
  const made = createClassCode(store, shipped, spec, { label: 'Synthetic class', provider: 'openrouter', secretRef: spec.managementSecret,
    budgetMicros: spec.maxPerSeatMicros * 6, perSeatMicros: spec.maxPerSeatMicros, expiresAt: '2027-01-04T14:59:59.000Z', validFrom: null,
    keyPrefix: spec.keyNamePrefix, workspace: spec.workspace }, 6, classCreditSpecs('meshy=0.60,runpod=0.40', shipped));
  if (!made.ok || !made.code) throw new Error('class did not issue a code');
  const parts = [made.grant.id, ...new ClassBundles(store).members(made.code).map((m) => m.grant_id)];
  const count = () => parts.map((g) => store.seats(g).length);
  return { shipped, store, code: made.code, fetchRelay, parts, count, relayUrl: shipped.redeem.defaultRelay! };
}

/** One PC: a home (~/.elanous), the desktop's userData, Atelier's userData, a Codex home. */
function pc(root: string, name: string) {
  const home = join(root, name);
  const desktopData = join(home, 'AppData', 'Roaming', '@elanous');
  const atelierData = join(home, 'AppData', 'Roaming', 'Atelier');
  for (const d of [desktopData, atelierData, join(home, '.codex')]) mkdirSync(d, { recursive: true });
  const codex = { home, platform: 'win32' as const, env: { CODEX_HOME: join(home, '.codex') }, protect: () => {} };
  return { home, desktopData, atelierData, codex };
}

function desktopAccept(w: ReturnType<typeof relayWorld>, p: ReturnType<typeof pc>) {
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
  registerCodeIpc({ ipcMain: { handle: (ch, fn) => { handlers.set(ch, fn); } }, owns: (id) => id === 7, fallback: w.relayUrl, fetch: w.fetchRelay,
    optionsFor: (relay) => ({ userDataDir: p.desktopData, ...deviceRedeemIdentity(p.desktopData, p.home), relay, locale: 'en' as const, ctx: { codex: p.codex }, fetch: w.fetchRelay }) });
  return () => handlers.get('elanous:grant:accept')!({ sender: { id: 7 } }, w.code, null) as Promise<Record<string, any>>;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-SEAT-ONE-PER-DEVICE',
  title: 'One PC holds one seat per credit part when the student uses both Atelier and the Elanous desktop',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'seat-one-per-device-'));
    const fail = (why: string, got: unknown) => ({ ok: false as const, diff: `${why}: ${JSON.stringify(got).slice(0, 500)}` });
    try {
      const w = relayWorld();
      // U1 — PC A: Atelier first (credits only, its policy `want`), then the desktop (credits ⊕ the class key)
      const a = pc(root, 'pc-a');
      const atelier = createClassCodeSession({ userData: a.atelierData, home: a.home, locale: 'en', fetch: w.fetchRelay as never, fallback: w.relayUrl, ctx: { codex: a.codex } });
      const ra = await atelier.accept(w.code, null);
      ctx.recorder.event('seat-device.atelier', { ok: ra.ok, seats: w.count() });
      if (!ra.ok) return fail('Atelier accept', ra);
      const rd = await desktopAccept(w, a)();
      ctx.recorder.event('seat-device.desktop', { ok: rd.ok, seats: w.count() });
      if (!rd.ok) return fail('desktop accept', rd);
      if (JSON.stringify(w.count()) !== JSON.stringify([1, 1, 1])) return fail('PC A should hold one seat per part (class key · meshy · runpod)', w.count());
      const installs = new Set(w.parts.flatMap((g) => w.store.seats(g).map((s) => s.install_hash)));
      if (installs.size !== 1 || !existsSync(deviceInstallIdFile(a.home))) return fail('both apps should redeem as one device', [...installs]);
      if (readSeats(deviceSeatsFile(a.home)).length !== 3) return fail('the device seat file should hold the three seats', readSeats(deviceSeatsFile(a.home)).length);
      // E1 — PC B (desktop only) is a second device: two seats per part in all
      const b = pc(root, 'pc-b');
      const rb = await desktopAccept(w, b)();
      ctx.recorder.event('seat-device.second-pc', { ok: rb.ok, seats: w.count() });
      if (!rb.ok || JSON.stringify(w.count()) !== JSON.stringify([2, 2, 2])) return fail('a second PC should count as a second seat', w.count());
      // E1 — PC C had the desktop's own seat file (before this change): it moves into the device file once, nothing lost, old file kept
      const c = pc(root, 'pc-c');
      const own = seatsFile(c.desktopData);
      mkdirSync(join(c.desktopData, 'compute-grant'), { recursive: true });
      const old = readSeats(deviceSeatsFile(a.home))[0]!;
      writeFileSync(own, JSON.stringify({ seats: [{ ...old, seat: 'seat-from-before' }], pending: [] }));
      const moved = await adoptSeatsInto(own, deviceSeatsFile(c.home));
      const atC = readSeats(deviceSeatsFile(c.home));
      ctx.recorder.event('seat-device.migrated', { moved: moved.moved, kept: existsSync(`${own}.moved-to-device`) });
      if (moved.moved !== 1 || atC.length !== 1 || atC[0]!.seat !== 'seat-from-before' || !existsSync(`${own}.moved-to-device`)) return fail('old seat file migration', { moved, atC });
      // E1 (review r1 ②) — PC E: a person who used only Atelier before (its own id on file) upgrades and opens the desktop first:
      // opening it (building the redeem options, registering the IPC) creates no device id, so Atelier's id is still the one handed on
      const e = pc(root, 'pc-e');
      writeFileSync(join(e.atelierData, 'device-install-id'), 'atelier-old-id-0001');
      const openDesktop = desktopAccept(w, e);
      const opts = { userDataDir: e.desktopData, ...deviceRedeemIdentity(e.desktopData, e.home) };
      void opts.seatsPath;
      if (existsSync(deviceInstallIdFile(e.home))) return fail('opening the desktop created the device id', readSeats(deviceSeatsFile(e.home)));
      const beforeE = w.count();
      const atelierE = createClassCodeSession({ userData: e.atelierData, home: e.home, locale: 'en', fetch: w.fetchRelay as never, fallback: w.relayUrl, ctx: { codex: e.codex } });
      if (!(await atelierE.accept(w.code, null)).ok) return fail('Atelier accept on PC E', null);
      const idE = readFileSync(deviceInstallIdFile(e.home), 'utf8').trim();
      const rE = await openDesktop();
      const addedE = w.count().map((n, i) => n - beforeE[i]!);
      ctx.recorder.event('seat-device.atelier-first-upgrade', { id: idE === 'atelier-old-id-0001', added: addedE });
      if (idE !== 'atelier-old-id-0001' || !rE.ok || JSON.stringify(addedE) !== JSON.stringify([1, 1, 1])) return fail('Atelier-first upgrade: Atelier\'s id handed on, one seat per part', { idE, addedE });
      // the old way, for contrast — two identities on one PC (separate install ids and seat files) take two credit seats
      const d = pc(root, 'pc-d');
      const before = w.count();
      const sha = (s: string) => createHash('sha256').update(s).digest('hex');
      await redeemCode(w.code, { relay: w.relayUrl, install: `atelier-own-${sha(d.atelierData).slice(0, 20)}`, name: 'd', seatsPath: join(d.atelierData, 'seats.json'), fetch: w.fetchRelay, want: ['credits'] });
      await redeemCode(w.code, { relay: w.relayUrl, install: sha(d.desktopData), name: 'd', seatsPath: seatsFile(d.desktopData), fetch: w.fetchRelay, onLlm: async () => ({ ok: true }) });
      const oldWay = w.count().map((n, i) => n - before[i]!);
      ctx.recorder.event('seat-device.old-way', { added: oldWay });
      if (JSON.stringify(oldWay) !== JSON.stringify([1, 2, 2])) return fail('contrast: the old per-app identities should take two credit seats', oldWay);
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
