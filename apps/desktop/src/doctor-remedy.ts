// DOCTOR-REMEDY-CATALOG — the desktop app's one door for verified repair parts (WIN-FIRSTRUN-BUN-ADD-HANG · 12-18 14:0x).
// S: the Windows first run needs the CLI's dependencies; the npm registry road took 16 min+ on a fresh Windows 11 and a company
//    network can block the registry and our own domain alike.
// C: parts are content-addressed (sha256) and listed in a manifest signed with the desktop feed's Ed25519 key — the bytes may
//    come from any mirror or from a repair kit file; only the signature and the hash decide (fail-closed).
// Q: where does a symptom's part come from, and when is it trusted?
// A: findPart(): the PC's verified store → each mirror in policy order (short connect timeout, first verified wins) → none.
//    importKit(): a .elanous-kit file → the same checks → the store. Both report one code per failure for the screen and
//    the log (nothing is sent anywhere). The first run (first-run-win-native.ts) and the doctor read parts only through here.
//    Policy: graphs/policies/doctor-remedy.yaml.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { closeSync, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { clearPartials, downloadPart, noRoom, PartMismatch, type PartialPolicy } from './part-download.js';
import repairPolicyPack from '../../../graphs/policies/doctor-remedy.yaml';

export interface RepairMirror { id: string; base: string }
export interface RepairPolicy {
  mirrors: RepairMirror[];
  manifestName: string;
  partName: string;
  connectTimeoutMs: number;
  manifestTimeoutMs: number;
  partTimeoutMs: number;
  /** A download that brings nothing for this long is over. Absent = only the whole time counts. */
  partStallMs?: number;
  /** A cut download goes on from what it has (part-download.ts). */
  partial: PartialPolicy;
  manifestMaxBytes: number;
  trustedKeys: { kid: string; spki: string }[];
  symptoms: Record<string, string>;
  kit: { extension: string; magic: string };
  storeDir: string;
  keepGenerations: number;
  catalog: Record<string, RemedyEntry>;
  reinstallPointer: string;
}

export const REMEDY_KINDS = ['mirror-order', 'part', 'registry', 'kit', 'reinstall', 'ask-it'] as const;
export type RemedyKind = typeof REMEDY_KINDS[number];
export interface RemedyEntry { title: string; remedies: RemedyKind[] }

export function parseRepairPolicy(pack: unknown): RepairPolicy {
  const p = (pack as { doctor_remedy?: Record<string, unknown> })?.doctor_remedy;
  if (!p || p.version !== 1) throw new Error('doctor_remedy.version must be 1');
  const num = (k: string) => { const v = p[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`doctor_remedy.${k}`); return v; };
  const str = (k: string) => { const v = p[k]; if (typeof v !== 'string' || !v) throw new Error(`doctor_remedy.${k}`); return v; };
  const mirrors = p.mirrors as RepairMirror[];
  if (!Array.isArray(mirrors) || !mirrors.length || mirrors.some((m) => !m?.id || !/^https:\/\/.+\/$/.test(m.base ?? ''))) throw new Error('doctor_remedy.mirrors');
  const replicas = (p.replicas ?? []) as RepairMirror[];
  const hosts = p.replica_hosts as Record<string, string>;
  if (!Array.isArray(replicas)) throw new Error('doctor_remedy.replicas');
  for (const replica of replicas) {
    const url = new URL(replica.base);
    const host = hosts?.[replica.id];
    if (typeof host !== 'string' || !(host.startsWith('.') ? url.hostname.endsWith(host) : url.hostname === host)
      || url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || !url.pathname.endsWith('/')) {
      throw new Error('doctor_remedy.replicas');
    }
  }
  const keys = p.trusted_keys as { kid: string; spki: string }[];
  if (!Array.isArray(keys) || !keys.length || keys.some((k) => !/^[0-9a-f]{64}$/.test(k?.kid ?? '') || !k.spki)) throw new Error('doctor_remedy.trusted_keys');
  const kit = p.kit as { extension: string; magic: string };
  const partial = (k: string) => { const v = (p.partial as Record<string, unknown> | undefined)?.[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`doctor_remedy.partial.${k}`); return v; };
  const catalog: Record<string, RemedyEntry> = {};
  for (const [symptom, raw] of Object.entries((p.catalog ?? {}) as Record<string, { title?: unknown; remedies?: unknown }>)) {
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(symptom) || typeof raw?.title !== 'string' || !Array.isArray(raw.remedies)
      || raw.remedies.some((r) => !(REMEDY_KINDS as readonly string[]).includes(r as string))) throw new Error(`doctor_remedy.catalog.${symptom}`);
    catalog[symptom] = { title: raw.title, remedies: raw.remedies as RemedyKind[] };
  }
  return {
    mirrors: [...mirrors, ...replicas], manifestName: str('manifest_name'), partName: str('part_name'),
    connectTimeoutMs: num('connect_timeout_ms'), manifestTimeoutMs: num('manifest_timeout_ms'), partTimeoutMs: num('part_timeout_ms'), ...(p.part_stall_ms === undefined ? {} : { partStallMs: num('part_stall_ms') }),
    partial: { flushBytes: partial('flush_bytes'), flushMs: partial('flush_ms'), staleMs: partial('stale_ms'), keepMs: partial('keep_ms'), leftoverMs: partial('leftover_ms') },
    manifestMaxBytes: num('manifest_max_bytes'), trustedKeys: keys, symptoms: (p.symptoms ?? {}) as Record<string, string>,
    kit: { extension: kit?.extension ?? '.elanous-kit', magic: kit?.magic ?? 'ELANOUS-KIT 1' },
    storeDir: str('store_dir'), keepGenerations: Math.max(1, num('keep_generations')),
    catalog, reinstallPointer: str('reinstall_pointer'),
  };
}

let cached: RepairPolicy | null = null;
export function repairPolicy(): RepairPolicy { return (cached ??= parseRepairPolicy(repairPolicyPack)); }

// ── the signed manifest ──────────────────────────────────────────────────────────

export interface RepairPart {
  id: string;
  kind: string;
  symptom: string;
  name: string;
  sha256: string;
  size: number;
  /** The part fits this package (sha256 of the CLI package the app carries) — absent = any package. */
  /** Every key must equal the query's (package_sha256 · version · arch …) — absent = any. */
  match?: Record<string, string>;
  result_sha256?: string;
  min_app_version?: string;
}
/** A signed catalog row: replaces the base catalog's remedies for a symptom (the catalog grows without reinstalling). */
export interface ManifestRemedy { symptom: string; title: string; remedies: RemedyKind[]; min_app_version?: string }
/** `sequence` only grows: a device refuses a manifest at or below the highest it accepted (rollback / replay guard). */
export interface RepairManifest { v: 1; kid: string; sequence: number; published_at: string; parts: RepairPart[]; remedies?: ManifestRemedy[]; hotfix: unknown[]; signature: string }

/** One code per failure — the screen line and the log name it; nothing leaves the PC. */
export type RepairCode =
  | 'REPAIR_MANIFEST_UNREACHABLE' | 'REPAIR_MANIFEST_INVALID' | 'REPAIR_MANIFEST_UNTRUSTED'
  | 'REPAIR_PART_NOT_LISTED' | 'REPAIR_PART_UNREACHABLE' | 'REPAIR_PART_HASH_MISMATCH'
  | 'REPAIR_KIT_INVALID' | 'REPAIR_KIT_UNTRUSTED' | 'REPAIR_KIT_HASH_MISMATCH' | 'REPAIR_MANIFEST_ROLLBACK' | 'REPAIR_DISK_FULL';

export class RepairError extends Error {
  constructor(readonly code: RepairCode, message: string) { super(`${code}: ${message}`); }
}

/** The feed's canonical JSON (sorted keys) — the same bytes the publisher signs (desktop-feed-release-node.ts). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value as Record<string, unknown>).sort()
    .map((k) => JSON.stringify(k) + ':' + canonicalJson((value as Record<string, unknown>)[k])).join(',') + '}';
}

export function kidOf(spkiBase64: string): string {
  return createHash('sha256').update(Buffer.from(spkiBase64, 'base64')).digest('hex');
}

const SHA = /^[0-9a-f]{64}$/;
const NAME = /^[A-Za-z0-9._-]{1,120}$/;

/** Parse and verify a manifest (text or object): a trusted kid, a valid Ed25519 signature, well-formed parts. Throws RepairError. */
export function verifyManifest(input: string | unknown, keys = repairPolicy().trustedKeys, code: RepairCode = 'REPAIR_MANIFEST_UNTRUSTED'): RepairManifest {
  let m: Record<string, unknown>;
  try { m = (typeof input === 'string' ? JSON.parse(input) : input) as Record<string, unknown>; } catch { throw new RepairError('REPAIR_MANIFEST_INVALID', 'not JSON'); }
  if (!m || typeof m !== 'object' || m.v !== 1 || typeof m.signature !== 'string' || typeof m.kid !== 'string' || !Array.isArray(m.parts)
    || !Number.isSafeInteger(m.sequence) || (m.sequence as number) < 1) {
    throw new RepairError('REPAIR_MANIFEST_INVALID', 'missing v/kid/sequence/parts/signature');
  }
  const key = keys.find((k) => k.kid === m.kid && kidOf(k.spki) === k.kid);
  if (!key) throw new RepairError(code, `unknown signer ${String(m.kid).slice(0, 12)}`);
  const { signature, ...unsigned } = m;
  const ok = verify(null, Buffer.from(canonicalJson(unsigned)),
    createPublicKey({ key: Buffer.from(key.spki, 'base64'), format: 'der', type: 'spki' }), Buffer.from(signature as string, 'base64'));
  if (!ok) throw new RepairError(code, 'signature does not verify');
  for (const p of m.parts as RepairPart[]) {
    if (!p || !SHA.test(p.sha256 ?? '') || !NAME.test(p.name ?? '') || !(p.size > 0) || !p.kind || !p.symptom) {
      throw new RepairError('REPAIR_MANIFEST_INVALID', 'malformed part');
    }
  }
  return { hotfix: [], ...m } as unknown as RepairManifest;
}

/** Detached Ed25519 check over exact bytes against any of the trusted SPKI keys (key rotation = more than one). */
export function verifyDetached(bytes: Uint8Array, signature: Uint8Array, trustedSpki: readonly string[]): boolean {
  if (!signature.length) return false;
  return trustedSpki.some((spki) => {
    try { return verify(null, bytes, createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' }), signature); }
    catch { return false; }
  });
}

/** Rollback / replay guard: the device's highest accepted sequence (store/state.json) must be exceeded. */
export function checkSequence(sequence: number, lastSeen: number): void {
  if (!(sequence > lastSeen)) throw new RepairError('REPAIR_MANIFEST_ROLLBACK', `sequence ${sequence} is not newer than ${lastSeen}`);
}

export function lastSeenSequence(store: string): number {
  try { const n = (JSON.parse(readFileSync(join(store, 'state.json'), 'utf8')) as { lastSeenSequence?: unknown }).lastSeenSequence; return Number.isSafeInteger(n) ? n as number : 0; }
  catch { return 0; }
}
function rememberSequence(store: string, sequence: number) {
  mkdirSync(store, { recursive: true });
  if (sequence > lastSeenSequence(store)) writeFileSync(join(store, 'state.json'), JSON.stringify({ lastSeenSequence: sequence }));
}

/** Serialize writers of one store (two app windows, the app and the doctor): a lock folder; a stale one (> 10 min) is taken over. */
function withStoreLock<T>(store: string, fn: () => T): T {
  mkdirSync(store, { recursive: true });
  const lock = join(store, '.lock');
  const deadline = Date.now() + 30_000;
  for (;;) {
    try { mkdirSync(lock); break; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 600_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() > deadline) throw new RepairError('REPAIR_MANIFEST_INVALID', 'parts store is busy');
      const until = Date.now() + 50; while (Date.now() < until) { /* short spin: writers hold the lock for one rename */ }
    }
  }
  try { return fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

/** Make a verified list the store's current one — under the lock, re-checking the rollback guard right before the swap. */
function commitManifest(store: string, m: RepairManifest): void {
  withStoreLock(store, () => {
    checkSequence(m.sequence + 1, lastSeenSequence(store));
    saveManifest(store, m);
    rememberSequence(store, m.sequence);
  });
}

/** A per-writer temp name beside the destination (concurrent downloads of one part never share a temp file). */
const tmpBeside = (dest: string) => `${dest}.${process.pid}-${Math.random().toString(36).slice(2, 10)}.part`;

/** One line a person reads for a refusal: the cause and the next step. */
export function refusalLine(code: RepairCode | string): string {
  switch (code) {
    case 'REPAIR_MANIFEST_UNTRUSTED': case 'REPAIR_KIT_UNTRUSTED': return 'The repair list is not signed by Elanous — nothing was applied. Get a fresh repair kit from Elanous.';
    case 'REPAIR_MANIFEST_ROLLBACK': return 'This repair list is older than one already used here — nothing was applied. Get the latest repair kit.';
    case 'REPAIR_PART_HASH_MISMATCH': case 'REPAIR_KIT_HASH_MISMATCH': return 'A downloaded part was damaged or altered — nothing was applied. Try again or use a repair kit file.';
    case 'REPAIR_KIT_INVALID': return 'This file is not a usable Elanous repair kit (missing, empty or cut short). Download the kit again.';
    case 'REPAIR_PART_NOT_LISTED': return 'No repair part fits this version yet — Elanous will try the next remedy.';
    default: return 'No repair source could be reached — allow the Elanous download sites or import a repair kit file.';
  }
}

/** A part from caller-given sources (each tried once, in order); bytes must match size + sha256; written atomically, else nothing. */
export async function fetchFromSources(part: Pick<RepairPart, 'name' | 'sha256' | 'size'>, sources: readonly { id: string; get: (name: string) => Promise<Uint8Array> }[], dest: string): Promise<{ ok: true; mirror: string } | { ok: false; code: RepairCode; line: string }> {
  let code: RepairCode = 'REPAIR_PART_UNREACHABLE';
  for (const source of sources) {
    let bytes: Uint8Array;
    try { bytes = await source.get(part.name); } catch { continue; }
    if (bytes.length !== part.size || createHash('sha256').update(bytes).digest('hex') !== part.sha256) { code = 'REPAIR_PART_HASH_MISMATCH'; continue; }
    mkdirSync(join(dest, '..'), { recursive: true });
    const tmp = tmpBeside(dest);
    try { writeFileSync(tmp, bytes); renameSync(tmp, dest); } catch { rmSync(tmp, { force: true }); continue; }
    return { ok: true, mirror: source.id };
  }
  return { ok: false, code, line: refusalLine(code) };
}

function versionAtLeast(have: string, need?: string): boolean {
  if (!need) return true;
  const n = (v: string) => v.split(/[.+-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  const [a, b] = [n(have), n(need)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

export interface PartQuery { symptom: string; packageSha256?: string; appVersion: string; match?: Record<string, string> }

/** The manifest's part for a symptom: right kind, fits this package, this app is new enough. */
export function selectPart(manifest: RepairManifest, q: PartQuery, policy = repairPolicy()): RepairPart | null {
  const kind = policy.symptoms[q.symptom];
  if (!kind) return null;
  if (q.match?.input_sha256) {
    const first = remediesFor(q.symptom, q.appVersion, manifest, policy)?.remedies.find(r => r !== 'mirror-order');
    if (first !== 'part') return null;
  }
  const kinds = q.symptom === 'FIRSTRUN_DEPS_MISSING' ? [policy.symptoms.FIRSTRUN_DEPS_TREE, kind].filter(Boolean) : [kind];
  return kinds.flatMap((candidate) => manifest.parts.filter((p) => p.kind === candidate)).find((p) => p.symptom === q.symptom
    && (!q.packageSha256 || p.match?.package_sha256 === q.packageSha256)
    && (!q.match?.input_sha256 || (p.match?.input_sha256 === q.match.input_sha256 && SHA.test(p.result_sha256 ?? '')))
    && Object.entries(p.match ?? {}).every(([k, v]) => (k === 'package_sha256' ? q.packageSha256 : q.match?.[k]) === v)
    && versionAtLeast(q.appVersion, p.min_app_version)) ?? null;
}

/** The catalog row for a symptom: a signed manifest row (app new enough, known kinds only) over the shipped base row. */
export function remediesFor(symptom: string, appVersion: string, manifest: RepairManifest | null, policy = repairPolicy()): RemedyEntry | null {
  const row = manifest?.remedies?.find((r) => r.symptom === symptom && versionAtLeast(appVersion, r.min_app_version)
    && Array.isArray(r.remedies) && r.remedies.every((k) => (REMEDY_KINDS as readonly string[]).includes(k)));
  if (row) return { title: row.title, remedies: row.remedies };
  return policy.catalog[symptom] ?? null;
}

/** Mirrors in policy order, the ones a network preflight found open first (mirror-order remedy). */
export function orderMirrors(policy: RepairPolicy, open?: readonly string[]): RepairMirror[] {
  if (!open?.length) return policy.mirrors;
  const rank = (m: RepairMirror) => (open.includes(m.id) ? 0 : 1);
  return [...policy.mirrors].sort((a, b) => rank(a) - rank(b));
}

// ── the PC's store ──────────────────────────────────────────────────────────────

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path).on('error', reject).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex')));
  });
}

const partPath = (store: string, p: Pick<RepairPart, 'sha256' | 'name'>) => join(store, p.sha256, p.name);

const EARLIER = /^manifest-(\d+)\.json$/;

function saveManifest(store: string, m: RepairManifest) {
  mkdirSync(store, { recursive: true });
  const current = join(store, 'manifest.json');
  // The list being replaced stays beside the new one: it says which parts the release before needs to be rolled back to.
  try {
    const { sequence } = JSON.parse(readFileSync(current, 'utf8')) as { sequence: number };
    if (Number.isSafeInteger(sequence) && sequence < m.sequence) copyFileSync(current, join(store, `manifest-${sequence}.json`));
  } catch { /* no list yet, or one that cannot be read: storeKeepSet then keeps every part */ }
  const tmp = join(store, 'manifest.json.tmp');
  writeFileSync(tmp, JSON.stringify(m));
  renameSync(tmp, current);
}

/** The part names of each earlier signed list this PC accepted, the newest first. A list that does not verify is not counted. */
function earlierLists(store: string, before: number, policy: RepairPolicy): string[][] {
  return readdirSync(store).map((n) => EARLIER.exec(n)).filter((m): m is RegExpExecArray => m !== null && Number(m[1]) < before)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .flatMap((f) => { try { return [verifyManifest(readFileSync(join(store, f[0]), 'utf8'), policy.trustedKeys).parts.map((p) => p.sha256)]; } catch { return []; } });
}

/** A part already in the store whose bytes still hash right (the store's manifest was verified when saved — verified again). */
export async function storedPart(store: string, q: PartQuery, policy = repairPolicy()): Promise<{ path: string; part: RepairPart } | null> {
  const file = join(store, 'manifest.json');
  if (!existsSync(file)) return null;
  let m: RepairManifest;
  try { m = verifyManifest(readFileSync(file, 'utf8'), policy.trustedKeys); } catch { return null; }
  // the saved list must be the newest this PC accepted (state.json) — an older one put back is a rollback (review r1 ①)
  if (m.sequence < lastSeenSequence(store)) return null;
  const part = selectPart(m, q, policy);
  if (!part) return null;
  const path = partPath(store, part);
  if (!existsSync(path) || statSync(path).size !== part.size || await sha256File(path) !== part.sha256) return null;
  return { path, part };
}

/** Keep the parts the current manifest lists for the newest `keepGenerations` packages; remove the rest (user files: none here). */
export function pruneStore(store: string, keep: readonly string[]): string[] {
  if (!existsSync(store)) return [];
  const removed: string[] = [];
  for (const name of readdirSync(store)) {
    if (!SHA.test(name) || keep.includes(name)) continue;
    rmSync(join(store, name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

/** What the PC keeps: every part the store's current signed list names (all kinds, so a Bun part never evicts the dependency
 *  cache), `found` itself, and every part of the `keepGenerations - 1` releases before it, read from the signed lists those releases
 *  came with. A release whose parts are all kept already (only its list changed) is not counted as one. While fewer releases than
 *  that are known, every part stays: the time a folder was written does not say which release it belongs to. */
export function storeKeepSet(store: string, found: string, keepGenerations: number, policy = repairPolicy()): string[] {
  const keep = new Set([found]), all = () => [...new Set([...keep, ...readdirSync(store).filter((n) => SHA.test(n))])];
  let sequence: number;
  try {
    const m = verifyManifest(readFileSync(join(store, 'manifest.json'), 'utf8'), policy.trustedKeys);
    for (const p of m.parts) keep.add(p.sha256);
    sequence = m.sequence;
  } catch { // Without an authenticated list we cannot know which other kinds remain live: retain all parts.
    return all();
  }
  let missing = keepGenerations - 1;
  for (const parts of earlierLists(store, sequence, policy)) {
    if (missing <= 0) break;
    if (parts.every((sha) => keep.has(sha))) continue;
    for (const sha of parts) keep.add(sha);
    missing--;
  }
  return missing > 0 ? all() : [...keep];
}

// ── mirrors ─────────────────────────────────────────────────────────────────────

export type FetchLike = (url: string, init?: { signal?: AbortSignal; redirect?: 'follow'; headers?: Record<string, string> }) => Promise<Response>;

/** Response headers within the connect timeout (a black-holing proxy fails fast), the body within `bodyMs`. */
async function open(fetchImpl: FetchLike, url: string, connectMs: number, bodyMs: number, headers?: Record<string, string>): Promise<{ res: Response; done: () => void }> {
  const ac = new AbortController();
  const connect = setTimeout(() => ac.abort(), connectMs);
  const body = setTimeout(() => ac.abort(), bodyMs);
  try {
    const res = await fetchImpl(url, { signal: ac.signal, redirect: 'follow', ...(headers ? { headers } : {}) });
    clearTimeout(connect);
    if (!res.ok || !res.body) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return { res, done: () => clearTimeout(body) };
  } catch (error) {
    clearTimeout(connect); clearTimeout(body);
    throw error;
  }
}

/** Does any place the parts come from answer? Any answer counts: a refused file is not a missing internet. */
export async function anyMirrorAnswers(fetchImpl: FetchLike, policy: RepairPolicy = repairPolicy()): Promise<boolean> {
  const asked = orderMirrors(policy).map(async (m) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), policy.connectTimeoutMs); // wait-reason: a blocked place never answers
    try { const res = await fetchImpl(m.base + policy.manifestName, { signal: ac.signal, redirect: 'follow' }); void res.body?.cancel().catch(() => undefined); }
    finally { clearTimeout(timer); }
  });
  return Promise.any(asked).then(() => true, () => false);
}

export interface FindDeps { store: string; fetchImpl?: FetchLike; policy?: RepairPolicy; onLine?: (line: string) => void; openMirrors?: readonly string[] }
export type FindResult =
  | { ok: true; path: string; part: RepairPart; from: 'store' | string }
  | { ok: false; code: RepairCode; tried: { mirror: string; code: RepairCode; detail: string }[] };

/** Store → each mirror (manifest verified, part hashed) → the first that passes. Failures name their code per mirror. */
export async function findPart(q: PartQuery, deps: FindDeps): Promise<FindResult> {
  const policy = deps.policy ?? repairPolicy();
  const line = deps.onLine ?? (() => undefined);
  clearPartials(deps.store, policy.partial);
  const have = await storedPart(deps.store, q, policy);
  if (have && !q.match?.input_sha256) { line(`[repair] ${q.symptom}: ${have.part.name} from the PC's verified store`); return { ok: true, ...have, from: 'store' }; }
  const fetchImpl = deps.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const tried: { mirror: string; code: RepairCode; detail: string }[] = [];
  let checkedManifest = false;
  for (const mirror of orderMirrors(policy, deps.openMirrors)) {
    let manifest: RepairManifest;
    try {
      const { res, done } = await open(fetchImpl, mirror.base + policy.manifestName, policy.connectTimeoutMs, policy.manifestTimeoutMs);
      const text = await res.text().finally(done);
      if (text.length > policy.manifestMaxBytes) throw new RepairError('REPAIR_MANIFEST_INVALID', 'too large');
      manifest = verifyManifest(text, policy.trustedKeys);
      // a mirror may serve an older list than this PC already used (stale cache or replay): never step back
      const seen = lastSeenSequence(deps.store);
      if (seen) checkSequence(manifest.sequence + 1, seen);
    } catch (error) {
      const code = error instanceof RepairError ? error.code : 'REPAIR_MANIFEST_UNREACHABLE';
      tried.push({ mirror: mirror.id, code, detail: String((error as Error)?.message ?? error).slice(0, 160) });
      line(`[repair] ${mirror.id}: ${code}`);
      continue;
    }
    checkedManifest = true;
    const part = selectPart(manifest, q, policy);
    if (!part) {
      tried.push({ mirror: mirror.id, code: 'REPAIR_PART_NOT_LISTED', detail: q.symptom });
      line(`[repair] ${mirror.id}: REPAIR_PART_NOT_LISTED`);
      if (have && q.match?.input_sha256) { commitManifest(deps.store, manifest); return { ok: false, code: 'REPAIR_PART_NOT_LISTED', tried }; }
      continue;
    }
    if (have && have.part.sha256 === part.sha256 && have.part.name === part.name && have.part.size === part.size) {
      commitManifest(deps.store, manifest);
      line(`[repair] ${q.symptom}: ${part.name} from the PC's verified store`);
      return { ok: true, path: have.path, part, from: 'store' };
    }
    const dest = partPath(deps.store, part);
    try {
      line(`[repair] ${q.symptom}: downloading ${part.name} (${Math.round(part.size / 1048576)} MB) from ${mirror.id}`);
      const url = mirror.base + policy.partName.replace('{sha256}', part.sha256).replace('{name}', part.name);
      await downloadPart({ dest, size: part.size, sha256: part.sha256, mirror: mirror.id, policy: policy.partial, stallMs: policy.partStallMs,
        get: (headers) => open(fetchImpl, url, policy.connectTimeoutMs, policy.partTimeoutMs, headers), onLine: (l) => line(`[repair] ${q.symptom}: ${l}`) });
      commitManifest(deps.store, manifest);
      line(`[repair] ${q.symptom}: ${part.name} verified (sha256 ${part.sha256.slice(0, 12)}…) from ${mirror.id}`);
      return { ok: true, path: dest, part, from: mirror.id };
    } catch (error) {
      const code = error instanceof RepairError ? error.code : noRoom(error) ? 'REPAIR_DISK_FULL' : error instanceof PartMismatch ? 'REPAIR_PART_HASH_MISMATCH' : 'REPAIR_PART_UNREACHABLE';
      tried.push({ mirror: mirror.id, code, detail: String((error as Error)?.message ?? error).slice(0, 160) });
      line(`[repair] ${mirror.id}: ${code}`);
      if (code === 'REPAIR_DISK_FULL') return { ok: false, code, tried }; // no other mirror helps
    }
  }
  if (have && !checkedManifest) { line(`[repair] ${q.symptom}: ${have.part.name} from the PC's verified store`); return { ok: true, ...have, from: 'store' }; }
  const code = tried.some((t) => t.code === 'REPAIR_PART_HASH_MISMATCH') ? 'REPAIR_PART_HASH_MISMATCH'
    : tried.some((t) => t.code === 'REPAIR_MANIFEST_UNTRUSTED') ? 'REPAIR_MANIFEST_UNTRUSTED'
    : tried.every((t) => t.code === 'REPAIR_PART_NOT_LISTED') && tried.length ? 'REPAIR_PART_NOT_LISTED'
    : 'REPAIR_MANIFEST_UNREACHABLE';
  return { ok: false, code, tried };
}

/** The same door for synchronous callers (the CLI's Windows runtime installers run curl.exe): store → mirrors in order →
 *  null. `download(url, outPath)` must return true only on a complete HTTPS download; the manifest signature, the listed
 *  size and sha256 decide as in findPart. */
export function findPartSync(q: PartQuery, deps: { store: string; download: (url: string, outPath: string) => boolean;
  policy?: RepairPolicy; onLine?: (line: string) => void }): { path: string; part: RepairPart; from: string } | null {
  const policy = deps.policy ?? repairPolicy();
  const line = deps.onLine ?? (() => undefined);
  const hashOf = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const cached = join(deps.store, 'manifest.json');
  if (existsSync(cached)) {
    try {
      const m = verifyManifest(readFileSync(cached, 'utf8'), policy.trustedKeys);
      const part = selectPart(m, q, policy);
      const path = part && partPath(deps.store, part);
      if (part && path && existsSync(path) && statSync(path).size === part.size && hashOf(path) === part.sha256) {
        line(`[repair] ${q.symptom}: ${part.name} from the PC's verified store`);
        return { path, part, from: 'store' };
      }
    } catch { /* fall through to the mirrors */ }
  }
  mkdirSync(deps.store, { recursive: true });
  for (const mirror of policy.mirrors) {
    const tmpManifest = join(deps.store, `manifest.${mirror.id}.tmp`);
    try {
      if (!deps.download(mirror.base + policy.manifestName, tmpManifest)) { line(`[repair] ${mirror.id}: REPAIR_MANIFEST_UNREACHABLE`); continue; }
      const m = verifyManifest(readFileSync(tmpManifest, 'utf8'), policy.trustedKeys);
      const seen = lastSeenSequence(deps.store);
      if (seen) checkSequence(m.sequence + 1, seen);
      const part = selectPart(m, q, policy);
      if (!part) {
        const eligibleIgnoringVersion = selectPart(m, { ...q, appVersion: '999999999.999999999.999999999' }, policy);
        line(`[repair] ${mirror.id}: ${eligibleIgnoringVersion ? 'app too old' : 'REPAIR_PART_NOT_LISTED'}`);
        continue;
      }
      const dest = partPath(deps.store, part);
      mkdirSync(join(dest, '..'), { recursive: true });
      const tmp = tmpBeside(dest);
      const url = mirror.base + policy.partName.replace('{sha256}', part.sha256).replace('{name}', part.name);
      if (!deps.download(url, tmp)) {
        rmSync(tmp, { force: true });
        line(`[repair] ${mirror.id}: REPAIR_PART_UNREACHABLE`);
        continue;
      }
      if (statSync(tmp).size !== part.size || hashOf(tmp) !== part.sha256) {
        rmSync(tmp, { force: true });
        line(`[repair] ${mirror.id}: REPAIR_PART_HASH_MISMATCH`);
        continue;
      }
      renameSync(tmp, dest);
      commitManifest(deps.store, m);
      line(`[repair] ${q.symptom}: ${part.name} verified (sha256 ${part.sha256.slice(0, 12)}…) from ${mirror.id}`);
      return { path: dest, part, from: mirror.id };
    } catch (error) {
      line(`[repair] ${mirror.id}: ${error instanceof RepairError ? error.code : 'REPAIR_MANIFEST_UNREACHABLE'}`);
    } finally { rmSync(tmpManifest, { force: true }); }
  }
  return null;
}

// ── the offline repair kit (.elanous-kit) ─────────────────────────────────────────
// Layout: `<magic>\n<header bytes>\n<header JSON>` then each part's bytes in header order.
// header = { manifest: <signed manifest>, parts: [{ sha256, size }] } — every part must be listed in the signed manifest.

export interface KitHeader { manifest: RepairManifest; parts: { sha256: string; size: number }[] }

export function kitPrefix(header: KitHeader, magic = repairPolicy().kit.magic): Buffer {
  const json = Buffer.from(JSON.stringify(header));
  return Buffer.from(`${magic}\n${json.length}\n${json.toString('utf8')}`);
}

function readHeader(path: string, magic: string): { header: KitHeader; offset: number } {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(64);
    const n = readSync(fd, head, 0, 64, 0);
    const text = head.subarray(0, n).toString('latin1');
    const m = new RegExp(`^${magic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n(\\d{1,7})\\n`).exec(text);
    if (!m) throw new RepairError('REPAIR_KIT_INVALID', 'not a repair kit');
    const len = Number(m[1]);
    const start = m[0].length;
    const json = Buffer.alloc(len);
    if (readSync(fd, json, 0, len, start) !== len) throw new RepairError('REPAIR_KIT_INVALID', 'truncated header');
    let header: KitHeader;
    try { header = JSON.parse(json.toString('utf8')) as KitHeader; } catch { throw new RepairError('REPAIR_KIT_INVALID', 'header is not JSON'); }
    return { header, offset: start + len };
  } finally { closeSync(fd); }
}

/** Import a repair kit: the manifest must verify, every part must be listed and hash right; then they join the PC's store. */
export async function importKit(kitPath: string, store: string, policy = repairPolicy()): Promise<{ ok: true; parts: RepairPart[] } | { ok: false; code: RepairCode; detail: string }> {
  try {
    const { header, offset } = readHeader(kitPath, policy.kit.magic);
    const manifest = verifyManifest(header.manifest, policy.trustedKeys, 'REPAIR_KIT_UNTRUSTED');
    const seen = lastSeenSequence(store);
    if (seen) checkSequence(manifest.sequence + 1, seen);
    if (!Array.isArray(header.parts) || !header.parts.length) throw new RepairError('REPAIR_KIT_INVALID', 'no parts');
    let at = offset;
    const total = statSync(kitPath).size;
    const imported: RepairPart[] = [];
    for (const entry of header.parts) {
      const part = manifest.parts.find((p) => p.sha256 === entry.sha256 && p.size === entry.size);
      if (!part) throw new RepairError('REPAIR_KIT_UNTRUSTED', 'a part is not in the signed manifest');
      if (at + part.size > total) throw new RepairError('REPAIR_KIT_INVALID', 'truncated part');
      const dest = partPath(store, part);
      mkdirSync(join(dest, '..'), { recursive: true });
      const tmp = tmpBeside(dest);
      const h = createHash('sha256');
      const tap = new Transform({ transform(chunk: Buffer, _e, cb) { h.update(chunk); cb(null, chunk); } });
      await pipeline(createReadStream(kitPath, { start: at, end: at + part.size - 1 }), tap, createWriteStream(tmp));
      if (h.digest('hex') !== part.sha256) { rmSync(tmp, { force: true }); throw new RepairError('REPAIR_KIT_HASH_MISMATCH', part.name); }
      renameSync(tmp, dest);
      imported.push(part);
      at += part.size;
    }
    commitManifest(store, manifest);
    return { ok: true, parts: imported };
  } catch (error) {
    if (error instanceof RepairError) return { ok: false, code: error.code, detail: error.message };
    return { ok: false, code: 'REPAIR_KIT_INVALID', detail: String((error as Error)?.message ?? error).slice(0, 160) };
  }
}

/** The line a person reads when no source had the part (the registry road comes next). */
export function repairMissLine(result: Extract<FindResult, { ok: false }>, policy = repairPolicy()): string {
  const hosts = policy.mirrors.map((m) => new URL(m.base).host).join(', ');
  return `[repair] no verified part (${result.code}) — tried ${result.tried.map((t) => `${t.mirror}=${t.code}`).join(' · ') || 'none'}; `
    + `allow ${hosts} or import a repair kit file (${policy.kit.extension})`;
}
