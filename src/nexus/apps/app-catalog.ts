// DESKTOP-APPS-FIND-RUN (내부 문서 `DESKTOP-SHELL-REDESIGN` §5h) — the daemon side of the desktop «Apps» screen.
// One file store per daemon (instance root `app-catalog/`), three sources the screen searches at once:
//   installed.json                         — My apps (what this person ran · the permissions they agreed to · last run)
//   spaces/<space>/space.json              — a space this daemon belongs to ({ name } · e.g. «KD class»)
//   spaces/<space>/apps/<id>.json          — an app published into that space ({ manifest, verified, publishedAt })
//   market/<id>.json                       — the public catalogue mirror ({ manifest, verified, publishedAt })
// Routes (owner bearer · wired in src/nexus/api/http-server.ts before the per-app routes):
//   GET  /v1/apps/catalog?q=<text>         → { rows: [{ id, label, empty, apps: [card] }] }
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

const SPACE_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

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
  readonly from: 'space' | 'market' | 'local';
  readonly manifest: AppManifest;
  readonly verified: boolean;
  readonly space?: { readonly id: string; readonly name: string };
  readonly grantedPermissions: readonly string[];
  readonly installedAt: string;
  readonly lastRunAt: string | null;
  readonly runs: number;
}

export interface AppCatalogStore {
  spaces(): Array<{ id: string; name: string }>;
  spaceApps(): CatalogEntry[];
  marketApps(): CatalogEntry[];
  installed(): InstalledRecord[];
  /** Puts an app into a space (the space is made on first use). Returns the listing written. */
  publishToSpace(input: { space: string; spaceName?: string; manifest: unknown; now?: Date }): { ok: true; entry: CatalogEntry } | { ok: false; error: string };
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
  const spacesDir = join(dir, 'spaces');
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
        from: r.from === 'space' || r.from === 'market' ? r.from : 'local',
        manifest: checked.manifest,
        verified: r.verified === true,
        ...(r.space && typeof r.space === 'object' ? { space: r.space as { id: string; name: string } } : {}),
        grantedPermissions: Array.isArray(r.grantedPermissions) ? (r.grantedPermissions as unknown[]).filter((p): p is string => typeof p === 'string') : [],
        installedAt: typeof r.installedAt === 'string' ? r.installedAt : '',
        lastRunAt: typeof r.lastRunAt === 'string' ? r.lastRunAt : null,
        runs: typeof r.runs === 'number' ? r.runs : 0,
      });
    }
    return out;
  };
  const readInstalled = (): InstalledRecord[] => readInstalledOrNull() ?? [];

  const spaces = (): Array<{ id: string; name: string }> => {
    if (!existsSync(spacesDir)) return [];
    return readdirSync(spacesDir).filter((id) => SPACE_ID_RE.test(id)).map((id) => {
      const raw = readJson(join(spacesDir, id, 'space.json')) as { name?: unknown } | null;
      return { id, name: typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : id };
    });
  };

  const spaceApps = (): CatalogEntry[] => spaces().flatMap((space) => {
    const appsDir = join(spacesDir, space.id, 'apps');
    if (!existsSync(appsDir)) return [];
    return readdirSync(appsDir).filter((f) => f.endsWith('.json')).sort().flatMap((f) => {
      const l = listing(join(appsDir, f), policy);
      return l ? [{ ...l, space }] : [];
    });
  });

  const marketApps = (): CatalogEntry[] => {
    if (!existsSync(marketDir)) return [];
    return readdirSync(marketDir).filter((f) => f.endsWith('.json')).sort().flatMap((f) => {
      const l = listing(join(marketDir, f), policy);
      return l ? [l] : [];
    });
  };

  const toInstalledEntry = (r: InstalledRecord): InstalledEntry => ({
    id: r.id, from: r.from, manifest: r.manifest, verified: r.verified, lastRunAt: r.lastRunAt, ...(r.space ? { space: r.space } : {}),
  });

  const store: AppCatalogStore = {
    spaces,
    spaceApps,
    marketApps,
    installed: readInstalled,
    publishToSpace({ space, spaceName, manifest, now = new Date() }) {
      if (!SPACE_ID_RE.test(space)) return { ok: false, error: 'The space must be lowercase letters, digits and dashes.' };
      const checked = parseAppManifest(manifest, policy);
      if (!checked.ok) return checked;
      const spaceFile = join(spacesDir, space, 'space.json');
      const known = readJson(spaceFile) as { name?: unknown } | null;
      const name = spaceName?.trim() || (typeof known?.name === 'string' ? known.name : space);
      writeJsonAtomic(spaceFile, { name });
      // Verified = the publish checks passed (manifest · entry address · every permission a known word).
      writeJsonAtomic(join(spacesDir, space, 'apps', `${checked.manifest.id}.json`), { manifest: checked.manifest, verified: true, publishedAt: now.toISOString() });
      return { ok: true, entry: { manifest: checked.manifest, verified: true, space: { id: space, name } } };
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
      if (known) {
        record = { ...known, lastRunAt: now.toISOString(), runs: known.runs + 1 };
      } else {
        const fromSpace = spaceApps().find((e) => e.manifest.id === id);
        const fromMarket = fromSpace ? undefined : marketApps().find((e) => e.manifest.id === id);
        const found = fromSpace ?? fromMarket;
        if (!found) return { outcome: 'not-found' };
        const permissions = found.manifest.permissions;
        const key = consentKey(found.manifest);
        if (permissions.length > 0 && accept !== key) return { outcome: 'consent-required', consent: consentLine(policy, permissions), permissions, consentKey: key };
        firstRun = true;
        record = {
          id, from: fromSpace ? 'space' : 'market', manifest: found.manifest, verified: found.verified,
          ...(found.space ? { space: found.space } : {}),
          grantedPermissions: permissions, installedAt: now.toISOString(), lastRunAt: now.toISOString(), runs: 1,
        };
      }
      writeJsonAtomic(installedPath, { apps: [record, ...all.filter((r) => r.id !== id)] });
      const rows = catalogRows(policy, { installed: [toInstalledEntry(record)], space: [], market: [], query: '' });
      const card = rows.find((r) => r.id === 'mine')!.apps[0]!;
      debug.log('nexus.app-catalog', 'run', { id, firstRun, from: record.from, runs: record.runs });
      return { outcome: 'opened', card, firstRun };
    },
    rows(query) {
      return catalogRows(policy, { installed: readInstalled().map(toInstalledEntry), space: spaceApps(), market: marketApps(), query });
    },
  };
  return store;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export const isAppCatalogPath = (pathname: string): boolean => pathname === '/v1/apps/catalog' || pathname.startsWith('/v1/apps/catalog/');

/**
 * The routes; the caller has checked the owner bearer. The daemon never fetches an app's entry (no outbound request before
 * consent · #43101 security): the address is checked by rule at publish/read (entryAllowed — public https only), and the
 * real frame's navigations and redirects are watched by the desktop frame guard (apps/desktop/src/app-frame-guard.ts).
 */
export async function handleAppCatalog(req: Request, instanceRoot: string): Promise<Response> {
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
