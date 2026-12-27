// DOCTOR-REMEDY-CATALOG publisher — stage a repair part on every mirror and sign the manifest that lists it.
// S: the desktop app fetches repair parts (first: the CLI's dependency cache for FIRSTRUN_DEPS_MISSING) from public mirrors
//    and trusts only the feed key's signature and the listed sha256 (apps/desktop/src/doctor-remedy.ts).
// C: the same bytes go to each mirror in graphs/policies/doctor-remedy.yaml: our CDN bucket (gs://… + publish.bucket_prefix,
//    served at updates.elanous.ai/feed/doctor-remedy/) and a GitHub prerelease (publish.github_tag, never «Latest»).
// Q: how does a release put the part for its own CLI package in place, and hand out a kit file for closed networks?
// A: `bun scripts/release-loop/doctor-remedy-publish.ts --package <the app's resources/cli/elanous.tgz> --min-app <version>
//    [--kit-out <file.elanous-kit>] [--part-file <built cache>] [--no-github] [--dry-run]`: fill the win32-x64 cache (offline-proven) → sha256 → merge into the live
//    signed manifest (the same package's older part replaced · newest `--keep` parts kept) → sign (feed Ed25519 key from
//    eln secret · never printed) → upload part then manifest to each mirror → read both back through the public URLs and
//    verify. gcloud runs as the active account or CLOUDSDK_CORE_ACCOUNT; GitHub through `gh`. Prints one JSON receipt.
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parse } from 'yaml';
import { bundleCliDeps, CLI_TREE_NAME, DEPS_CACHE_NAME, proveOfflineCache } from '../../apps/desktop/scripts/bundle-cli-deps.js';
import {
  canonicalJson, kitPrefix, parseRepairPolicy, sha256File, verifyManifest, type RepairManifest, type RepairPart, type RepairPolicy,
} from '../../apps/desktop/src/doctor-remedy.js';

import { publicHold } from '../../src/release-loop/public-hold.js';
import { effectiveInstanceRoot } from '../../src/instance/resolve.js';
import { installedTargets } from '../../apps/desktop/src/doctor-installed-parts.js';

const ROOT = resolve(import.meta.dir, '../..');

export interface PublishConfig { bucket: string; prefix: string; repo: string; tag: string; manifestCache: string; partCache: string }

export function publishConfig(root = ROOT): { policy: RepairPolicy; publish: PublishConfig } {
  const raw = parse(readFileSync(join(root, 'graphs/policies/doctor-remedy.yaml'), 'utf8'));
  const feed = parse(readFileSync(join(root, 'graphs/policies/desktop-update-feed.yaml'), 'utf8')) as { bucket: string };
  const p = raw.doctor_remedy.publish;
  return { policy: parseRepairPolicy(raw), publish: { bucket: feed.bucket.replace(/\/$/, ''), prefix: p.bucket_prefix, repo: p.github_repo,
    tag: p.github_tag, manifestCache: p.manifest_cache_control, partCache: p.part_cache_control } };
}

// Build only from the fixed public release files. Never publish a user's
// installed copy. The previous release supplies the preimage for matching.
export function installedPart(symptom: keyof typeof installedTargets, previous: Buffer, corrected: Buffer, policy: RepairPolicy) {
  const kind = policy.symptoms[symptom];
  if (!Object.hasOwn(installedTargets, symptom) || !kind || !corrected.length || previous.equals(corrected)) throw new Error('invalid correction');
  const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  let bytes = corrected;
  if (kind === 'config-patch') {
    const old = previous.toString().split(/\r?\n/);
    const next = corrected.toString().split(/\r?\n/);
    const changed = old.flatMap((line, i) => line === next[i] ? [] : [i]);
    const index = changed[0]!;
    if (old.length !== next.length || changed.length !== 1 || !old[index] || old.filter(v => v === old[index]).length !== 1
      || !Buffer.from(previous.toString().split(/(?<=\n)/).map((line, i) => i === index ? next[i] + line.slice(old[i]!.length) : line).join('')).equals(corrected)) {
      throw new Error('expected one unambiguous config line');
    }
    bytes = Buffer.from(JSON.stringify({ line_sha256: hash(Buffer.from(old[index]!)), to: next[index] }));
  }
  const input = hash(previous);
  const part: RepairPart = { id: symptom + '-' + input.slice(0, 12), symptom, kind, name: symptom + '.part',
    size: bytes.length, sha256: hash(bytes), match: { input_sha256: input }, result_sha256: hash(corrected) };
  return { part, bytes };
}

/** The next manifest: a part for the same kind and the same match (package · version · arch) replaces the older one; each kind
 *  keeps its newest `keep` parts (a runtime part never pushes the dependency cache out). */
export function mergeManifest(live: RepairManifest | null, part: RepairPart, kid: string, publishedAt: string, keep: number): Omit<RepairManifest, 'signature'> {
  const same = (p: RepairPart) => p.symptom === part.symptom && p.kind === part.kind && canonicalJson(p.match ?? {}) === canonicalJson(part.match ?? {});
  const parts: RepairPart[] = [];
  const perKind = new Map<string, number>();
  for (const p of [part, ...(live?.parts ?? []).filter((p) => !same(p))]) {
    const group = JSON.stringify([p.symptom, p.kind]);
    const n = perKind.get(group) ?? 0;
    if (n >= Math.max(1, keep)) continue;
    perKind.set(group, n + 1);
    parts.push(p);
  }
  // sequence only grows: devices refuse a list at or below the highest they accepted (rollback / replay guard)
  return { v: 1, kid, sequence: (live?.sequence ?? 0) + 1, published_at: publishedAt, parts, remedies: live?.remedies ?? [], hotfix: live?.hotfix ?? [] };
}

/** The official runtime zips (12-18 14:5x) — fetched from the source, checked against the source's SHASUMS256, then staged. */
export function runtimeSource(kind: 'bun' | 'node', root = ROOT): { url: string; sumsUrl: string; name: string; version: string; symptom: string; partKind: string } {
  if (kind === 'bun') {
    const version = readFileSync(join(root, '.bun-version'), 'utf8').trim();
    const base = `https://github.com/oven-sh/bun/releases/download/bun-v${version}/`;
    return { url: `${base}bun-windows-x64.zip`, sumsUrl: `${base}SHASUMS256.txt`, name: 'bun-windows-x64.zip', version, symptom: 'BUN_RUNTIME_MISSING', partKind: 'bun-runtime' };
  }
  const wn = (parse(readFileSync(join(root, 'graphs/policies/subscription-sign-in.yaml'), 'utf8')) as { node: { win_native: { version: string; dist_base_url: string; shasums_file: string; archive_template: string } } }).node.win_native;
  const name = wn.archive_template.replace('{version}', wn.version).replace('{arch}', 'x64');
  const base = `${wn.dist_base_url.replace(/\/+$/, '')}/${wn.version}/`;
  return { url: base + name, sumsUrl: base + wn.shasums_file, name, version: wn.version, symptom: 'NODE_RUNTIME_MISSING', partKind: 'node-runtime' };
}

export function signManifest(unsigned: Omit<RepairManifest, 'signature'>, pem: string): RepairManifest {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('doctor remedy manifest needs the Ed25519 feed key');
  return { ...unsigned, signature: sign(null, Buffer.from(canonicalJson(unsigned)), key).toString('base64') } as RepairManifest;
}

/** One repair kit file: magic + header (signed manifest + part index) + part bytes. */
export async function writeKit(out: string, manifest: RepairManifest, parts: { part: RepairPart; path: string }[], magic: string): Promise<void> {
  writeFileSync(out, kitPrefix({ manifest, parts: parts.map(({ part }) => ({ sha256: part.sha256, size: part.size })) }, magic));
  for (const { path } of parts) await pipeline(createReadStream(path), createWriteStream(out, { flags: 'a' }));
}

function run(cmd: string, args: string[], input?: string) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed (exit ${r.status}): ${(r.stderr ?? '').slice(-300)}`);
  return r.stdout;
}

/** The version the package itself says (`--min-app` is only what somebody typed). */
export const packageVersion = (tgz: string): string => (JSON.parse(run('tar', ['-xzOf', tgz, 'package/package.json'])) as { version: string }).version;

/** REPAIR-PARTS-RESPECT-THE-PUBLIC-HOLD: a part is the whole package, so a version held from the public repository (`eln release graph hold-public`)
 *  must not reach it by this door either. Why it stays away, or null. The hold lies beside the release's cut, in the state folder of headquarters;
 *  this script is often started from a shell that uses another one, so both are asked. No release folder at all = nobody can say, and it stays away. */
export function notPublic(versions: readonly string[], roots: readonly string[] = [effectiveInstanceRoot(), join(homedir(), '.elanous')]): string | null {
  for (const v of new Set(versions)) {
    const homes = roots.map(r => join(r, 'release', v)).filter(h => existsSync(h));
    if (!homes.length) return `no release folder of ${v} here, so a hold cannot be seen`;
    for (const h of homes) { const hold = publicHold(h); if (hold) return `${v} is held by ${hold.by}: ${hold.reason}`; }
  }
  return null;
}

/** Part, then list: our own address first, then (unless it stays away) the prerelease in the public repository. */
export function upload(o: { publish: PublishConfig; manifestName: string; partFile: string; cache: string; manifestFile: string; work: string; github: boolean },
  send: typeof run = run, there = (p: PublishConfig): boolean => spawnSync('gh', ['release', 'view', p.tag, '-R', p.repo]).status === 0): string[] {
  const { publish, partFile, cache, manifestFile } = o, gs = `${publish.bucket}/${publish.prefix}`;
  send('gcloud', ['storage', 'cp', cache, `${gs}${partFile}`, `--cache-control=${publish.partCache}`]);
  send('gcloud', ['storage', 'cp', manifestFile, `${gs}${o.manifestName}`, `--cache-control=${publish.manifestCache}`]);
  const sent = [`${gs}${partFile}`, `${gs}${o.manifestName}`];
  if (!o.github) return sent;
  if (!there(publish)) send('gh', ['release', 'create', publish.tag, '-R', publish.repo, '--prerelease', '--latest=false', '--title', 'Doctor remedy parts (signed mirror)',
    '--notes', 'Repair parts for the Elanous desktop doctor. Content-addressed (sha256) and listed in an Ed25519-signed manifest.json; the app verifies both before use.']);
  const ghPart = join(o.work, partFile);
  send('cp', [cache, ghPart]);
  send('gh', ['release', 'upload', publish.tag, ghPart, manifestFile, '--clobber', '-R', publish.repo]);
  return [...sent, `github:${publish.repo}@${publish.tag}`];
}

function feedKey(): { kid: string; pem: string } {
  // the same reader the Windows feed stage uses (names from desktop-release-assets.yaml) — values stay in memory
  const { readWindowsFeedSecrets } = require('./desktop-win-feed-stage.ts') as typeof import('./desktop-win-feed-stage.js');
  const { loadFeedPolicy } = require('./desktop-feed-publish.ts') as typeof import('./desktop-feed-publish.js');
  const v = readWindowsFeedSecrets(loadFeedPolicy() as never, undefined, undefined, 'env');
  const kid = v.ELANOUS_DESKTOP_FEED_SIGNING_KID?.trim();
  const pem = v.ELANOUS_DESKTOP_FEED_SIGNING_KEY;
  if (!kid || !pem) throw new Error('feed signing key missing');
  return { kid, pem };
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

function arg(argv: string[], flag: string): string | undefined { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; }

if (import.meta.main) {
  const argv = process.argv.slice(2);
  // Positional symptom + --package <previous unpacked public release>.
  // Publish the corrected checkout file through the same signer, kit and upload path.
  const correction = argv[0] && !argv[0].startsWith('-') ? argv.shift() as keyof typeof installedTargets : undefined;
  const runtime = arg(argv, '--runtime') as 'bun' | 'node' | undefined;
  const pkg = arg(argv, '--package');
  const minApp = arg(argv, '--min-app');
  const kitOut = arg(argv, '--kit-out');
  const keep = Number(arg(argv, '--keep') ?? 5);
  const dry = argv.includes('--dry-run');
  if (correction && (!Object.hasOwn(installedTargets, correction) || !pkg || runtime || argv.includes('--part-file'))) {
    throw new Error('expected a known installed symptom and --package <previous public release directory>');
  }
  if ((!pkg && !runtime) || (runtime && runtime !== 'bun' && runtime !== 'node') || !minApp || !/^\d+\.\d+\.\d+/.test(minApp)) {
    console.error('usage: (--package <elanous.tgz> | --runtime bun|node) --min-app <x.y.z> [--kit-out f] [--keep n] [--no-github] [--dry-run]'); process.exit(2);
  }
  const { policy, publish } = publishConfig();
  const work = mkdtempSync(join(tmpdir(), 'doctor-remedy-'));
  try {
    let cache: string;
    let part: RepairPart;
    if (correction) {
      const relative = installedTargets[correction];
      const built = installedPart(correction, readFileSync(join(resolve(pkg!), relative)), readFileSync(join(ROOT, relative)), policy);
      part = { ...built.part, min_app_version: minApp };
      cache = join(work, part.name);
      writeFileSync(cache, built.bytes);
    } else if (runtime) {
      const src = runtimeSource(runtime);
      cache = join(work, src.name);
      const zip = Buffer.from(await (await fetch(src.url, { signal: AbortSignal.timeout(policy.partTimeoutMs) })).arrayBuffer());
      const sums = await (await fetch(src.sumsUrl, { signal: AbortSignal.timeout(policy.manifestTimeoutMs) })).text();
      const listed = new RegExp(`^([0-9a-f]{64})[ \\t]+\\*?${src.name.replace(/[.]/g, '\\.')}\\s*$`, 'mi').exec(sums)?.[1]?.toLowerCase();
      const got = createHash('sha256').update(zip).digest('hex');
      if (!listed || listed !== got) throw new Error(`${src.name}: sha256 ${got} does not match the source's SHASUMS256 (${listed ?? 'missing'}) — not staged`);
      writeFileSync(cache, zip);
      part = { id: `${src.partKind}-${src.version}-x64`, kind: src.partKind, symptom: src.symptom, name: src.name, sha256: got, size: zip.length,
        match: { version: src.version, arch: 'x64' }, min_app_version: minApp };
    } else {
    const packageSha256 = await sha256File(resolve(pkg!));
    // --part-file: a cache already built (and offline-proven) for this package — re-sign without rebuilding
    const partFile0 = arg(argv, '--part-file');
    // review r1 ⑤: a given cache is signed only after it installs this package offline, exactly as a fresh build would be
    if (partFile0) proveOfflineCache(resolve(partFile0), resolve(pkg!), { os: 'win32', cpu: 'x64' });
    const treeFile = join(work, CLI_TREE_NAME);
    const built = partFile0 ? resolve(partFile0) : bundleCliDeps({ os: 'win32', cpu: 'x64', root: ROOT, pkg: resolve(pkg!), out: join(work, DEPS_CACHE_NAME), treeOut: treeFile, needService: !argv.includes('--without-service') });
    if (!built) throw new Error('no package');
    cache = partFile0 ? built : treeFile;
    const kind = partFile0 ? policy.symptoms.FIRSTRUN_DEPS_MISSING! : policy.symptoms.FIRSTRUN_DEPS_TREE!;
    part = { id: `${kind}-${packageSha256.slice(0, 12)}`, kind, symptom: 'FIRSTRUN_DEPS_MISSING',
      name: partFile0 ? DEPS_CACHE_NAME : CLI_TREE_NAME, sha256: await sha256File(cache), size: statSync(cache).size, match: { package_sha256: packageSha256 }, min_app_version: minApp };
    }
    const { kid, pem } = feedKey();
    const fromBucket = () => {
      const r = spawnSync('gcloud', ['storage', 'cat', `${publish.bucket}/${publish.prefix}${policy.manifestName}`], { encoding: 'utf8' });
      if (r.status === 0) return r.stdout;
      if (/not found|No URLs matched|404/i.test(r.stderr ?? '')) return null;
      throw new Error(`bucket manifest unreadable — publish stopped: ${(r.stderr ?? '').slice(-200)}`);
    };
    const manifest = signManifest(mergeManifest(await readLive(policy, fetch, dry ? undefined : fromBucket), part, kid, new Date().toISOString(), keep), pem);
    verifyManifest(manifest, policy.trustedKeys);
    const manifestFile = join(work, policy.manifestName);
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const partFile = policy.partName.replace('{sha256}', part.sha256).replace('{name}', part.name);
    const uploads: string[] = [];
    if (!dry) {
      const versions = pkg && !correction && !runtime ? [minApp, packageVersion(resolve(pkg))] : [minApp];
      const why = argv.includes('--no-github') ? '--no-github' : notPublic(versions);
      if (why) console.error(`not sent to the public repository: ${why}`);
      uploads.push(...upload({ publish, manifestName: policy.manifestName, partFile, cache, manifestFile, work, github: !why }));
    }
    const kit = kitOut ? resolve(kitOut) : undefined;
    if (kit) await writeKit(kit, manifest, [{ part, path: cache }], policy.kit.magic);
    console.log(JSON.stringify({ ok: true, dry, part, manifest: { kid: manifest.kid, published_at: manifest.published_at, parts: manifest.parts.length }, uploads, kit }));
  } finally { rmSync(work, { recursive: true, force: true }); }
}
