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
//    verify. gcloud runs as the upload identity of the desktop feed (desktop-feed-publish.ts), and the bucket is asked
//    «may I write?» before anything is built; GitHub through `gh`. Prints one JSON receipt.
//    The release does it in two: `--build-only <folder>` makes the part and its note while the release waits for its hour (no key read, no
//    bucket asked, nothing sent), and `--made <folder>` after `publish` signs and sends that part. A missing or changed part is built again.
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parse } from 'yaml';
import { bundleCliDeps, CLI_TREE_NAME, DEPS_CACHE_NAME, proveOfflineCache } from '../../apps/desktop/scripts/bundle-cli-deps.js';
import {
  canonicalJson, kitPrefix, sha256File, verifyManifest, type RepairManifest, type RepairPart, type RepairPolicy,
} from '../../apps/desktop/src/doctor-remedy.js';

import { publicHold } from '../../src/release-loop/public-hold.js';
import { effectiveInstanceRoot } from '../../src/instance/resolve.js';
import { notInBucket } from './bucket-run.js';
import { changedEnv } from './node-verdict.js';
import { installedTargets } from '../../apps/desktop/src/doctor-installed-parts.js';

const ROOT = resolve(import.meta.dir, '../..');

import { publishConfig, readLive, type PublishConfig } from './release-retention.js';
export { publishConfig, readLive, type PublishConfig } from './release-retention.js';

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

/** Save the signed generation before publishing the mutable pointer. Never overwrite history. */
export async function saveManifestHistory(manifest: RepairManifest, io: { read(name: string): Promise<string | null>; create(name: string, body: string): Promise<void> }): Promise<void> {
  if (!Number.isSafeInteger(manifest.sequence) || manifest.sequence < 1) throw new Error('invalid manifest sequence');
  const name = `history/manifest-${manifest.sequence}.json`;
  const body = JSON.stringify(manifest);
  const existing = await io.read(name);
  if (existing !== null) {
    if (existing !== body) throw new Error('conflicting manifest history');
    return;
  }
  await io.create(name, body);
}

/** One repair kit file: magic + header (signed manifest + part index) + part bytes. */
export async function writeKit(out: string, manifest: RepairManifest, parts: { part: RepairPart; path: string }[], magic: string): Promise<void> {
  writeFileSync(out, kitPrefix({ manifest, parts: parts.map(({ part }) => ({ sha256: part.sha256, size: part.size })) }, magic));
  for (const { path } of parts) await pipeline(createReadStream(path), createWriteStream(out, { flags: 'a' }));
}

function run(cmd: string, args: string[], input?: string, env?: Record<string, string | undefined>) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input, ...(env ? { env: changedEnv(env) } : {}), maxBuffer: 64 * 1024 * 1024 });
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
export function upload(o: { publish: PublishConfig; manifestName: string; partFile: string; cache: string; manifestFile: string; work: string; github: boolean;
  /** Who writes to the bucket: gcloud's identity arguments and environment. */
  as?: { args: string[]; env?: Record<string, string | undefined> } },
  send: typeof run = run, there = (p: PublishConfig): boolean => spawnSync('gh', ['release', 'view', p.tag, '-R', p.repo], { maxBuffer: 16 * 1024 * 1024 }).status === 0): string[] {
  const { publish, partFile, cache, manifestFile } = o, gs = `${publish.bucket}/${publish.prefix}`, who = o.as?.args ?? [];
  send('gcloud', ['storage', 'cp', cache, `${gs}${partFile}`, `--cache-control=${publish.partCache}`, ...who], undefined, o.as?.env);
  send('gcloud', ['storage', 'cp', manifestFile, `${gs}${o.manifestName}`, `--cache-control=${publish.manifestCache}`, ...who], undefined, o.as?.env);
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

/** Read back the public CDN, not the upload receipt. A cached older list is retried briefly. */
export async function verifyPublicPart(policy: RepairPolicy, expected: RepairPart, sequence: number,
  fetchImpl: typeof fetch = fetch, pause: () => Promise<void> = () => new Promise(r => setTimeout(r, 10_000))): Promise<void> {
  const base = policy.mirrors[0]?.base;
  if (!base) throw new Error('no public remedy mirror');
  let last: unknown;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const response = await fetchImpl(base + policy.manifestName, { signal: AbortSignal.timeout(policy.manifestTimeoutMs) });
      if (!response.ok) throw new Error(`manifest HTTP ${response.status}`);
      const text = await response.text();
      if (text.length > policy.manifestMaxBytes) throw new Error('manifest too large');
      const manifest = verifyManifest(text, policy.trustedKeys);
      if (manifest.sequence < sequence || !manifest.parts.some(p => canonicalJson(p) === canonicalJson(expected))) throw new Error('published part absent from public manifest');
      const name = policy.partName.replace('{sha256}', expected.sha256).replace('{name}', expected.name);
      const part = await fetchImpl(base + name, { signal: AbortSignal.timeout(policy.partTimeoutMs) });
      if (!part.ok || !part.body) throw new Error(`part HTTP ${part.status}`);
      const hash = createHash('sha256'); let size = 0;
      const reader = part.body.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > expected.size) throw new Error('part size mismatch');
          hash.update(value);
        }
      } finally { reader.releaseLock(); }
      if (size !== expected.size || hash.digest('hex') !== expected.sha256) throw new Error('part digest mismatch');
      return;
    } catch (error) { last = error; if (attempt < 9) await pause(); }
  }
  throw new Error(`public remedy readback failed: ${String(last)}`);
}

/** The note beside a part that was made and not yet sent. */
export const MADE_NOTE = 'install-part.json';
export interface MadePart { version: string; package_sha256: string; name: string; sha256: string; size: number }

/** The part, then its note: a folder without a note was not finished. An older part goes first, so it can never lie beside a new note. */
export async function keepMade(dir: string, tree: string, version: string, packageSha256: string): Promise<MadePart> {
  rmSync(join(dir, MADE_NOTE), { force: true });
  mkdirSync(dir, { recursive: true });
  const to = join(dir, CLI_TREE_NAME);
  copyFileSync(tree, to);
  const note: MadePart = { version, package_sha256: packageSha256, name: CLI_TREE_NAME, sha256: await sha256File(to), size: statSync(to).size };
  writeFileSync(join(dir, MADE_NOTE), JSON.stringify(note) + '\n');
  return note;
}

/** The part made for exactly this package, read again byte for byte, or why it is not taken. */
export async function takeMade(dir: string, version: string, packageSha256: string): Promise<{ file: string } | { why: string }> {
  let note: MadePart;
  try { note = JSON.parse(readFileSync(join(dir, MADE_NOTE), 'utf8')) as MadePart; } catch { return { why: 'no finished part there' }; }
  if (note.version !== version || note.package_sha256 !== packageSha256) return { why: 'it was made for another package' };
  const file = join(dir, CLI_TREE_NAME);
  if (!existsSync(file) || statSync(file).size !== note.size || await sha256File(file) !== note.sha256) return { why: 'its bytes are not the ones that were made' };
  return { file };
}

/** The ready folder of this package for a new Windows PC, built in `work`. */
export function buildTree(pkg: string, work: string, needService: boolean, bundle: typeof bundleCliDeps = bundleCliDeps): string {
  const treeOut = join(work, CLI_TREE_NAME);
  if (!bundle({ os: 'win32', cpu: 'x64', root: ROOT, pkg, out: join(work, DEPS_CACHE_NAME), treeOut, needService })) throw new Error('no package');
  return treeOut;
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
    console.error('usage: (--package <elanous.tgz> | --runtime bun|node) --min-app <x.y.z> [--kit-out f] [--keep n] [--no-github] [--build-only folder | --made folder] [--dry-run]'); process.exit(2);
  }
  const buildOnly = arg(argv, '--build-only'), made = arg(argv, '--made'), needService = !argv.includes('--without-service');
  if ((argv.includes('--build-only') || argv.includes('--made')) && (!pkg || runtime || correction || argv.includes('--part-file') || Boolean(buildOnly) === Boolean(made))) {
    throw new Error('--build-only <folder> or --made <folder>, one of them, goes with --package <elanous.tgz>');
  }
  if (buildOnly) {
    if (packageVersion(resolve(pkg!)) !== minApp) throw new Error('package version does not match release version');
    const work = mkdtempSync(join(tmpdir(), 'doctor-remedy-'));
    try {
      const note = await keepMade(resolve(buildOnly), buildTree(resolve(pkg!), work, needService), minApp, await sha256File(resolve(pkg!)));
      console.log(JSON.stringify({ ok: true, sent: false, made: note }));
    } finally { rmSync(work, { recursive: true, force: true }); }
    process.exit(0);
  }
  const { policy: basePolicy, publish: basePublish } = publishConfig();
  const rehearsalFeed = argv.includes('--rehearsal') || process.env.ELANOUS_RELEASE_DRY_RUN === '1';
  const policy: RepairPolicy = rehearsalFeed
    ? { ...basePolicy, mirrors: basePolicy.mirrors.map(m => ({ ...m, base: m.base.replace('/feed/', '/rehearsal/feed/') })) }
    : basePolicy;
  const publish: PublishConfig = rehearsalFeed
    ? { ...basePublish, prefix: basePublish.prefix.startsWith('rehearsal/') ? basePublish.prefix : `rehearsal/${basePublish.prefix}` }
    : basePublish;
  const bucket = await import('./desktop-feed-publish.js');
  const feed = bucket.loadFeedPolicy(), identity = bucket.resolveUploadIdentity(feed);
  const as = { args: bucket.gcloudIdentityArgs(identity), env: identity.env };
  if (!dry) {
    // 12-30 06:41: sixteen minutes of building, then the bucket refused the account.
    bucket.reportUploadIdentity(identity);
    await bucket.requireRights(feed, identity);
  }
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
    if (packageVersion(resolve(pkg!)) !== minApp) throw new Error('package version does not match release version');
    const packageSha256 = await sha256File(resolve(pkg!));
    // --part-file: a cache already built (and offline-proven) for this package — re-sign without rebuilding
    const partFile0 = arg(argv, '--part-file');
    // review r1 ⑤: a given cache is signed only after it installs this package offline, exactly as a fresh build would be
    if (partFile0) proveOfflineCache(resolve(partFile0), resolve(pkg!), { os: 'win32', cpu: 'x64' });
    const ready = made ? await takeMade(resolve(made), minApp, packageSha256) : undefined;
    if (ready && 'why' in ready) console.error(`the part made before publication is not taken: ${ready.why}. Making it now.`);
    cache = partFile0 ? resolve(partFile0) : ready && 'file' in ready ? ready.file : buildTree(resolve(pkg!), work, needService);
    const kind = partFile0 ? policy.symptoms.FIRSTRUN_DEPS_MISSING! : policy.symptoms.FIRSTRUN_DEPS_TREE!;
    part = { id: `${kind}-${packageSha256.slice(0, 12)}`, kind, symptom: 'FIRSTRUN_DEPS_MISSING',
      name: partFile0 ? DEPS_CACHE_NAME : CLI_TREE_NAME, sha256: await sha256File(cache), size: statSync(cache).size, match: { package_sha256: packageSha256 }, min_app_version: minApp };
    }
    const { kid, pem } = feedKey();
    const fromBucket = () => {
      const r = spawnSync('gcloud', ['storage', 'cat', `${publish.bucket}/${publish.prefix}${policy.manifestName}`, ...as.args], { maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', ...(as.env ? { env: changedEnv(as.env) } : {}) });
      if (r.status === 0) return r.stdout;
      if (notInBucket(r.stderr)) return null;
      throw new Error(`bucket manifest unreadable — publish stopped: ${(r.stderr ?? '').slice(-200)}`);
    };
    const manifest = signManifest(mergeManifest(await readLive(policy, fetch, dry ? undefined : fromBucket), part, kid, new Date().toISOString(), keep), pem);
    verifyManifest(manifest, policy.trustedKeys);
    const manifestFile = join(work, policy.manifestName);
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const partFile = policy.partName.replace('{sha256}', part.sha256).replace('{name}', part.name);
    const uploads: string[] = [];
    if (!dry) {
      const gcloudRun = run;
      {
        const run = (command: string, args: string[], input?: Parameters<typeof gcloudRun>[2]) => {
          const env = process.env;
          try {
            if (as.env) process.env = changedEnv(as.env);
            return gcloudRun(command, [...args, ...as.args], input);
          } finally {
            process.env = env;
          }
        };
        const { createScopeCoordination, gcsLeaseStore, retentionConfig } = await import('./release-retention.js');
        const coordination = createScopeCoordination(gcsLeaseStore(publish.bucket, retentionConfig().receiptsPrefix, (args, input) => run('gcloud', args, input)));
        const lease = await coordination.acquire('doctor-remedy', 'publish', new Date());
        try {
          const gs = `${publish.bucket}/${publish.prefix}`;
          await saveManifestHistory(manifest, {
            read: async name => {
              const result = spawnSync('gcloud', ['storage', 'cat', `${gs}${name}`, ...as.args], { encoding: 'utf8', ...(as.env ? { env: changedEnv(as.env) } : {}) });
              if (result.status === 0) return result.stdout;
              if (notInBucket(result.stderr)) return null;
              throw new Error('manifest history unreadable');
            },
            create: async (name, body) => { run('gcloud', ['storage', 'cp', '-', `${gs}${name}`, '--if-generation-match=0', `--cache-control=${publish.partCache}`], body); },
          });
          const versions = pkg && !correction && !runtime ? [minApp, packageVersion(resolve(pkg))] : [minApp];
          const why = rehearsalFeed ? 'rehearsal dry-run' : argv.includes('--no-github') ? '--no-github' : notPublic(versions);
          if (why) console.error(`not sent to the public repository: ${why}`);
          uploads.push(...upload({ publish, manifestName: policy.manifestName, partFile, cache, manifestFile, work, github: !why, as }));
          await verifyPublicPart(policy, part, manifest.sequence);
        } finally {
          await coordination.release('doctor-remedy', lease).catch(() => {});
        }
      }
    }
    const kit = kitOut ? resolve(kitOut) : undefined;
    if (kit) await writeKit(kit, manifest, [{ part, path: cache }], policy.kit.magic);
    console.log(JSON.stringify({ ok: true, dry, part, manifest: { kid: manifest.kid, published_at: manifest.published_at, parts: manifest.parts.length }, uploads, kit }));
  } finally { rmSync(work, { recursive: true, force: true }); }
}
