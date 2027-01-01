// DOCTOR-REMEDY-CATALOG publisher: the manifest it signs verifies in the app; the kit it writes imports in the app.
import { afterEach, expect, test } from 'bun:test';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findPart, importKit, kidOf, repairPolicy, verifyManifest, type RepairPart } from '../../apps/desktop/src/doctor-remedy.js';
import { holdPublicCopy } from '../../src/release-loop/public-hold.js';
import { mergeManifest, notPublic, packageVersion, publishConfig, readLive as publisherReadLive, signManifest, upload, writeKit } from './doctor-remedy-publish.js';
import { publishConfig as retentionPublishConfig, readLive as retentionReadLive } from './release-retention.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'remedy-pub-')); roots.push(d); return d; };
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const kid = kidOf(spki);
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const bytes = Buffer.from('cache');
const part = (pkg: string): RepairPart => ({ id: `cli-deps-cache-${pkg.slice(0, 12)}`, kind: 'cli-deps-cache', symptom: 'FIRSTRUN_DEPS_MISSING',
  name: 'elanous-deps-cache.tgz', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, match: { package_sha256: pkg }, min_app_version: '0.4.19' });

test('retention and publisher use the same manifest readers', () => {
  expect(publishConfig).toBe(retentionPublishConfig);
  expect(publisherReadLive).toBe(retentionReadLive);
});

test('publish config: our bucket under /feed/ (served by updates.elanous.ai) and a GitHub prerelease tag, no customer words', () => {
  const { publish, policy } = publishConfig();
  expect(publish.bucket).toBe('gs://elanous-updates-prod');
  expect(publish.prefix).toBe('feed/doctor-remedy/');
  expect(policy.mirrors[0]!.base).toBe('https://updates.elanous.ai/feed/doctor-remedy/');
  expect(policy.mirrors[1]!.base).toBe(`https://github.com/${publish.repo}/releases/download/${publish.tag}/`);
  expect(JSON.stringify({ publish, mirrors: policy.mirrors })).not.toMatch(/class|kyung|company/i);
});

test('mergeManifest replaces the same package\'s part, keeps others newest-first up to keep; the signature verifies', () => {
  const live = signManifest(mergeManifest(null, part('a'.repeat(64)), kid, 't0', 5), pem);
  const next = signManifest(mergeManifest(live, part('b'.repeat(64)), kid, 't1', 5), pem);
  expect(next.parts.map((p) => p.match?.package_sha256?.[0])).toEqual(['b', 'a']);
  expect([live.sequence, next.sequence]).toEqual([1, 2]);
  const again = mergeManifest(next, { ...part('a'.repeat(64)), id: 'new' }, kid, 't2', 2);
  expect(again.parts.map((p) => p.id)).toEqual(['new', `cli-deps-cache-${'b'.repeat(12)}`]);
  expect(verifyManifest(next, [{ kid, spki }]).published_at).toBe('t1');
  expect(() => signManifest(mergeManifest(null, part('a'.repeat(64)), kid, 't', 1), generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())).toThrow('Ed25519');
});

test('the kit the publisher writes imports in the app and satisfies FIRSTRUN_DEPS_MISSING offline', async () => {
  const pkg = 'c'.repeat(64);
  const manifest = signManifest(mergeManifest(null, part(pkg), kid, 't', 5), pem);
  const src = join(dir(), 'cache.tgz');
  writeFileSync(src, bytes);
  const kit = join(dir(), 'repair.elanous-kit');
  await writeKit(kit, manifest, [{ part: part(pkg), path: src }], repairPolicy().kit.magic);
  const policy = { ...repairPolicy(), trustedKeys: [{ kid, spki }] };
  const store = dir();
  expect((await importKit(kit, store, policy)).ok).toBe(true);
  const r = await findPart({ symptom: 'FIRSTRUN_DEPS_MISSING', packageSha256: pkg, appVersion: '0.4.19' },
    { store, policy, fetchImpl: async () => { throw new Error('offline'); } });
  expect(r.ok && r.from).toBe('store');
});

test('readLive is fail-closed (review r1 ③): an erroring mirror stops the publish; 404 everywhere = first; highest sequence wins', async () => {
  const { readLive } = await import('./doctor-remedy-publish.js');
  const policy = { ...repairPolicy(), trustedKeys: [{ kid, spki }], mirrors: [{ id: 'a', base: 'https://a.test/' }, { id: 'b', base: 'https://b.test/' }] };
  const m1 = signManifest(mergeManifest(null, part('a'.repeat(64)), kid, 't', 5), pem);
  const m2 = signManifest(mergeManifest(m1, part('b'.repeat(64)), kid, 't2', 5), pem);
  const table = (t: Record<string, Response | Error>) => (async (url: string) => { const r = t[url]; if (r instanceof Error) throw r; return r ?? new Response('', { status: 404 }); }) as unknown as typeof fetch;
  expect(await readLive(policy, table({}))).toBeNull();
  expect((await readLive(policy, table({ 'https://a.test/manifest.json': new Response(JSON.stringify(m1)), 'https://b.test/manifest.json': new Response(JSON.stringify(m2)) })))?.sequence).toBe(2);
  await expect(readLive(policy, table({ 'https://a.test/manifest.json': new Error('ETIMEDOUT') }))).rejects.toThrow('publish stopped');
  await expect(readLive(policy, table({ 'https://b.test/manifest.json': new Response('x', { status: 503 }) }))).rejects.toThrow('HTTP 503');
});

test('runtime parts (14:5x): pinned bun and node from their sources; a runtime part never pushes the dependency cache out', async () => {
  const { runtimeSource } = await import('./doctor-remedy-publish.js');
  const bun = runtimeSource('bun');
  expect(bun.url).toBe(`https://github.com/oven-sh/bun/releases/download/bun-v${bun.version}/bun-windows-x64.zip`);
  expect(bun.symptom).toBe('BUN_RUNTIME_MISSING');
  const node = runtimeSource('node');
  expect(node.url).toMatch(/^https:\/\/nodejs\.org\/dist\/v\d+\.\d+\.\d+\/node-v\d+\.\d+\.\d+-win-x64\.zip$/);
  const deps = mergeManifest(null, part('a'.repeat(64)), kid, 't', 1);
  const withBun = mergeManifest({ ...deps, signature: '' } as never, { ...part('x'), id: 'bun', kind: 'bun-runtime', symptom: 'BUN_RUNTIME_MISSING', match: { version: bun.version, arch: 'x64' } }, kid, 't2', 1);
  expect(withBun.parts.map((p) => p.kind).sort()).toEqual(['bun-runtime', 'cli-deps-cache']);
});

test('independent symptoms sharing a kind and match survive retention and replacement', () => {
  const first = { ...part('a'), symptom: 'BLACK_WINDOW', kind: 'hotfix' };
  const second = { ...first, symptom: 'PERMISSION_FAILED' };
  const live = signManifest(mergeManifest(null, first, kid, 't', 1), pem);
  expect(mergeManifest(live, second, kid, 't', 1).parts.map(p => p.symptom)).toEqual(['PERMISSION_FAILED', 'BLACK_WINDOW']);
});

test('a version held from the public repository goes to our own address only, also when nobody says so', () => {
  const { publish } = publishConfig(), shell = dir(), hq = dir(), home = join(hq, 'release', '0.4.29');
  const programs = (github: boolean) => {
    const asked: string[] = [];
    const sent = upload({ publish, manifestName: 'manifest.json', partFile: 'p', cache: 'c', manifestFile: 'm', work: hq, github }, (cmd) => { asked.push(cmd); return ''; }, () => true);
    return { asked, sent: sent.filter(s => s.startsWith('github:')).length };
  };
  expect(notPublic(['0.4.29'], [shell, hq])).toContain('no release folder of 0.4.29'); // cannot be seen = stays away
  mkdirSync(home, { recursive: true });
  expect(notPublic(['0.4.29'], [shell, hq])).toBeNull();
  expect(programs(true)).toEqual({ asked: ['gcloud', 'gcloud', 'cp', 'gh'], sent: 1 });
  holdPublicCopy(home, 'OP', 'the card is open', new Date(0));
  mkdirSync(join(shell, 'release', '0.4.29'), { recursive: true }); // the shell's own state folder knows the version, but not the hold
  expect(notPublic(['0.4.29'], [shell, hq])).toBe('0.4.29 is held by OP: the card is open');
  mkdirSync(join(hq, 'release', '0.4.28'));
  expect(notPublic(['0.4.28', '0.4.29'], [shell, hq])).toContain('held by OP'); // the package's own version counts, not only what was typed
  expect(programs(false)).toEqual({ asked: ['gcloud', 'gcloud'], sent: 0 });
});

test('the version is read from the package', () => {
  const d = dir(); mkdirSync(join(d, 'package')); writeFileSync(join(d, 'package/package.json'), '{"version":"1.2.3"}');
  expect(Bun.spawnSync(['tar', '-czf', join(d, 'p.tgz'), '-C', d, 'package']).exitCode).toBe(0);
  expect(packageVersion(join(d, 'p.tgz'))).toBe('1.2.3');
});

test('public readback rejects a signed manifest larger than the client limit', async () => {
  const { verifyPublicPart } = await import('./doctor-remedy-publish.js');
  const expected = part('f'.repeat(64));
  const manifest = signManifest(mergeManifest(null, expected, kid, 'now', 5), pem);
  const policy = { ...repairPolicy(), manifestMaxBytes: 1, trustedKeys: [{ kid, spki }], mirrors: [{ id: 'cdn', base: 'https://cdn.test/' }] };
  const fetcher = (async (url: string) => url.endsWith('manifest.json')
    ? new Response(JSON.stringify(manifest)) : new Response(bytes)) as typeof fetch;
  await expect(verifyPublicPart(policy, expected, manifest.sequence, fetcher, async () => {})).rejects.toThrow('manifest too large');
});

test('public readback supports a stream with only the standard reader', async () => {
  const { verifyPublicPart } = await import('./doctor-remedy-publish.js');
  const expected = part('1'.repeat(64));
  const policy = { ...repairPolicy(), trustedKeys: [{ kid, spki }], mirrors: [{ id: 'cdn', base: 'https://cdn.test/' }] };
  const manifest = signManifest(mergeManifest(null, expected, kid, 'now', 5), pem);
  let reads = 0;
  const fetcher = (async (url: string) => url.endsWith('manifest.json') ? new Response(JSON.stringify(manifest)) : {
    ok: true, body: { getReader: () => ({ read: async () => ++reads === 1 ? { done: false, value: bytes } : { done: true }, releaseLock: () => {} }) },
  }) as typeof fetch;
  await verifyPublicPart(policy, expected, 1, fetcher, async () => {});
  expect(reads).toBe(2);
});

test('a release part is signed, read from the public list, and its public bytes match', async () => {
  const { verifyPublicPart } = await import('./doctor-remedy-publish.js');
  const pkg = 'd'.repeat(64), expected = part(pkg);
  const policy = { ...repairPolicy(), trustedKeys: [{ kid, spki }], mirrors: [{ id: 'cdn', base: 'https://cdn.test/' }] };
  const manifest = signManifest(mergeManifest(null, expected, kid, 'now', 5), pem);
  const calls: string[] = [];
  const fetcher = (async (url: string) => { calls.push(url); return url.endsWith('manifest.json')
    ? new Response(JSON.stringify(manifest)) : new Response(bytes); }) as typeof fetch;
  await verifyPublicPart(policy, expected, manifest.sequence, fetcher, async () => {});
  expect(calls).toEqual(['https://cdn.test/manifest.json', `https://cdn.test/${expected.sha256}-${expected.name}`]);
  expect(verifyManifest(manifest, policy.trustedKeys).parts[0]?.match?.package_sha256).toBe(pkg);
  // Bun's Fetch type includes the optional preconnect member; this mock intentionally implements only the callable fetch surface.
  // @ts-expect-error the test double deliberately omits Bun's optional fetch.preconnect member.
  await expect(verifyPublicPart(policy, expected, manifest.sequence, (async () => new Response('bad', { status: 503 })) as typeof fetch, async () => {})).rejects.toThrow('readback failed');
  await expect(verifyPublicPart(policy, part('e'.repeat(64)), manifest.sequence, fetcher, async () => {})).rejects.toThrow('absent');
});

test('history keeps each signed generation immutable and detects competing writers', async () => {
  const { saveManifestHistory } = await import('./doctor-remedy-publish.js');
  const first = signManifest(mergeManifest(null, part('a'.repeat(64)), kid, 't0', 5), pem);
  const snapshots = new Map<string, string>();
  const io = { read: async (name: string) => snapshots.get(name) ?? null, create: async (name: string, body: string) => { if (snapshots.has(name)) throw new Error('conflict'); snapshots.set(name, body); } };
  await saveManifestHistory(first, io);
  await saveManifestHistory(first, io);
  expect([...snapshots.keys()]).toEqual(['history/manifest-1.json']);
  const competing = { ...first, signature: 'different' };
  await expect(saveManifestHistory(competing, io)).rejects.toThrow('conflicting');
});
