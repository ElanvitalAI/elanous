// RELEASE-RETENTION — the bucket keeps what the live signed lists reference plus the recent N releases; the rest is an orphan
// that goes only after a grace period, and every run leaves a receipt.
// S: P0 never deleted anything (desktop-update-feed.yaml keep_versions was a target), so releases/ and feed/doctor-remedy/ only grew.
// C: «referenced» = the versions the live pointer / latest.yml name, or the parts the live signed doctor-remedy manifest lists.
//    A release version is kept when referenced, then newest-first until `keep_versions` (the 5-release ceiling). Anything else
//    is an orphan: `grace` until its newest object is older than orphan_grace_days, then `delete`.
// Q: what if the live list could not be read? → nothing is deleted (fail-closed) — an empty reference set is a refusal, not «all orphans».
// A: planReleaseRetention / planPartRetention are pure; runRetention applies them through an injected lister/deleter/receipt writer
//    (gcloud in `bun scripts/release-loop/release-retention.ts --scope feed|doctor-remedy [--apply]`; default = dry run).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compare, valid } from 'semver';
import { parse } from 'yaml';

export interface StoredObject { name: string; updated: string }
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

const age = (o: StoredObject, now: number) => now - Date.parse(o.updated);

function orphanAction(newest: StoredObject[], now: number, graceMs: number): { action: Action; reason: string } {
  // an unparsable timestamp is never «old enough»
  const ok = newest.every((o) => Number.isFinite(Date.parse(o.updated)) && age(o, now) >= graceMs);
  return ok ? { action: 'delete', reason: 'orphan past grace' } : { action: 'grace', reason: 'orphan inside grace' };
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
      : orphanAction(objs, now, cfg.orphanGraceMs);
    for (const o of objs) decisions.push({ name: o.name, ...d });
  }
  return { scope: 'feed', decisions };
}

/** `feed/doctor-remedy/<sha256>-<name>` parts: the live signed manifest's parts stay; manifest.json always stays. */
export function planPartRetention(objects: StoredObject[], referencedSha: ReadonlySet<string>, cfg: RetentionConfig, now: number, prefix: string, manifestName: string): RetentionPlan {
  if (!referencedSha.size) return { scope: 'doctor-remedy', decisions: [], refused: 'no referenced parts (live manifest unreadable) — nothing deleted' };
  const decisions = objects.map((o): Decision => {
    const file = o.name.slice(prefix.length);
    if (file === manifestName) return { name: o.name, action: 'keep', reason: 'the live signed manifest' };
    const sha = /^([0-9a-f]{64})-/.exec(file)?.[1];
    if (!sha) return { name: o.name, action: 'keep', reason: 'not a part file' };
    if (referencedSha.has(sha)) return { name: o.name, action: 'keep', reason: 'listed in the live manifest' };
    return { name: o.name, ...orphanAction([o], now, cfg.orphanGraceMs) };
  });
  return { scope: 'doctor-remedy', decisions };
}

export interface Receipt { v: 1; scope: string; at: string; dry: boolean; refused?: string; keep: number; grace: string[]; deleted: string[]; failed: string[] }

export async function runRetention(plan: RetentionPlan, io: { remove(name: string): Promise<void>; writeReceipt(name: string, body: string): Promise<void> }, apply: boolean, now: Date, receiptsPrefix: string): Promise<Receipt> {
  const deleted: string[] = [];
  const failed: string[] = [];
  if (!plan.refused && apply) {
    for (const d of plan.decisions.filter((d) => d.action === 'delete')) {
      try { await io.remove(d.name); deleted.push(d.name); } catch { failed.push(d.name); }
    }
  }
  const receipt: Receipt = { v: 1, scope: plan.scope, at: now.toISOString(), dry: !apply, ...(plan.refused ? { refused: plan.refused } : {}),
    keep: plan.decisions.filter((d) => d.action === 'keep').length, grace: plan.decisions.filter((d) => d.action === 'grace').map((d) => d.name),
    deleted: apply ? deleted : plan.decisions.filter((d) => d.action === 'delete').map((d) => d.name), failed };
  if (apply) await io.writeReceipt(`${receiptsPrefix}${plan.scope}-${now.toISOString().replace(/[:.]/g, '-')}.json`, JSON.stringify(receipt));
  return receipt;
}

function gcloud(args: string[], input?: string): string {
  const r = spawnSync('gcloud', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`gcloud ${args.slice(0, 3).join(' ')} failed: ${(r.stderr ?? '').slice(-200)}`);
  return r.stdout;
}

function listBucket(url: string): StoredObject[] {
  const rows = JSON.parse(gcloud(['storage', 'ls', '--recursive', '--json', url]) || '[]') as Array<{ url?: string; metadata?: { name?: string; updated?: string } }>;
  return rows.filter((r) => r.metadata?.name && r.metadata.updated).map((r) => ({ name: r.metadata!.name!, updated: r.metadata!.updated! }));
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const scope = argv[argv.indexOf('--scope') + 1];
  const apply = argv.includes('--apply');
  if (scope !== 'feed' && scope !== 'doctor-remedy') { console.error('usage: --scope feed|doctor-remedy [--apply]  (default: dry run)'); process.exit(2); }
  const cfg = retentionConfig();
  const feedPolicy = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/desktop-update-feed.yaml'), 'utf8')) as { bucket: string; feed_prefix: string; releases_prefix: string; public_feed_base: string };
  const bucket = feedPolicy.bucket.replace(/\/$/, '');
  const now = new Date();
  let plan: RetentionPlan;
  if (scope === 'feed') {
    const ref = new Set<string>();
    try {
      const pointer = JSON.parse(await (await fetch(`${feedPolicy.public_feed_base}pointer.json`)).text()) as { channels?: Record<string, { version?: string; win32?: { version?: string }; darwin?: { version?: string } }> };
      for (const c of Object.values(pointer.channels ?? {})) for (const v of [c.version, c.win32?.version, c.darwin?.version]) if (v && valid(v)) ref.add(v);
    } catch { /* empty set → refused */ }
    plan = planReleaseRetention(listBucket(`${bucket}/${feedPolicy.releases_prefix}`), ref, cfg, now.getTime(), feedPolicy.releases_prefix);
  } else {
    const { publishConfig, readLive } = await import('./doctor-remedy-publish.js');
    const { policy, publish } = publishConfig();
    const live = await readLive(policy, fetch);
    plan = planPartRetention(listBucket(`${bucket}/${publish.prefix}`), new Set((live?.parts ?? []).map((p) => p.sha256)), cfg, now.getTime(), publish.prefix, policy.manifestName);
  }
  const receipt = await runRetention(plan, {
    remove: async (name) => { gcloud(['storage', 'rm', `${bucket}/${name}`]); },
    writeReceipt: async (name, body) => { gcloud(['storage', 'cp', '-', `${bucket}/${name}`, '--content-type=application/json'], body); },
  }, apply, now, cfg.receiptsPrefix);
  console.log(JSON.stringify(receipt));
  if (receipt.refused || receipt.failed.length) process.exit(1);
}
