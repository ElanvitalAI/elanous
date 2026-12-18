// DOCTOR-REMEDY-CATALOG — FIRSTRUN_DEPS_MISSING recovers with no person whatever the network blocks (12-18 14:0x~14:3x).
// The Windows first run needs its CLI dependencies; the npm registry road took 16 min+ (12-18 Azure D2s) and a managed
// network can block the registry and our domain. The app now takes a signed, content-addressed repair part from the first
// mirror that verifies, or from a repair kit file, and hands it to install.ps1 (ELANOUS_DEPS_CACHE_ARCHIVE).
// Real parts: the real native host (first-run-win-native.ts) · the real doctor-remedy module and shipped policy (mirrors, catalog)
// · the real publisher's signing and kit writer (scripts/release-loop/doctor-remedy-publish.ts). Fakes: the network (a table;
// blocked hosts black-hole until the connect timeout), the PowerShell child (records its env), a test signing key.
// C1 registry + updates.elanous.ai blocked → the GitHub mirror's part, verified, reaches the installer · next run from the store
// C2 every mirror blocked → the installer gets none and the line says what to allow / import → a kit file → the next run has it
// C3 a part with wrong bytes, or a manifest signed by another key, never reaches the installer (fail-closed). 🔗 내부 문서 `DESKTOP-APP`
import { createHash, generateKeyPairSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { SimWorldScenario } from '../types.js';
import { importKit, kidOf, remediesFor, repairPolicy, type FetchLike, type RepairPart, type RepairPolicy } from '../../../../apps/desktop/src/doctor-remedy.js';
import { firstRunPolicy, type KitRun } from '../../../../apps/desktop/src/first-run-setup.js';
import { createNativeHost, nativeFallbackPolicy, type Spawn } from '../../../../apps/desktop/src/first-run-win-native.js';
import pack from '../../../../graphs/policies/doctor-remedy.yaml';
import { repairInstalledParts } from '../../../../apps/desktop/src/doctor-installed-parts.js';
import { parseRepairPolicy } from '../../../../apps/desktop/src/doctor-remedy.js';
import { installedPart, mergeManifest, signManifest, writeKit } from '../../../../scripts/release-loop/doctor-remedy-publish.js';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  return { kid: kidOf(spki), spki, pem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
}

/** One first-run install attempt; returns what the installer was handed and what the person / log read. */
async function attempt(root: string, policy: RepairPolicy, fetchImpl: FetchLike, tarball: string) {
  const envs: Record<string, string | undefined>[] = [];
  const lines: string[] = [];
  const spawnImpl = ((_cmd: string, _args: string[], opts: { env?: Record<string, string> }) => {
    envs.push({ ELANOUS_DEPS_CACHE_ARCHIVE: opts.env?.ELANOUS_DEPS_CACHE_ARCHIVE });
    const c = new EventEmitter() as EventEmitter & Record<string, unknown>;
    Object.assign(c, { stdout: new PassThrough(), stderr: new PassThrough(), pid: 1, kill: () => true });
    setTimeout(() => { (c.stdout as PassThrough).end(); (c.stderr as PassThrough).end(); c.emit('close', 1); }, 0);
    return c;
  }) as unknown as Spawn;
  const host = createNativeHost({
    policy: firstRunPolicy(), native: nativeFallbackPolicy(), localAppData: join(root, 'Local'), home: join(root, 'home'), spawnImpl,
    env: { ...process.env, SystemRoot: 'C:\\Windows', ProgramFiles: '', LOCALAPPDATA: '' }, which: () => null, shellExists: () => false,
    installerText: () => "$bunVersion = '1.4.2'\n", installClock: { now: () => 0, every: () => () => undefined },
    fetchImpl: (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch,
    remedyFetch: fetchImpl, remedyPolicy: policy,
  });
  const run = { mode: 'elevate', onLine: (l: string) => lines.push(l), onProgress: () => undefined,
    cliPackage: { version: '0.4.19', installer: 'install.sh', tarball } } as unknown as KitRun;
  const r = await host.install(run, ['virtualization']);
  return { archive: envs[0]?.ELANOUS_DEPS_CACHE_ARCHIVE, lines, detail: r.detail ?? '' };
}

/** A network table: URL → bytes; anything else black-holes until aborted (a blocking proxy). */
function network(table: Record<string, Buffer | string>): FetchLike {
  return async (url, init) => {
    const body = table[url];
    if (body === undefined) return new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('blocked'))));
    return new Response(typeof body === 'string' ? body : new Uint8Array(body));
  };
}

// The device has one damaged file per case. Only the selected replica is
// reachable. Paths and expected bytes are independent of the target table.
const injections = [
  ['INSTALL_FAILED', 'scripts/install.ps1', 'script-replacement', 'exit 1', 'exit 0'],
  ['UPDATE_FAILED', 'graphs/policies/desktop-update-feed.yaml', 'config-patch', 'version: 1\r\nbase: bad\r\n', 'version: 1\r\nbase: good\r\n'],
  ['CODEX_APPLY_FAILED', 'src/codex-config/managed-block.ts', 'hotfix', 'throw Error()', 'export const applied = true'],
  ['PERMISSION_FAILED', 'src/cli/doctor-private-files.ts', 'hotfix', 'throw Error()', 'export const mode = 0o600'],
  ['WSL_LINE_FAILED', 'scripts/windows-setup.ps1', 'script-replacement', 'wsl --bad', 'wsl --status'],
  ['BLACK_WINDOW', 'src/platform/win-powershell-child.cjs', 'hotfix', 'windowsHide: false', 'windowsHide: true'],
] as const;

const replicas = [
  { id: 'azure-blob', base: 'https://fixture.blob.core.windows.net/parts/' },
  { id: 'npm', base: 'https://unpkg.com/@fixture/parts@1.0.0/' },
  { id: 'oss-cdn', base: 'https://cdn.jsdelivr.net/npm/@fixture/parts@1.0.0/' },
];

const catalogScenario: SimWorldScenario = {
  id: 'DRC-INSTALLED-PARTS',
  title: 'Signed first-run and installed file repairs across mirrors and kits',
  async run(ctx) {
    const work = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'doctor-remedy-'));
    try {
      const real = repairPolicy();
      const signer = keyPair();
      const policy: RepairPolicy = { ...real, trustedKeys: [{ kid: signer.kid, spki: signer.spki }], connectTimeoutMs: 40, manifestTimeoutMs: 200, partTimeoutMs: 500 };
      const [cdn, gh] = real.mirrors;
      if (cdn?.id !== 'elanous-cdn' || gh?.id !== 'github-releases') return { ok: false, diff: `shipped mirrors ${real.mirrors.map((m) => m.id).join(',')}` };
      const catalog = remediesFor('FIRSTRUN_DEPS_MISSING', '0.4.19', null, real)?.remedies.join(' → ');
      ctx.recorder.event('desktop.doctor-remedy.catalog', { catalog });
      if (catalog !== 'mirror-order → part → registry → kit → ask-it') return { ok: false, diff: `catalog ${catalog}` };

      const tarball = join(work, 'resources', 'cli', 'elanous.tgz');
      mkdirSync(join(tarball, '..'), { recursive: true });
      writeFileSync(tarball, 'the app package');
      const cache = Buffer.from('win32-x64 bun cache');
      const part: RepairPart = { id: 'cli-deps-cache-1', kind: 'cli-deps-cache', symptom: 'FIRSTRUN_DEPS_MISSING', name: 'elanous-deps-cache.tgz',
        sha256: sha(cache), size: cache.length, match: { package_sha256: sha(readFileSync(tarball)) }, min_app_version: '0.4.19' };
      const manifest = signManifest(mergeManifest(null, part, signer.kid, '2026-12-18T05:00:00Z', 5), signer.pem);
      const partUrl = (m: { base: string }) => m.base + real.partName.replace('{sha256}', part.sha256).replace('{name}', part.name);

      // C1 — registry and our CDN blocked; GitHub open → verified part → the installer's env; the next run from the store
      const pc1 = join(work, 'pc1');
      const first = await attempt(pc1, policy, network({ [gh.base + real.manifestName]: JSON.stringify(manifest), [partUrl(gh)]: cache }), tarball);
      const handed = first.archive ? readFileSync(first.archive) : null;
      ctx.recorder.event('desktop.doctor-remedy.github-mirror', { archive: !!first.archive, lines: first.lines.filter((l) => l.startsWith('[repair]')) });
      if (!handed?.equals(cache) || !first.lines.some((l) => l.includes('elanous-cdn: REPAIR_MANIFEST_UNREACHABLE'))
        || !first.lines.some((l) => l.includes('verified') && l.includes('github-releases'))) {
        return { ok: false, diff: `github mirror: archive=${first.archive} lines=${first.lines.join(' | ')}` };
      }
      const second = await attempt(pc1, policy, network({}), tarball);
      if (!second.archive || !second.lines.some((l) => l.includes("from the PC's verified store"))) return { ok: false, diff: `store: ${second.lines.join(' | ')}` };

      // C2 — everything blocked → no part, the line names the hosts and the kit → import the kit → the next run has it
      const pc2 = join(work, 'pc2');
      const blocked = await attempt(pc2, policy, network({}), tarball);
      const miss = blocked.lines.find((l) => l.startsWith('[repair] no verified part'));
      ctx.recorder.event('desktop.doctor-remedy.all-blocked', { miss });
      if (blocked.archive || !miss?.includes('allow updates.elanous.ai, github.com') || !miss.includes('.elanous-kit')) {
        return { ok: false, diff: `all blocked: archive=${blocked.archive} miss=${miss}` };
      }
      const cacheFile = join(work, 'cache.tgz');
      writeFileSync(cacheFile, cache);
      const kit = join(work, 'repair.elanous-kit');
      await writeKit(kit, manifest, [{ part, path: cacheFile }], real.kit.magic);
      const imported = await importKit(kit, join(pc2, 'Local', ...real.storeDir.split('\\')), policy);
      const after = await attempt(pc2, policy, network({}), tarball);
      ctx.recorder.event('desktop.doctor-remedy.kit', { imported: imported.ok, archive: !!after.archive });
      if (!imported.ok || !after.archive || !readFileSync(after.archive).equals(cache)) return { ok: false, diff: `kit: ${JSON.stringify(imported)} archive=${after.archive}` };

      // C3 — wrong bytes on both mirrors, then a manifest signed by another key: nothing reaches the installer
      const bad = Buffer.from(cache); bad[0] ^= 1;
      const tampered = await attempt(join(work, 'pc3'), policy, network({
        [cdn.base + real.manifestName]: JSON.stringify(manifest), [partUrl(cdn)]: bad, [gh.base + real.manifestName]: JSON.stringify(manifest), [partUrl(gh)]: bad,
      }), tarball);
      const forgedManifest = signManifest(mergeManifest(null, part, keyPair().kid, 't', 5), keyPair().pem);
      const forged = await attempt(join(work, 'pc4'), policy, network({ [cdn.base + real.manifestName]: JSON.stringify(forgedManifest), [partUrl(cdn)]: cache }), tarball);
      ctx.recorder.event('desktop.doctor-remedy.fail-closed', { tampered: !!tampered.archive, forged: !!forged.archive });
      if (tampered.archive || !tampered.lines.some((l) => l.includes('REPAIR_PART_HASH_MISMATCH'))
        || forged.archive || !forged.lines.some((l) => l.includes('REPAIR_MANIFEST_UNTRUSTED'))) {
        return { ok: false, diff: `fail-closed: tampered=${tampered.archive} forged=${forged.archive} ${[...tampered.lines, ...forged.lines].join(' | ')}` };
      }
      const shipped = parseRepairPolicy({ doctor_remedy: { ...pack.doctor_remedy, replicas } });
      for (const [i, [symptom, file, kind, broken, fixed]] of injections.entries()) {
        const prefix = join(work, symptom);
        const version = join(prefix, 'versions', 'fixture');
        const target = join(version, 'node_modules', 'elanous', file);
        mkdirSync(join(target, '..'), { recursive: true });
        symlinkSync(version, join(prefix, 'current'), 'junction');
        writeFileSync(target, broken);
        const mirror = replicas[i % replicas.length]!;
        const built = installedPart(symptom, Buffer.from(broken), Buffer.from(fixed), shipped);
        if (built.part.kind !== kind) return { ok: false, diff: symptom + ': wrong kind' };
        const signed = signManifest(mergeManifest(null, built.part, signer.kid, 't', 1), signer.pem);
        const deps = { store: join(prefix, 'store'), policy: { ...policy, mirrors: shipped.mirrors },
          fetchImpl: network({ [mirror.base + 'manifest.json']: JSON.stringify(signed),
            [mirror.base + sha(built.bytes) + '-' + symptom + '.part']: built.bytes }) };
        const repaired = await repairInstalledParts(prefix, '0.4.19', deps);
        if (repaired.join() !== symptom || readFileSync(target, 'utf8') !== fixed) return { ok: false, diff: symptom + ': failed to restore file' };
        const again = await repairInstalledParts(prefix, '0.4.19', deps);
        if (again.length || readFileSync(target, 'utf8') !== fixed) return { ok: false, diff: symptom + ': repeated mutation' };
        ctx.recorder.event('desktop.doctor-remedy.' + symptom, { mirror: mirror.id, kind });
      }
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
};

// The release contract addresses the catalog by this stable scene ID. Keep the
// original installed-parts ID for existing callers; both execute the real battery.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  catalogScenario,
  { ...catalogScenario, id: 'DOCTOR-REMEDY-CATALOG' },
];
