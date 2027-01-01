// RELEASE-RETENTION — the bucket keeps what the live signed lists reference plus the recent N releases; the rest is an orphan
// that goes only after a grace period, and every run leaves a receipt.
// S: P0 never deleted anything (desktop-update-feed.yaml keep_versions was a target), so releases/ and feed/doctor-remedy/ only grew.
// C: «referenced» = the versions the live pointer / latest.yml name, or the parts the live signed doctor-remedy manifest lists.
//    A release version is kept when referenced, then newest-first until `keep_versions` (the 5-release ceiling). Anything else
//    is an orphan: `grace` begins at its first persisted unreferenced observation.
// Q: what if the live list could not be read? → nothing is deleted (fail-closed) — an empty reference set is a refusal, not «all orphans».
// A: planReleaseRetention / planPartRetention are pure; runRetention applies them through an injected lister/deleter/receipt writer
//    (gcloud in `bun scripts/release-loop/release-retention.ts --scope feed|doctor-remedy [--apply]`; default = dry run).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compare, valid } from 'semver';
import { parse } from 'yaml';
import { changedEnv } from './node-verdict.js';
import { parseRepairPolicy, verifyManifest, type RepairManifest, type RepairPolicy } from '../../apps/desktop/src/doctor-remedy.js';

export interface PublishConfig { bucket: string; prefix: string; repo: string; tag: string; manifestCache: string; partCache: string }

export function publishConfig(root = resolve(import.meta.dir, '../..')): { policy: RepairPolicy; publish: PublishConfig } {
  const raw = parse(readFileSync(join(root, 'graphs/policies/doctor-remedy.yaml'), 'utf8'));
  const feed = parse(readFileSync(join(root, 'graphs/policies/desktop-update-feed.yaml'), 'utf8')) as { bucket: string };
  const p = raw.doctor_remedy.publish;
  return { policy: parseRepairPolicy(raw), publish: { bucket: feed.bucket.replace(/\/$/, ''), prefix: p.bucket_prefix, repo: p.github_repo,
    tag: p.github_tag, manifestCache: p.manifest_cache_control, partCache: p.part_cache_control } };
}

/** The live list across every mirror — fail-closed (review r1 ③): a mirror that errors or serves an unverifiable list stops
 *  the publish (a guessed «none» would re-issue sequence 1, which devices refuse, and drop the catalog). 404 everywhere = first
 *  publish. Mirrors that disagree → the highest sequence wins (the next list must exceed it). */
export async function readLive(policy: RepairPolicy, fetchImpl: typeof fetch = fetch, origin?: () => string | null): Promise<RepairManifest | null> {
  let best: RepairManifest | null = null;
  // the bucket itself first: the CDN caches the list for 60 s, so two publishes in a row would otherwise merge into a stale
  // list and drop the first one's part (seen 12-18: bun then node within 20 s → bun fell out)
  const originText = origin?.();
  if (originText) best = verifyManifest(originText, policy.trustedKeys);
  for (const m of policy.mirrors) {
    let res: Response;
    try { res = await fetchImpl(m.base + policy.manifestName, { signal: AbortSignal.timeout(policy.manifestTimeoutMs) }); }
    catch (error) { throw new Error(`live manifest on ${m.id} unreachable — publish stopped (${String((error as Error)?.message ?? error).slice(0, 120)})`); }
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`live manifest on ${m.id} answered HTTP ${res.status} — publish stopped`);
    const live = verifyManifest(await res.text(), policy.trustedKeys);
    if (!best || live.sequence > best.sequence) best = live;
  }
  return best;
}

export interface StoredObject { name: string; updated: string; generation?: string }
export interface RetentionConfig { keepReleases: number; orphanGraceMs: number; receiptsPrefix: string }
export type Action = 'keep' | 'grace' | 'delete';
export interface Decision { name: string; action: Action; reason: string }
export interface RetentionPlan { scope: string; decisions: Decision[]; refused?: string }

const DAY = 86_400_000;

export function retentionConfig(root = resolve(import.meta.dir, '../..')): RetentionConfig {
  const feed = parse(readFileSync(join(root, 'graphs/policies/desktop-update-feed.yaml'), 'utf8')) as {
    keep_versions: number; retention: { orphan_grace_days: number; receipts_prefix: string } };
  if (!Number.isInteger(feed.keep_versions) || feed.keep_versions < 1) throw new Error('keep_versions must be a positive integer');
  return { keepReleases: feed.keep_versions, orphanGraceMs: feed.retention.orphan_grace_days * DAY, receiptsPrefix: feed.retention.receipts_prefix };
}

function orphanAction(): { action: Action; reason: string } {
  // Age is assigned only after the observation journal has been read.
  return { action: 'grace', reason: 'orphan awaiting observation' };
}

/** `releases/<version>/<file>` objects. Versions not in `referenced` compete for the slots the ceiling leaves. */
export function planReleaseRetention(objects: StoredObject[], referenced: ReadonlySet<string>, cfg: RetentionConfig, now: number, releasesPrefix = 'releases/'): RetentionPlan {
  if (!referenced.size) return { scope: 'feed', decisions: [], refused: 'no referenced versions (live pointer unreadable) — nothing deleted' };
  const byVersion = new Map<string, StoredObject[]>();
  const stray: StoredObject[] = [];
  for (const o of objects) {
    const v = o.name.startsWith(releasesPrefix) ? o.name.slice(releasesPrefix.length).split('/')[0] : undefined;
    if (v && valid(v) && o.name.slice(releasesPrefix.length).includes('/')) byVersion.set(v, [...(byVersion.get(v) ?? []), o]);
    else stray.push(o); // not a release folder object: never touched
  }
  const kept = new Set([...referenced].filter((v) => byVersion.has(v)));
  for (const v of [...byVersion.keys()].filter((v) => !kept.has(v)).sort((a, b) => compare(b, a))) {
    if (kept.size >= cfg.keepReleases) break;
    kept.add(v);
  }
  const decisions: Decision[] = stray.map((o) => ({ name: o.name, action: 'keep', reason: 'not a release folder' }));
  for (const [v, objs] of byVersion) {
    const d: { action: Action; reason: string } = kept.has(v)
      ? { action: 'keep', reason: referenced.has(v) ? 'referenced by the live feed' : 'recent release' }
      : orphanAction();
    for (const o of objs) decisions.push({ name: o.name, ...d });
  }
  return { scope: 'feed', decisions };
}

/** `feed/doctor-remedy/<sha256>-<name>` parts: the live signed manifest's parts stay; manifest.json always stays. */
export function planPartRetention(objects: StoredObject[], referencedSha: ReadonlySet<string>, cfg: RetentionConfig, now: number, prefix: string, manifestName: string): RetentionPlan {
  if (!referencedSha.size) return { scope: 'doctor-remedy', decisions: [], refused: 'no referenced parts (live manifest unreadable) — nothing deleted' };
  const decisions = objects.map((o): Decision => {
    if (!o.name.startsWith(prefix)) return { name: o.name, action: 'keep', reason: 'outside part prefix' };
    const file = o.name.slice(prefix.length);
    if (file === manifestName) return { name: o.name, action: 'keep', reason: 'the live signed manifest' };
    const sha = /^([0-9a-f]{64})-/.exec(file)?.[1];
    if (!sha) return { name: o.name, action: 'keep', reason: 'not a part file' };
    if (referencedSha.has(sha)) return { name: o.name, action: 'keep', reason: 'listed in the live manifest' };
    return { name: o.name, ...orphanAction() };
  });
  return { scope: 'doctor-remedy', decisions };
}

/** History is contiguous; an absent or untrusted generation must not be guessed away. */
export async function collectRecentPartReferences<T extends { sequence: number; parts: { sha256: string }[] }>(live: T, keep: number, read: (path: string) => Promise<string | null>, verify: (text: string) => T): Promise<Set<string>> {
  if (!Number.isSafeInteger(live.sequence) || live.sequence < 1 || !Number.isSafeInteger(keep) || keep < 1) throw new Error('invalid history bounds');
  const refs = new Set<string>();
  const add = (manifest: T, sequence: number) => {
    if (manifest.sequence !== sequence || !Array.isArray(manifest.parts)) throw new Error('invalid history generation');
    for (const p of manifest.parts) {
      if (!/^[0-9a-f]{64}$/.test(p.sha256)) throw new Error('invalid part digest');
      refs.add(p.sha256);
    }
  };
  add(live, live.sequence);
  for (let sequence = live.sequence - 1; sequence >= Math.max(1, live.sequence - keep + 1); sequence--) {
    const text = await read(`history/manifest-${sequence}.json`);
    if (text === null) throw new Error('required manifest history missing');
    add(verify(text), sequence);
  }
  if (!refs.size) throw new Error('no referenced parts');
  return refs;
}

export interface Receipt { v: 1; scope: string; at: string; dry: boolean; refused?: string; keep: number; grace: string[]; deleted: string[]; failed: string[] }

export interface ObservationState { v: 1; scope: string; orphans: Record<string, string> }
export interface ObservationIO {
  read(scope: string): Promise<{ state: ObservationState | null; generation: string }>;
  write(scope: string, state: ObservationState, generation: string): Promise<void>;
}

export interface CoordinationLease {
  v: 1;
  scope: string;
  role: 'retention' | 'publish';
  holder: string;
  expiresAt: string;
}

export interface LeaseHandle {
  scope: string;
  holder: string;
  generation: string;
}

export interface LeaseStore {
  read(scope: string): Promise<{ lease: CoordinationLease | null; generation: string }>;
  write(scope: string, lease: CoordinationLease, generation: string): Promise<string>;
  remove(scope: string, generation: string): Promise<void>;
}

export interface CoordinationIO {
  acquire(scope: string, role: 'retention' | 'publish', now: Date): Promise<LeaseHandle>;
  verify(scope: string, lease: LeaseHandle, now: Date): Promise<boolean>;
  release(scope: string, lease: LeaseHandle): Promise<void>;
  isReferenced?(name: string): Promise<boolean>;
}

const DEFAULT_LEASE_TTL_MS = 15 * 60_000;

function isValidLease(lease: unknown, scope: string): lease is CoordinationLease {
  if (!lease || typeof lease !== 'object' || Array.isArray(lease)) return false;
  const candidate = lease as Partial<CoordinationLease>;
  return candidate.v === 1 && candidate.scope === scope
    && (candidate.role === 'retention' || candidate.role === 'publish')
    && typeof candidate.holder === 'string' && candidate.holder.length > 0
    && typeof candidate.expiresAt === 'string' && Number.isFinite(Date.parse(candidate.expiresAt));
}

export function createScopeCoordination(
  store: LeaseStore,
  options: { ttlMs?: number; holder?: string; isReferenced?: (name: string) => Promise<boolean> } = {},
): CoordinationIO {
  const ttlMs = options.ttlMs ?? DEFAULT_LEASE_TTL_MS;
  const holder = options.holder ?? `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  return {
    async acquire(scope, role, now) {
      if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error('invalid coordination lease ttl');
      const { lease, generation } = await store.read(scope);
      if (!/^(0|[1-9][0-9]*)$/.test(generation) || (lease === null) !== (generation === '0')) {
        throw new Error('invalid coordination lease state');
      }
      if (lease !== null) {
        if (!isValidLease(lease, scope)) throw new Error('invalid coordination lease');
        if (Date.parse(lease.expiresAt) > now.getTime()) {
          throw new Error(`coordination lease held by ${lease.role}:${lease.holder}`);
        }
      }
      const next: CoordinationLease = {
        v: 1, scope, role, holder, expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
      };
      const nextGeneration = await store.write(scope, next, generation);
      return { scope, holder, generation: nextGeneration };
    },
    async verify(scope, handle, now) {
      const { lease, generation } = await store.read(scope);
      return isValidLease(lease, scope)
        && lease.holder === handle.holder
        && generation === handle.generation
        && Date.parse(lease.expiresAt) > now.getTime();
    },
    async release(scope, handle) {
      await store.remove(scope, handle.generation);
    },
    ...(options.isReferenced ? { isReferenced: options.isReferenced } : {}),
  };
}

/** Persist each successful observation with a generation precondition before using it for age. */
export async function runRetention(
  plan: RetentionPlan,
  io: {
    remove(name: string): Promise<void>;
    writeReceipt(name: string, body: string): Promise<void>;
    observations: ObservationIO;
    coordination?: CoordinationIO;
  },
  apply: boolean,
  now: Date,
  receiptsPrefix: string,
  graceMs: number,
): Promise<Receipt> {
  let refused = plan.refused;
  let decisions = plan.decisions;
  const invalidGrace = !Number.isFinite(graceMs) || graceMs < 0;
  try {
    if (invalidGrace) throw new Error('invalid orphan grace period');
    const { state, generation } = await io.observations.read(plan.scope);
    if (!/^(0|[1-9][0-9]*)$/.test(generation) || (state === null) !== (generation === '0') || (state !== null && (typeof state !== 'object' || state.v !== 1 || state.scope !== plan.scope || !state.orphans || typeof state.orphans !== 'object' || Array.isArray(state.orphans) || Object.values(state.orphans).some(v => typeof v !== 'string' || !Number.isFinite(Date.parse(v)))))) throw new Error('invalid observation state');
    const orphans: Record<string, string> = Object.create(null);
    // An unreadable reference set interrupts the observation history.
    if (!plan.refused) {
      decisions = plan.decisions.map(d => {
        if (d.action === 'keep') return d;
        const previous = state?.orphans[d.name];
        const first = previous && Date.parse(previous) <= now.getTime() ? previous : now.toISOString();
        orphans[d.name] = first;
        const expired = !!previous && Date.parse(previous) <= now.getTime() && now.getTime() - Date.parse(first) >= graceMs;
        return { ...d, action: expired ? 'delete' as const : 'grace' as const, reason: expired ? 'orphan past grace' : 'orphan inside grace' };
      });
    }
    // Dry runs do not start a clock. CAS prevents overlapping runs from losing a reset.
    if (apply) await io.observations.write(plan.scope, { v: 1, scope: plan.scope, orphans }, generation);
  } catch {
    refused = refused ?? (invalidGrace ? 'invalid orphan grace period — nothing deleted' : 'observation state unavailable or changed — nothing deleted');
    decisions = plan.decisions.map(d => d.action === 'keep' ? d : { ...d, action: 'grace' as const });
  }
  const candidates = decisions.filter(d => d.action === 'delete');
  const deleted: string[] = [];
  const failed: string[] = [];
  if (apply && !refused && candidates.length > 0) {
    if (!io.coordination) {
      refused = 'unsafe deletion: retention and publication are not coordinated';
    } else {
      let lease: LeaseHandle | undefined;
      try {
        lease = await io.coordination.acquire(plan.scope, 'retention', now);
      } catch {
        refused = 'unsafe deletion: retention and publication are not coordinated';
      }
      if (lease) {
        try {
          for (const candidate of candidates) {
            const validLease = await io.coordination.verify(plan.scope, lease, now).catch(() => false);
            if (!validLease) {
              refused = refused ?? 'coordination lease lost during deletion';
              break;
            }
            if (io.coordination.isReferenced) {
              let referenced = true;
              try { referenced = await io.coordination.isReferenced(candidate.name); } catch { referenced = true; }
              if (referenced) {
                refused = refused ?? 'unsafe deletion: candidate became referenced during coordination';
                continue;
              }
            }
            try {
              await io.remove(candidate.name);
              deleted.push(candidate.name);
            } catch {
              failed.push(candidate.name);
            }
          }
        } finally {
          await io.coordination.release(plan.scope, lease).catch(() => {});
        }
      }
    }
  }
  const deletedSet = new Set(deleted);
  const failedSet = new Set(failed);
  const receipt: Receipt = { v: 1, scope: plan.scope, at: now.toISOString(), dry: !apply, ...(refused ? { refused } : {}),
    keep: decisions.filter(d => d.action === 'keep').length,
    // Refused or unverified candidates remain pending in grace rather than silently disappearing.
    grace: decisions.filter(d => d.action === 'grace' || (apply && d.action === 'delete' && !deletedSet.has(d.name) && !failedSet.has(d.name))).map(d => d.name),
    deleted: apply ? deleted : candidates.map(d => d.name), failed };
  if (apply) await io.writeReceipt(`${receiptsPrefix}${plan.scope}-${now.toISOString().replace(/[:.]/g, '-')}.json`, JSON.stringify(receipt));
  return receipt;
}

/** The upload identity of the desktop feed, set once before the first call. */
let as: { args: string[]; env?: Record<string, string | undefined> } = { args: [] };

function gcloud(args: string[], input?: string): string {
  const r = spawnSync('gcloud', [...args, ...as.args], { encoding: 'utf8', input, ...(as.env ? { env: changedEnv(as.env) } : {}), maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`gcloud ${args.slice(0, 3).join(' ')} failed: ${(r.stderr ?? '').slice(-200)}`);
  return r.stdout;
}

/** Read every listed active updater manifest as well as every platform version in the pointer. */
export async function collectFeedReferences(names: readonly string[], prefix: string, required: readonly string[], get: (path: string) => Promise<Response>): Promise<Set<string>> {
  const read = async (path: string) => {
    const response = await get(path);
    if (!response.ok) throw new Error(`unreadable feed reference: ${path}`);
    return response.text();
  };
  const pointer = JSON.parse(await read('pointer.json')) as { v?: unknown; channels?: Record<string, Record<string, unknown>> };
  if (pointer?.v !== 1 || !pointer.channels || typeof pointer.channels !== 'object' || Array.isArray(pointer.channels) || !Object.keys(pointer.channels).length) throw new Error('invalid pointer');
  const refs = new Set<string>();
  const add = (value: unknown) => { if (typeof value !== 'string' || !valid(value)) throw new Error('invalid reference version'); refs.add(value); };
  for (const [channel, entry] of Object.entries(pointer.channels)) {
    if (!['stable', 'dev'].includes(channel) || !entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('invalid channel');
    add(entry.version);
    for (const platform of ['win32', 'darwin', 'linux']) {
      const value = entry[platform];
      if (value === undefined) continue;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid platform');
      const version = (value as { version?: unknown }).version;
      if (version !== undefined) add(version);
    }
  }
  const paths = names.filter(n => n.startsWith(prefix)).map(n => n.slice(prefix.length)).filter(path => /^(stable|dev)\/(?:mac|win)-[a-z0-9]+\/(?:latest|dev)(?:-mac)?\.yml$/.test(path));
  for (const path of required) if (!paths.includes(path)) throw new Error(`missing feed reference: ${path}`);
  if (!paths.length) throw new Error('no updater manifests');
  for (const path of paths) {
    const manifest = parse(await read(path)) as { version?: unknown } | null;
    add(manifest?.version);
  }
  return refs;
}

export function listBucket(url: string, run: typeof gcloud = gcloud): StoredObject[] {
  const rows: unknown = JSON.parse(run(['storage', 'ls', '--recursive', '--json', url]));
  if (!Array.isArray(rows)) throw new Error('invalid bucket listing');
  return rows.map((row: { metadata?: { name?: unknown; updated?: unknown; generation?: unknown } } | null) => {
    const name = row?.metadata?.name;
    const updated = row?.metadata?.updated;
    const generation = row?.metadata?.generation;
    if (typeof name !== 'string' || !name || typeof updated !== 'string' || !Number.isFinite(Date.parse(updated))) throw new Error('invalid bucket listing object');
    const obj: StoredObject = { name, updated };
    if (typeof generation === 'string' && /^[1-9][0-9]*$/.test(generation)) obj.generation = generation;
    else if (typeof generation === 'number' && Number.isSafeInteger(generation) && generation > 0) obj.generation = String(generation);
    return obj;
  });
}

export function gcsLeaseStore(bucket: string, receiptsPrefix: string, run: typeof gcloud = gcloud): LeaseStore {
  const cleanBucket = bucket.replace(/\/$/, '');
  const objectName = (scope: string) => `${receiptsPrefix}coordination-${scope}.json`;
  return {
    read: async (scope) => {
      const name = objectName(scope);
      // An exact-object listing fails when the lock does not exist; list the bucket
      // instead so a first run can distinguish absence from a failed read.
      const rows: unknown = JSON.parse(run(['storage', 'ls', '--recursive', '--json', cleanBucket]));
      if (!Array.isArray(rows)) throw new Error('invalid coordination lease listing');
      const row = rows.find((r: { metadata?: { name?: string; generation?: string | number } }) => r?.metadata?.name === name);
      if (!row) return { lease: null, generation: '0' };
      const generation = String(row.metadata?.generation ?? '');
      if (!/^[1-9][0-9]*$/.test(generation)) throw new Error('missing coordination lease generation');
      return { lease: JSON.parse(run(['storage', 'cat', `${cleanBucket}/${name}#${generation}`])) as CoordinationLease, generation };
    },
    write: async (scope, lease, generation) => {
      const name = objectName(scope);
      run(['storage', 'cp', '-', `${cleanBucket}/${name}`, '--content-type=application/json', `--if-generation-match=${generation}`], JSON.stringify(lease));
      const rows = JSON.parse(run(['storage', 'ls', '--json', `${cleanBucket}/${name}`])) as Array<{ metadata?: { name?: string; generation?: string | number } }>;
      const row = Array.isArray(rows) ? rows.find(r => r.metadata?.name === name) : undefined;
      const nextGeneration = String(row?.metadata?.generation ?? '');
      if (!/^[1-9][0-9]*$/.test(nextGeneration)) throw new Error('missing written coordination lease generation');
      return nextGeneration;
    },
    remove: async (scope, generation) => {
      run(['storage', 'rm', `${cleanBucket}/${objectName(scope)}`, `--if-generation-match=${generation}`]);
    },
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const scope = argv[argv.indexOf('--scope') + 1];
  const apply = argv.includes('--apply');
  if (scope !== 'feed' && scope !== 'doctor-remedy') { console.error('usage: --scope feed|doctor-remedy [--apply]  (default: dry run)'); process.exit(2); }
  const cfg = retentionConfig();
  const who = await import('./desktop-feed-publish.js');
  const identity = who.resolveUploadIdentity(who.loadFeedPolicy());
  who.reportUploadIdentity(identity);
  as = { args: who.gcloudIdentityArgs(identity), env: identity.env };
  const feedPolicy = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/desktop-update-feed.yaml'), 'utf8')) as { bucket: string; feed_prefix: string; releases_prefix: string; public_feed_base: string; windows_stable_path: string; windows_manifest: string; mac: { path: string; manifest: string } };
  const bucket = feedPolicy.bucket.replace(/\/$/, '');
  const now = new Date();
  let plan: RetentionPlan;
  const generations = new Map<string, string>();
  const readFeedRefs = async () => {
    const feedObjects = listBucket(`${bucket}/${feedPolicy.feed_prefix}`);
    return collectFeedReferences(feedObjects.map(o => o.name), feedPolicy.feed_prefix,
      [feedPolicy.windows_stable_path + feedPolicy.windows_manifest, feedPolicy.mac.path + feedPolicy.mac.manifest],
      path => fetch(`${feedPolicy.public_feed_base}${path}`, { cache: 'no-store', signal: AbortSignal.timeout(10000) }));
  };
  let readDoctorRefs: (() => Promise<Set<string>>) | undefined;
  if (scope === 'feed') {
    let ref = new Set<string>();
    try { ref = await readFeedRefs(); } catch { /* any unavailable reference makes the plan refuse */ }
    const releaseObjects = listBucket(`${bucket}/${feedPolicy.releases_prefix}`);
    for (const o of releaseObjects) if (o.generation) generations.set(o.name, o.generation);
    plan = planReleaseRetention(releaseObjects, ref, cfg, now.getTime(), feedPolicy.releases_prefix);
  } else {
    const { policy, publish } = publishConfig();
    readDoctorRefs = async () => {
      const live = await readLive(policy, fetch);
      if (!live) throw new Error('missing live manifest');
      return collectRecentPartReferences(live, cfg.keepReleases, async path => {
        const result = spawnSync('gcloud', ['storage', 'cat', `${bucket}/${publish.prefix}${path}`], { encoding: 'utf8' });
        if (result.status === 0) return result.stdout;
        if (/not found|No URLs matched|404/i.test(result.stderr ?? '')) return null;
        throw new Error('history unreadable');
      }, text => verifyManifest(text, policy.trustedKeys));
    };
    let refs = new Set<string>();
    try { refs = await readDoctorRefs(); } catch { /* incomplete or untrusted history refuses retention */ }
    const partObjects = listBucket(`${bucket}/${publish.prefix}`);
    for (const o of partObjects) if (o.generation) generations.set(o.name, o.generation);
    plan = planPartRetention(partObjects, refs, cfg, now.getTime(), publish.prefix, policy.manifestName);
  }
  const stateName = `${cfg.receiptsPrefix}observations-${scope}.json`;
  let liveFeedRefs: Set<string> | undefined;
  let liveDoctorRefs: Set<string> | undefined;
  const coordination = createScopeCoordination(gcsLeaseStore(bucket, cfg.receiptsPrefix), {
    isReferenced: async (name) => {
      if (scope === 'feed') {
        liveFeedRefs ??= await readFeedRefs();
        const v = name.startsWith(feedPolicy.releases_prefix) ? name.slice(feedPolicy.releases_prefix.length).split('/')[0] : undefined;
        return !v || liveFeedRefs.has(v);
      }
      liveDoctorRefs ??= await readDoctorRefs!();
      const sha = /^([0-9a-f]{64})-/.exec(name.split('/').at(-1) ?? '')?.[1];
      return !sha || liveDoctorRefs.has(sha);
    },
  });
  const receipt = await runRetention(plan, {
    observations: {
      read: async () => {
        // Listing the bucket avoids treating an unreadable state object as a missing one.
        const rows = JSON.parse(gcloud(['storage', 'ls', '--recursive', '--json', bucket])) as Array<{ metadata?: { name?: string; generation?: string | number } }>;
        const row = rows.find(r => r.metadata?.name === stateName);
        if (!row) return { state: null, generation: '0' };
        const generation = String(row.metadata?.generation ?? '');
        if (!/^[1-9][0-9]*$/.test(generation)) throw new Error('missing observation generation');
        return { state: JSON.parse(gcloud(['storage', 'cat', `${bucket}/${stateName}#${generation}`])) as ObservationState, generation };
      },
      write: async (_scope, state, generation) => { gcloud(['storage', 'cp', '-', `${bucket}/${stateName}`, '--content-type=application/json', `--if-generation-match=${generation}`], JSON.stringify(state)); },
    },
    coordination,
    remove: async (name) => {
      const generation = generations.get(name);
      if (!generation) throw new Error(`missing generation for ${name}`);
      gcloud(['storage', 'rm', `${bucket}/${name}`, `--if-generation-match=${generation}`]);
    },
    writeReceipt: async (name, body) => { gcloud(['storage', 'cp', '-', `${bucket}/${name}`, '--content-type=application/json'], body); },
  }, apply, now, cfg.receiptsPrefix, cfg.orphanGraceMs);
  console.log(JSON.stringify(receipt));
  if (receipt.refused || receipt.failed.length) process.exit(1);
}
