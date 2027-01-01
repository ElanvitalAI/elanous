// DESKTOP-APPS-FIND-RUN (대표 12-06 18:3x «마켓플레이스에서 강사가 배포한 Photo Booth 앱을 검색하고 실행하는 과정을 일단 심플하게» ·
// 내부 문서 `DESKTOP-SHELL-REDESIGN` §5h) — the rules of the desktop «Apps» screen. Pure: no Node, no React.
// One manifest contract for every app a person can run (an instructor's Booth Studio, a marketplace app, one's own):
//   id · name · icon · publisher · description · permissions · entry (+ version).
// The daemon (src/nexus/apps/app-catalog.ts) stores and answers with these rules; the page
// (apps/pwa/src/components/apps/AppsView.tsx) shows them. Words and numbers = graphs/policies/desktop-apps.yaml.

export type AppSource = 'mine' | 'shared' | 'market';
const SOURCES: readonly AppSource[] = ['mine', 'shared', 'market'];

export interface DesktopAppsPolicy {
  readonly searchPlaceholder: string;
  readonly rows: ReadonlyArray<{ readonly id: AppSource; readonly label: string; readonly empty: string }>;
  /** Permission word → what the confirm line says. A word missing here is refused in a manifest. */
  readonly permissions: Readonly<Record<string, string>>;
  readonly consentPrefix: string;
  readonly consentNone: string;
  readonly recentMax: number;
  readonly recentStorageKey: string;
  readonly verifiedLabel: string;
  readonly redeemPlaceholder: string;
  readonly redeemButton: string;
}

const fail = (field: string, why: string): never => { throw new Error(`desktop-apps policy: ${field} ${why}`); };
const map = (value: unknown, field: string): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(field, 'must be a mapping');
const text = (value: unknown, field: string): string =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : fail(field, 'must be a non-empty string');

/** The pack as a bundler or `yaml.parse` hands it over (already an object). */
export function parseDesktopAppsPolicy(raw: unknown): DesktopAppsPolicy {
  const doc = map(raw, 'document');
  if (doc.version !== 1) fail('version', 'must be 1');
  const search = map(doc.search, 'search');
  if (!Array.isArray(doc.rows)) fail('rows', 'must be a list');
  const rows = (doc.rows as unknown[]).map((row, i) => {
    const r = map(row, `rows[${i}]`);
    const id = text(r.id, `rows[${i}].id`);
    if (!SOURCES.includes(id as AppSource)) fail(`rows[${i}].id`, `must be one of ${SOURCES.join(' · ')}`);
    return { id: id as AppSource, label: text(r.label, `rows[${i}].label`), empty: text(r.empty, `rows[${i}].empty`) };
  });
  for (const want of SOURCES) if (rows.filter((r) => r.id === want).length !== 1) fail('rows', `must name «${want}» once`);
  const perms = map(doc.permissions, 'permissions');
  const permissions: Record<string, string> = {};
  for (const [key, value] of Object.entries(perms)) {
    if (!/^[a-z][a-z0-9.:-]{0,63}$/.test(key)) fail(`permissions.${key}`, 'must be a lowercase permission word');
    permissions[key] = text(value, `permissions.${key}`);
  }
  if (Object.keys(permissions).length === 0) fail('permissions', 'must name at least one permission');
  const consent = map(doc.consent, 'consent');
  const recent = map(doc.recent, 'recent');
  const max = recent.max;
  if (typeof max !== 'number' || !Number.isSafeInteger(max) || max < 0 || max > 9) fail('recent.max', 'must be an integer 0..9');
  const badges = map(doc.badges, 'badges');
  const redeem = map(doc.redeem, 'redeem');
  return {
    searchPlaceholder: text(search.placeholder, 'search.placeholder'),
    rows,
    permissions,
    consentPrefix: text(consent.prefix, 'consent.prefix'),
    consentNone: text(consent.none, 'consent.none'),
    recentMax: max as number,
    recentStorageKey: text(recent.storage_key, 'recent.storage_key'),
    verifiedLabel: text(badges.verified, 'badges.verified'),
    redeemPlaceholder: text(redeem.placeholder, 'redeem.placeholder'),
    redeemButton: text(redeem.button, 'redeem.button'),
  };
}

// ── the manifest ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface AppManifest {
  readonly id: string;
  readonly name: string;
  /** One emoji / short glyph, or an https image address. */
  readonly icon: string;
  /** Who made it, as a person reads it («Instructor» · «Elanous»). Who shared it is added by the catalogue. */
  readonly publisher: string;
  readonly description: string;
  readonly permissions: readonly string[];
  /** Where the app runs: an https address (a deployed member app · *.elanous.app). */
  readonly entry: string;
  readonly version: string;
}

export type ManifestCheck = { readonly ok: true; readonly manifest: AppManifest } | { readonly ok: false; readonly error: string };

export const APP_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * A host an app may live on: a public name or address. Refused (#43101 security): loopback (127/8 · ::1 · localhost),
 * private (10/8 · 172.16/12 · 192.168/16 · fc00::/7), link-local (169.254/16 · fe80::/10 — the cloud metadata address too),
 * unspecified (0.0.0.0 · ::), carrier-grade NAT (100.64/10), IPv4-mapped forms of all of them, and names that only make
 * sense inside a machine or a LAN (*.localhost · *.local · *.internal · *.home.arpa). The daemon never fetches an entry
 * (no request before consent); this keeps such addresses out of the catalogue and out of every cell.
 */
export function entryHostAllowed(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return false;
  if (host === 'localhost' || /\.(localhost|local|internal|home\.arpa)$/.test(host) || host === 'metadata.google.internal') return false;
  const v4 = (h: string): number[] | null => {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (!m) return null;
    const parts = m.slice(1).map(Number);
    return parts.every((p) => p <= 255) ? parts : null;
  };
  const v4Blocked = ([a, b]: number[]): boolean => a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b! >= 16 && b! <= 31)
    || (a === 192 && b === 168) || (a === 100 && b! >= 64 && b! <= 127) || a! >= 224;
  const four = v4(host);
  if (four) return !v4Blocked(four);
  if (host.includes(':')) {
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
    if (mapped) { const m4 = v4(mapped[1]!); return !!m4 && !v4Blocked(m4); }
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(host)) return false; // a mapped v4 written in hex: never a public app host
    if (host === '::' || host === '::1') return false;
    const first = parseInt(host.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7
    if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10
    if ((first & 0xff00) === 0xff00) return false; // multicast
    return true;
  }
  return true;
}

/** https only, no credentials in the address, a public host (the publish contract · a cell reads back the same rule). */
export function entryAllowed(entry: string): boolean {
  let url: URL;
  try { url = new URL(entry); } catch { return false; }
  return url.protocol === 'https:' && !url.username && !url.password && entryHostAllowed(url.hostname);
}

export function parseAppManifest(raw: unknown, policy: DesktopAppsPolicy): ManifestCheck {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'The manifest must be a JSON object.' };
  const m = raw as Record<string, unknown>;
  const str = (key: string, max: number): string | null => (typeof m[key] === 'string' && (m[key] as string).trim() !== '' && (m[key] as string).trim().length <= max ? (m[key] as string).trim() : null);
  const id = str('id', 63);
  if (!id || !APP_ID_RE.test(id)) return { ok: false, error: 'id must be lowercase letters, digits and dashes (up to 63).' };
  const name = str('name', 60);
  if (!name) return { ok: false, error: 'name is required (up to 60 characters).' };
  const icon = str('icon', 300);
  if (!icon || (!icon.startsWith('https://') && [...icon].length > 4)) return { ok: false, error: 'icon must be one emoji or an https image address.' };
  const publisher = str('publisher', 60);
  if (!publisher) return { ok: false, error: 'publisher is required (up to 60 characters).' };
  const description = str('description', 140);
  if (!description) return { ok: false, error: 'description is required (one line, up to 140 characters).' };
  const entry = str('entry', 2000);
  if (!entry || !entryAllowed(entry)) return { ok: false, error: 'entry must be a public https address (not this computer, a private network or a link-local address).' };
  const version = m.version === undefined ? '1.0.0' : str('version', 40);
  if (!version || !/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(version)) return { ok: false, error: 'version must look like 1.0.0.' };
  const permsRaw = m.permissions === undefined ? [] : m.permissions;
  if (!Array.isArray(permsRaw) || permsRaw.some((p) => typeof p !== 'string')) return { ok: false, error: 'permissions must be a list of words.' };
  const unknown = (permsRaw as string[]).filter((p) => !Object.hasOwn(policy.permissions, p));
  if (unknown.length > 0) return { ok: false, error: `Unknown permission: ${unknown.join(', ')}. Known: ${Object.keys(policy.permissions).join(', ')}.` };
  const permissions = [...new Set(permsRaw as string[])];
  return { ok: true, manifest: { id, name, icon, publisher, description, permissions, entry, version } };
}

/** «Uses: camera, files in this project» — each phrase once, in the manifest's order. */
export function consentLine(policy: DesktopAppsPolicy, permissions: readonly string[]): string {
  const phrases = [...new Set(permissions.map((p) => (Object.hasOwn(policy.permissions, p) ? policy.permissions[p]! : p)))];
  return phrases.length === 0 ? policy.consentNone : `${policy.consentPrefix} ${phrases.join(', ')}`;
}

// ── the catalogue the screen shows ──────────────────────────────────────────────────────────────────────────────────

export interface AppCard {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  /** «Instructor · demo class» for an app shared with you (publisher · who shared it); the publisher alone otherwise. */
  readonly publisher: string;
  readonly description: string;
  readonly verified: boolean;
  readonly source: AppSource;
  readonly installed: boolean;
  readonly permissions: readonly string[];
  readonly consent: string;
  /** Installed apps run with one click; the others confirm their permissions once (none = no confirm). */
  readonly needsConsent: boolean;
  readonly entry: string;
  /** What the person agrees to when they accept: the version, the address and the permissions they were shown. A run whose
   *  accept does not match the app as it is now asks again (a re-publish between the confirm and the click never slips in). */
  readonly consentKey: string;
}

/**
 * What an agreement is bound to: version · address · devices · and WHERE it came from (the share code it arrived by — unique,
 * minted by the sharer's door, not a name anyone can copy; '' for the marketplace). The same manifest from another person
 * is another agreement.
 */
export function consentKey(manifest: AppManifest, source = ''): string {
  return `${manifest.version}|${manifest.entry}|${[...manifest.permissions].sort().join(',')}|${source}`;
}

export interface CatalogEntry {
  readonly manifest: AppManifest;
  readonly verified: boolean;
  /** For an app shared with you: the code it came by and who shared it (their label). */
  readonly via?: { readonly code: string; readonly name: string; readonly relay?: string };
}

/** Where a shared app came from: the relay that minted the code AND the code (codes are minted per relay; a name is not a source). */
export const shareSource = (via: { readonly code: string; readonly relay?: string } | undefined): string => (via ? `${via.relay ?? ''}|${via.code}` : '');

/**
 * A relay a pasted link may send this daemon to (the one network request a redeem makes): never this computer (loopback ·
 * localhost), a link-local or cloud-metadata address, an unspecified or multicast address, or a *.internal name. A classroom
 * LAN or tailnet address is fine (that is where a teacher's relay lives) — so private ranges and *.local stay allowed.
 */
export function relayHostAllowed(relay: string): boolean {
  let url: URL;
  try { url = new URL(relay); } catch { return false; }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224);
  }
  if (host.includes(':')) {
    if (host === '::' || host === '::1' || host.startsWith('::ffff:')) return false;
    const first = parseInt(host.split(':')[0] || '0', 16);
    return (first & 0xffc0) !== 0xfe80 && (first & 0xff00) !== 0xff00;
  }
  return true;
}

export interface InstalledEntry {
  readonly id: string;
  readonly from: 'shared' | 'market' | 'local';
  readonly manifest: AppManifest;
  readonly verified: boolean;
  readonly via?: { readonly code: string; readonly name: string; readonly relay?: string };
  readonly lastRunAt: string | null;
}

export interface AppRow { readonly id: AppSource; readonly label: string; readonly empty: string; readonly apps: readonly AppCard[] }

const publisherLine = (manifest: AppManifest, via?: { readonly name: string }): string =>
  via && via.name && via.name !== manifest.publisher ? `${manifest.publisher} · ${via.name}` : manifest.publisher;

function card(policy: DesktopAppsPolicy, entry: CatalogEntry, source: AppSource, installed: boolean): AppCard {
  const m = entry.manifest;
  return {
    id: m.id, name: m.name, icon: m.icon, publisher: publisherLine(m, entry.via), description: m.description,
    verified: entry.verified, source, installed, permissions: m.permissions, consent: consentLine(policy, m.permissions),
    needsConsent: !installed && m.permissions.length > 0, entry: m.entry, consentKey: consentKey(m, shareSource(entry.via)),
  };
}

export function matchesQuery(c: AppCard, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${c.id} ${c.name} ${c.description} ${c.publisher}`.toLowerCase().includes(q);
}

/**
 * The three rows. One search covers all three. An installed app shows only in «My apps» (most recently run first); an app
 * shared with you hides the marketplace copy of the same id (what a person gave you wins). Ordering inside a row is by name.
 */
export function catalogRows(policy: DesktopAppsPolicy, input: {
  readonly installed: readonly InstalledEntry[];
  readonly shared: readonly CatalogEntry[];
  readonly market: readonly CatalogEntry[];
  readonly query: string;
}): AppRow[] {
  const byName = (a: AppCard, b: AppCard): number => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const installedIds = new Set(input.installed.map((i) => i.id));
  const mine = [...input.installed]
    .sort((a, b) => (b.lastRunAt ?? '').localeCompare(a.lastRunAt ?? '') || a.manifest.name.localeCompare(b.manifest.name))
    .map((i) => card(policy, i, 'mine', true));
  const sharedIds = new Set<string>();
  const shared = input.shared.filter((e) => !installedIds.has(e.manifest.id) && !sharedIds.has(e.manifest.id) && sharedIds.add(e.manifest.id))
    .map((e) => card(policy, e, 'shared', false)).sort(byName);
  const market = input.market.filter((e) => !installedIds.has(e.manifest.id) && !sharedIds.has(e.manifest.id))
    .map((e) => card(policy, e, 'market', false)).sort(byName);
  const found: Record<AppSource, AppCard[]> = { mine, shared, market };
  return policy.rows.map((row) => ({ ...row, apps: found[row.id].filter((c) => matchesQuery(c, input.query)) }));
}

// ── recently run (pinned under Apps in the side menu) ───────────────────────────────────────────────────────────────

export interface RecentApp { readonly id: string; readonly name: string; readonly icon: string; readonly entry: string }

/** The app just run goes first; the list keeps `max` (each app once). */
export function pushRecent(list: readonly RecentApp[], app: RecentApp, max: number): RecentApp[] {
  return [app, ...list.filter((a) => a.id !== app.id)].slice(0, Math.max(0, max));
}

/** The stored list read back; whatever does not read is dropped. */
export function readRecent(textValue: string | null, max: number): RecentApp[] {
  if (!textValue || max <= 0) return [];
  let raw: unknown;
  try { raw = JSON.parse(textValue); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const out: RecentApp[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !APP_ID_RE.test(r.id) || typeof r.name !== 'string' || typeof r.icon !== 'string' || typeof r.entry !== 'string' || !entryAllowed(r.entry)) continue;
    if (out.some((a) => a.id === r.id)) continue;
    out.push({ id: r.id, name: r.name.slice(0, 60), icon: r.icon.slice(0, 300), entry: r.entry });
    if (out.length >= max) break;
  }
  return out;
}

// ── the chat app card (PR3 · «Open Photo Booth» → a card + Run · no regex: the model calls the `app_card` tool) ────────

/** The app card a tool answer carries (`{ appCard: AppCard }` · plain, in `structuredContent`, or as text JSON). */
export function appCardFromToolOutput(raw: unknown): AppCard | undefined {
  if (typeof raw === 'string') {
    try { return appCardFromToolOutput(JSON.parse(raw)); } catch { return undefined; }
  }
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if ('appCard' in r) return readAppCard(r.appCard);
  if ('structuredContent' in r) return appCardFromToolOutput(r.structuredContent);
  if (Array.isArray(r.content)) {
    for (const item of r.content as Array<{ type?: unknown; text?: unknown }>) {
      const card = item?.type === 'text' ? appCardFromToolOutput(item.text) : undefined;
      if (card) return card;
    }
  }
  return undefined;
}

const SOURCE_SET = new Set<string>(SOURCES);
function readAppCard(raw: unknown): AppCard | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const c = raw as Record<string, unknown>;
  const s = (k: string, max: number): string | null => (typeof c[k] === 'string' && (c[k] as string).length <= max ? c[k] as string : null);
  const id = s('id', 63); const name = s('name', 60); const icon = s('icon', 300); const publisher = s('publisher', 140);
  const description = s('description', 140); const consent = s('consent', 300); const entry = s('entry', 2000); const key = s('consentKey', 2400);
  if (!id || !APP_ID_RE.test(id) || !name || !icon || !publisher || !description || consent === null || !entry || !entryAllowed(entry) || key === null) return undefined;
  if (typeof c.source !== 'string' || !SOURCE_SET.has(c.source) || !Array.isArray(c.permissions) || c.permissions.some((p) => typeof p !== 'string')) return undefined;
  return {
    id, name, icon, publisher, description, verified: c.verified === true, source: c.source as AppSource, installed: c.installed === true,
    permissions: c.permissions as string[], consent, needsConsent: c.needsConsent === true, entry, consentKey: key,
  };
}

/**
 * The app a chat asks for by name: an exact name or id first (My apps → shared with you → market), then a name that contains
 * the words. Only the name and id — a publisher or a word in a description never picks an app (an unknown name answers one line).
 */
export function pickAppForName(rows: readonly AppRow[], name: string): AppCard | undefined {
  const want = name.trim().toLowerCase();
  if (!want) return undefined;
  const all = rows.flatMap((r) => r.apps);
  return all.find((a) => a.name.toLowerCase() === want || a.id === want)
    ?? all.find((a) => a.name.toLowerCase().includes(want) || a.id.includes(want.replace(/\s+/g, '-')));
}
