// DESKTOP-APPS-FIND-RUN (내부 문서 `DESKTOP-SHELL-REDESIGN` §5h) — the daemon side of the desktop «Apps» screen.
// One file store per daemon (instance root `app-catalog/`), three sources the screen searches at once:
//   installed.json                         — My apps (what this person ran · the permissions they agreed to · last run)
//   shared/<id>.json                       — an app a person shared with you by code / link / QR
//                                            ({ manifest, verified, via: { code, name }, relay, sharedAt } · PR2 redeem)
//   market/<id>.json                       — the public catalogue mirror ({ manifest, verified, publishedAt })
// Routes (owner bearer · wired in src/nexus/api/http-server.ts before the per-app routes):
//   GET  /v1/apps/catalog?q=<text>         → { rows: [{ id, label, empty, apps: [card] }] }
//   POST /v1/apps/catalog/redeem {input}   → a code / link someone shared (the compute-grant code door · kind: app) →
//                                            the app lands in «Shared with you» → { app: card } · refusals = one clear line
//   POST /v1/apps/catalog/<id>/run         → first time with permissions and no { accept: <consentKey of the app now> }:
//                                            409 { error: 'consent-required', consent, consentKey }
//                                            otherwise installs (once) and records the run → { app: card, open: { id, name, icon, entry } }
// Rules (rows · search · consent words) = src/maturity/desktop-apps.ts with graphs/policies/desktop-apps.yaml.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  APP_ID_RE,
  catalogRows,
  consentKey,
  consentLine,
  relayHostAllowed,
  shareSource,
  parseAppManifest,
  parseDesktopAppsPolicy,
  type AppCard,
  type AppManifest,
  type CatalogEntry,
  type DesktopAppsPolicy,
  type InstalledEntry,
} from '../../maturity/desktop-apps.js';
import { debug } from '../../debug/log.js';

export const DESKTOP_APPS_POLICY_PATH = fileURLToPath(new URL('../../../graphs/policies/desktop-apps.yaml', import.meta.url));

export function loadDesktopAppsPolicy(path = DESKTOP_APPS_POLICY_PATH): DesktopAppsPolicy {
  return parseDesktopAppsPolicy(parse(readFileSync(path, 'utf8')));
}

export const appCatalogDir = (instanceRoot: string): string => join(instanceRoot, 'app-catalog');

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

function listing(path: string, policy: DesktopAppsPolicy): { manifest: AppManifest; verified: boolean } | null {
  const raw = readJson(path) as { manifest?: unknown; verified?: unknown } | null;
  if (!raw || typeof raw !== 'object') return null;
  const checked = parseAppManifest(raw.manifest, policy);
  if (!checked.ok) {
    debug.log('nexus.app-catalog', 'listing-unreadable', { path, error: checked.error });
    return null;
  }
  return { manifest: checked.manifest, verified: raw.verified === true };
}

interface InstalledRecord {
  readonly id: string;
  readonly from: 'shared' | 'market' | 'local';
  readonly manifest: AppManifest;
  readonly verified: boolean;
  readonly via?: { readonly code: string; readonly name: string; readonly relay?: string };
  readonly grantedPermissions: readonly string[];
  readonly installedAt: string;
  readonly lastRunAt: string | null;
  readonly runs: number;
}

export interface AppCatalogStore {
  sharedApps(): CatalogEntry[];
  marketApps(): CatalogEntry[];
  installed(): InstalledRecord[];
  /** Keeps an app someone shared with you (the redeem route · checked here like any listing). */
  addShared(input: { manifest: unknown; via: { code: string; name: string }; relay: string; now?: Date }): { ok: true; entry: CatalogEntry } | { ok: false; error: string };
  /** Puts an app into the public catalogue mirror. */
  listInMarket(input: { manifest: unknown; verified?: boolean; now?: Date }): { ok: true; entry: CatalogEntry } | { ok: false; error: string };
  /** Runs an app: installs it the first time (permissions must be accepted when it declares any), records the run. */
  /** `accept` = the consentKey the person was shown; another value (or none) asks again. */
  run(id: string, input: { accept: string | null; now?: Date }):
    | { outcome: 'opened'; card: AppCard; firstRun: boolean }
    | { outcome: 'consent-required'; consent: string; permissions: readonly string[]; consentKey: string }
    | { outcome: 'not-found' }
    | { outcome: 'store-unreadable' };
  rows(query: string): ReturnType<typeof catalogRows>;
}

export function createAppCatalogStore(instanceRoot: string, policy: DesktopAppsPolicy = loadDesktopAppsPolicy()): AppCatalogStore {
  const dir = appCatalogDir(instanceRoot);
  const installedPath = join(dir, 'installed.json');
  const sharedDir = join(dir, 'shared');
  const marketDir = join(dir, 'market');

  /** null = the file is there but does not read (never overwritten: the install and consent records stay for repair). */
  const readInstalledOrNull = (): InstalledRecord[] | null => {
    if (!existsSync(installedPath)) return [];
    const raw = readJson(installedPath) as { apps?: unknown } | null;
    if (!raw || !Array.isArray(raw.apps)) {
      debug.log('nexus.app-catalog', 'installed-unreadable', { path: installedPath });
      return null;
    }
    const out: InstalledRecord[] = [];
    for (const item of raw.apps as unknown[]) {
      const r = item as Record<string, unknown> | null;
      const checked = r && typeof r.id === 'string' && APP_ID_RE.test(r.id) ? parseAppManifest(r.manifest, policy) : null;
      // One record that does not read makes the whole list unreadable: a later run would otherwise write the rest back
      // and lose that record (its install and the permissions agreed to) for good.
      if (!r || typeof r.id !== 'string' || !checked?.ok) {
        debug.log('nexus.app-catalog', 'installed-unreadable', { path: installedPath, record: typeof r?.id === 'string' ? r.id : null });
        return null;
      }
      out.push({
        id: r.id,
        from: r.from === 'shared' || r.from === 'market' ? r.from : 'local',
        manifest: checked.manifest,
        verified: r.verified === true,
        ...(r.via && typeof r.via === 'object' ? { via: r.via as { code: string; name: string; relay?: string } } : {}),
        grantedPermissions: Array.isArray(r.grantedPermissions) ? (r.grantedPermissions as unknown[]).filter((p): p is string => typeof p === 'string') : [],
        installedAt: typeof r.installedAt === 'string' ? r.installedAt : '',
        lastRunAt: typeof r.lastRunAt === 'string' ? r.lastRunAt : null,
        runs: typeof r.runs === 'number' ? r.runs : 0,
      });
    }
    return out;
  };
  const readInstalled = (): InstalledRecord[] => readInstalledOrNull() ?? [];

  const sharedApps = (): CatalogEntry[] => {
    if (!existsSync(sharedDir)) return [];
    return readdirSync(sharedDir).filter((f) => f.endsWith('.json')).sort().flatMap((f) => {
      const path = join(sharedDir, f);
      const l = listing(path, policy);
      const stored = readJson(path) as { via?: { code?: unknown; name?: unknown }; relay?: unknown } | null;
      const via = stored?.via;
      const relay = typeof stored?.relay === 'string' ? stored.relay : undefined;
      return l ? [{ ...l, ...(via && typeof via.code === 'string' ? { via: { code: via.code, name: typeof via.name === 'string' ? via.name : '', ...(relay ? { relay } : {}) } } : {}) }] : [];
    });
  };

  const marketApps = (): CatalogEntry[] => {
    if (!existsSync(marketDir)) return [];
    return readdirSync(marketDir).filter((f) => f.endsWith('.json')).sort().flatMap((f) => {
      const l = listing(join(marketDir, f), policy);
      return l ? [l] : [];
    });
  };

  const toInstalledEntry = (r: InstalledRecord): InstalledEntry => ({
    id: r.id, from: r.from, manifest: r.manifest, verified: r.verified, lastRunAt: r.lastRunAt, ...(r.via ? { via: r.via } : {}),
  });

  const store: AppCatalogStore = {
    sharedApps,
    marketApps,
    installed: readInstalled,
    addShared({ manifest, via, relay, now = new Date() }) {
      const checked = parseAppManifest(manifest, policy);
      if (!checked.ok) return checked;
      // Verified = the checks passed (manifest · https entry · every permission a known word) — on this machine, at redeem.
      let relayOrigin = relay;
      try { relayOrigin = new URL(relay).origin; } catch { /* kept as given */ }
      writeJsonAtomic(join(sharedDir, `${checked.manifest.id}.json`), { manifest: checked.manifest, verified: true, via, relay: relayOrigin, sharedAt: now.toISOString() });
      return { ok: true, entry: { manifest: checked.manifest, verified: true, via: { ...via, relay: relayOrigin } } };
    },
    listInMarket({ manifest, verified = true, now = new Date() }) {
      const checked = parseAppManifest(manifest, policy);
      if (!checked.ok) return checked;
      writeJsonAtomic(join(marketDir, `${checked.manifest.id}.json`), { manifest: checked.manifest, verified, publishedAt: now.toISOString() });
      return { ok: true, entry: { manifest: checked.manifest, verified } };
    },
    run(id, { accept, now = new Date() }) {
      if (!APP_ID_RE.test(id)) return { outcome: 'not-found' };
      const all = readInstalledOrNull();
      if (all === null) return { outcome: 'store-unreadable' };
      const known = all.find((r) => r.id === id);
      let record: InstalledRecord;
      let firstRun = false;
      // The app as it is listed now (shared with you first, then the market): a re-share or an update replaces what is installed.
      const listed = sharedApps().find((e) => e.manifest.id === id) ?? marketApps().find((e) => e.manifest.id === id);
      // Someone else shared an app with the same id (another sharer or publisher — even with the same address and devices), or
      // the app moved to a new address: always ask (even with no devices — «Uses nothing on this computer.»), so a different app
      // never runs in place of the one you agreed to.
      // The source is the share code it came by (unique, minted by the sharer's door) — never a display name anyone can copy.
      const otherSharer = !!known && !!listed && shareSource(listed.via) !== shareSource(known.via);
      // Any change (a name or description too) refreshes the installed record; only a new source, address or device asks.
      if (known && listed && (otherSharer || JSON.stringify(listed.manifest) !== JSON.stringify(known.manifest))) {
        const key = consentKey(listed.manifest, shareSource(listed.via));
        const widened = listed.manifest.permissions.some((p) => !known.grantedPermissions.includes(p));
        const moved = listed.manifest.entry !== known.manifest.entry;
        if ((widened || moved || otherSharer) && accept !== key) {
          return { outcome: 'consent-required', consent: consentLine(policy, listed.manifest.permissions), permissions: listed.manifest.permissions, consentKey: key };
        }
        record = {
          ...known, manifest: listed.manifest, verified: listed.verified, ...(listed.via ? { via: listed.via } : {}),
          from: sharedApps().some((e) => e.manifest.id === id) ? 'shared' : 'market',
          grantedPermissions: listed.manifest.permissions, lastRunAt: now.toISOString(), runs: known.runs + 1,
        };
        debug.log('nexus.app-catalog', 'updated', { id, from: known.manifest.version, to: listed.manifest.version });
      } else if (known) {
        record = { ...known, lastRunAt: now.toISOString(), runs: known.runs + 1 };
      } else {
        const fromShared = sharedApps().find((e) => e.manifest.id === id);
        const fromMarket = fromShared ? undefined : marketApps().find((e) => e.manifest.id === id);
        const found = fromShared ?? fromMarket;
        if (!found) return { outcome: 'not-found' };
        const permissions = found.manifest.permissions;
        const key = consentKey(found.manifest, shareSource(found.via));
        if (permissions.length > 0 && accept !== key) return { outcome: 'consent-required', consent: consentLine(policy, permissions), permissions, consentKey: key };
        firstRun = true;
        record = {
          id, from: fromShared ? 'shared' : 'market', manifest: found.manifest, verified: found.verified,
          ...(found.via ? { via: found.via } : {}),
          grantedPermissions: permissions, installedAt: now.toISOString(), lastRunAt: now.toISOString(), runs: 1,
        };
      }
      writeJsonAtomic(installedPath, { apps: [record, ...all.filter((r) => r.id !== id)] });
      const rows = catalogRows(policy, { installed: [toInstalledEntry(record)], shared: [], market: [], query: '' });
      const card = rows.find((r) => r.id === 'mine')!.apps[0]!;
      debug.log('nexus.app-catalog', 'run', { id, firstRun, from: record.from, runs: record.runs });
      return { outcome: 'opened', card, firstRun };
    },
    rows(query) {
      return catalogRows(policy, { installed: readInstalled().map(toInstalledEntry), shared: sharedApps(), market: marketApps(), query });
    },
  };
  return store;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export const isAppCatalogPath = (pathname: string): boolean => pathname === '/v1/apps/catalog' || pathname.startsWith('/v1/apps/catalog/');

export interface AppCatalogRouteDeps {
  /** How a redeem reaches the sharer's relay (tests and sims hand it the relay; default = fetch). The daemon never fetches an app's entry. */
  readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** This install's id and name, sent with a redeem (one seat per install). */
  readonly install?: () => { id: string; name: string };
}

/**
 * The routes; the caller has checked the owner bearer. The daemon never fetches an app's entry (no outbound request before
 * consent · #43101 security): the address is checked by rule at publish/read (entryAllowed — public https only), and the
 * real frame's navigations and redirects are watched by the desktop frame guard (apps/desktop/src/app-frame-guard.ts).
 */
export async function handleAppCatalog(req: Request, instanceRoot: string, deps: AppCatalogRouteDeps = {}): Promise<Response> {
  const url = new URL(req.url);
  let store: AppCatalogStore;
  try { store = createAppCatalogStore(instanceRoot); } catch (error) {
    debug.log('nexus.app-catalog', 'policy-unreadable', { reason: String(error) });
    return json({ error: 'app-catalog-unavailable' }, 503);
  }
  if (url.pathname === '/v1/apps/catalog') {
    if (req.method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
    const query = (url.searchParams.get('q') ?? '').slice(0, 100);
    return json({ rows: store.rows(query) });
  }
  if (url.pathname === '/v1/apps/catalog/redeem') {
    if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
    let body: { input?: unknown } = {};
    try { body = (await req.json()) as { input?: unknown }; } catch { body = {}; }
    const input = typeof body?.input === 'string' ? body.input.trim().slice(0, 500) : '';
    if (!input) return json({ error: 'unknown-code', message: 'Paste the code or the link you were given.' }, 400);
    const { redeemAppCode } = await import('../../kit/compute-grant/client.js');
    const { parseShareInput } = await import('../../kit/compute-grant/policy.js');
    // The one request a redeem makes goes where the pasted link says: never this computer, link-local or metadata (SSRF).
    let parsed: ReturnType<typeof parseShareInput> = null;
    try { parsed = parseShareInput(input); } catch { parsed = null; }
    if (parsed?.relay && !relayHostAllowed(parsed.relay)) {
      debug.log('nexus.app-catalog', 'redeem-relay-refused', { relay: parsed.relay });
      return json({ error: 'relay-not-allowed', message: "This link points at this computer or a private system address, so it can't be used to add an app." }, 400);
    }
    const me = (deps.install ?? defaultInstall(instanceRoot))();
    const got = await redeemAppCode(input, { install: me.id, name: me.name, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
    if (!got.ok) {
      debug.log('nexus.app-catalog', 'redeem-refused', { code: got.code });
      return json({ error: got.code, message: got.message }, got.code === 'unreachable' ? 502 : 409);
    }
    const added = store.addShared({ manifest: got.app, via: { code: got.code, name: got.from }, relay: got.relay });
    if (!added.ok) {
      debug.log('nexus.app-catalog', 'redeem-bad-manifest', { error: added.error });
      return json({ error: 'bad-manifest', message: `This app can't be added: ${added.error}` }, 422);
    }
    debug.log('nexus.app-catalog', 'redeem', { id: added.entry.manifest.id, code: got.code });
    const card = store.rows('').flatMap((r) => r.apps).find((c) => c.id === added.entry.manifest.id);
    return json({ app: card ?? null });
  }
  const run = /^\/v1\/apps\/catalog\/([a-z0-9][a-z0-9-]{0,62})\/run$/.exec(url.pathname);
  if (!run) return json({ error: 'not-found' }, 404);
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
  let body: { accept?: unknown } = {};
  try { body = (await req.json()) as { accept?: unknown }; } catch { body = {}; }
  const result = store.run(run[1]!, { accept: typeof body?.accept === 'string' ? body.accept.slice(0, 2400) : null });
  if (result.outcome === 'not-found') return json({ error: 'app-not-found' }, 404);
  if (result.outcome === 'store-unreadable') return json({ error: 'installed-apps-unreadable' }, 503);
  if (result.outcome === 'consent-required') return json({ error: 'consent-required', consent: result.consent, permissions: result.permissions, consentKey: result.consentKey }, 409);
  const c = result.card;
  return json({ app: c, firstRun: result.firstRun, open: { id: c.id, name: c.name, icon: c.icon, entry: c.entry } });
}

function defaultInstall(instanceRoot: string): () => { id: string; name: string } {
  return () => {
    // The same install id the compute-grant seats use (error-report/report.js) · the computer's short name.
    const { installId } = require('../../error-report/report.js') as typeof import('../../error-report/report.js');
    const { hostname } = require('node:os') as typeof import('node:os');
    return { id: installId(instanceRoot), name: hostname().split('.')[0] ?? 'member' };
  };
}
