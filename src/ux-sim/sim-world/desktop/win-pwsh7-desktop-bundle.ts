// WIN-PWSH7-DESKTOP-BUNDLE — test universe: the real build script (apps/desktop/scripts/fetch-pwsh.ts) with a fake fetch, a fake
// unzip and recorded Authenticode answers writes only under ctx.universeRoot; the real desktop host start() hands the bundled
// folder to its daemon env and the shared PowerShell door picks it from a fake Windows volume. No network, no Windows process,
// no real ZIP download.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, win32 } from 'node:path';
import { parse } from 'yaml';
import { bundledPwshEnvKey } from '../../../../apps/desktop/src/bundled-pwsh.js';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { createNativeHost, type Spawn } from '../../../../apps/desktop/src/first-run-win-native.js';
import { fetchPwsh, SIGNATURE_SKIPPED_LINE } from '../../../../apps/desktop/scripts/fetch-pwsh.js';
import { resolvePowerShell } from '../../../platform/win-powershell-child.cjs';
import { PWSH_RUNTIME_MARKER, pwshRuntimeLock, type PwshRuntimeMarker, type PwshSignature } from '../../../platform/win-pwsh-runtime.js';
import { fakeEnv } from '../../simkit/fake-env.js';
import type { SimWorldScenario } from '../types.js';

const MS = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
const RESOURCES = 'C:\\App\\resources';

/** Build universe: fixture ZIP bytes, the real lock with the fixture digest, a recording fetch, a fake unzip. */
export function pwshBuildUniverse(seed: number) {
  const bytes = Buffer.from(`official PowerShell ZIP fixture · desktop bundle · seed ${seed}`);
  const raw = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/win-pwsh-runtime.lock.yaml'), 'utf8'));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const lock = { ...raw, arch: { ...raw.arch, x64: { ...raw.arch.x64, sha256: digest } } };
  const fetched: string[] = [];
  const logs: string[] = [];
  const answer = { bytes: bytes as Buffer, sign: (_file: string): PwshSignature => ({ status: 'Valid', subject: MS }) };
  const extract = (_zip: string, dir: string) => {
    for (const f of [...pwshRuntimeLock(lock).coreFiles, 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1']) {
      mkdirSync(join(dir, f, '..'), { recursive: true });
      writeFileSync(join(dir, f), `${f} · seed ${seed}`);
    }
    return true;
  };
  const deps = (vendorDir: string, platform: NodeJS.Platform = 'darwin') => ({
    lock, vendorDir, platform, extract, log: (line: string) => { logs.push(line); },
    fetchImpl: async (url: string) => { fetched.push(url); return new Response(new Uint8Array(answer.bytes)); },
    signatures: (files: string[]) => files.map(answer.sign),
  });
  return { lock, digest, fetched, logs, answer, deps };
}

/** In-memory Windows volume for the shared door (keys compared case-insensitively). */
function fakeVolume(files: Record<string, string>) {
  const map = new Map(Object.entries(files).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    readFileSync(file: string) {
      const v = map.get(file.toLowerCase());
      if (v === undefined) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
      return v;
    },
    existsSync: (file: string) => map.has(file.toLowerCase()),
  };
}

/** The real desktop native host's daemon start — returns the env its child got. */
export function daemonEnvFromDesktop(home: string): NodeJS.ProcessEnv {
  const captured: NodeJS.ProcessEnv[] = [];
  const host = createNativeHost({
    home, localAppData: home, policy: firstRunPolicy(), resourcesPath: RESOURCES, shellExists: () => false,
    env: fakeEnv({ PATH: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' }),
    spawnImpl: ((_bin: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      captured.push(options.env);
      return Object.assign(new EventEmitter(), { unref() {} });
    }) as unknown as Spawn,
  });
  mkdirSync(dirname(host.shimPath), { recursive: true });
  writeFileSync(host.shimPath, 'rem elanous-wrapper\r\n"C:\\bun.exe" "%~dp0cli.js" %*\r\n');
  assert.ok(host.start());
  assert.ok(captured[0]);
  return captured[0];
}

const leftovers = (dir: string) => existsSync(dir) ? readdirSync(dir).filter(n => n.startsWith('.download-') || n.startsWith('.stage-')) : [];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PWSH7-DESKTOP-BUNDLE',
  title: 'desktop installer bundles the Elanous pwsh 7: lock-matching ZIP → marker · mismatch/foreign URL refused · cache · daemon env → shared door',
  async run(ctx) {
    const real = pwshRuntimeLock();
    const version = real.version;

    // 1) mac build host: the lock's x64 URL is fetched once, unpacked, marked — Authenticode skipped with the explicit line.
    const u = pwshBuildUniverse(ctx.seed);
    const vendor = join(ctx.universeRoot, 'mac-build', 'vendor');
    const built = await fetchPwsh(undefined, u.deps(vendor));
    assert.deepEqual(u.fetched, [real.arch.x64.url]);
    assert.match(u.fetched[0]!, new RegExp(`/v${version.replaceAll('.', '\\.')}/PowerShell-${version.replaceAll('.', '\\.')}-win-x64\\.zip$`));
    assert.equal(built.signature, 'skipped');
    assert.ok(u.logs.includes(SIGNATURE_SKIPPED_LINE));
    assert.equal(built.dir, join(vendor, real.dir, version));
    const marker = JSON.parse(readFileSync(join(built.dir, PWSH_RUNTIME_MARKER), 'utf8')) as PwshRuntimeMarker;
    assert.deepEqual([marker.schema, marker.version, marker.arch, marker.zipSha256], [1, version, 'x64', u.digest]);
    assert.ok(existsSync(join(built.dir, 'pwsh.exe')));
    assert.deepEqual([...leftovers(vendor), ...leftovers(join(vendor, real.dir))], [], 'no download or stage folder left');
    ctx.recorder.event('pwsh-bundle.unpacked', { version, arch: marker.arch, files: marker.files, signature: built.signature });

    // 2) cache: the verified folder is reused — nothing fetched.
    const again = await fetchPwsh(undefined, { ...u.deps(vendor), fetchImpl: async () => { throw new Error('network used on a cache hit'); } });
    assert.equal(again.cached, true);
    assert.equal(u.fetched.length, 1);

    // 3) hash mismatch → refused before vendor/ is touched.
    const h = pwshBuildUniverse(ctx.seed);
    h.answer.bytes = Buffer.from('a different ZIP');
    const vendorH = join(ctx.universeRoot, 'mismatch', 'vendor');
    await assert.rejects(fetchPwsh(undefined, h.deps(vendorH)), /SHA-256 mismatch/);
    assert.equal(existsSync(join(vendorH, real.dir)), false);
    ctx.recorder.event('pwsh-bundle.refused', { reason: 'hash-mismatch' });

    // 4) a lock pointing outside the real lock's URL, or a URL instead of a ZIP file → refused, nothing fetched.
    const f = pwshBuildUniverse(ctx.seed);
    const foreign = { ...f.lock, url: 'https://mirror.example.invalid/PowerShell-{version}-win-{arch}.zip' };
    await assert.rejects(fetchPwsh(undefined, { ...f.deps(join(ctx.universeRoot, 'foreign')), lock: foreign }), /URL outside pwsh-runtime lock/);
    await assert.rejects(fetchPwsh('https://mirror.example.invalid/pwsh.zip', f.deps(join(ctx.universeRoot, 'foreign'))), /URL outside pwsh-runtime lock/);
    assert.deepEqual(f.fetched, []);
    ctx.recorder.event('pwsh-bundle.refused', { reason: 'url-outside-lock' });

    // 5) Windows build host: Authenticode answers decide — pwsh.exe not Valid ⊕ Microsoft → no folder; Valid → verified.
    const w = pwshBuildUniverse(ctx.seed);
    w.answer.sign = file => /pwsh\.exe$/.test(file) ? { status: 'NotSigned', subject: '' } : { status: 'Valid', subject: MS };
    const vendorW = join(ctx.universeRoot, 'win-build', 'vendor');
    await assert.rejects(fetchPwsh(undefined, w.deps(vendorW, 'win32')), /signature-invalid: pwsh\.exe/);
    assert.equal(existsSync(join(vendorW, real.dir, version)), false);
    w.answer.sign = () => ({ status: 'Valid', subject: MS });
    const signed = await fetchPwsh(undefined, w.deps(vendorW, 'win32'));
    assert.equal(signed.signature, 'verified');
    assert.ok(!w.logs.includes(SIGNATURE_SKIPPED_LINE));
    ctx.recorder.event('pwsh-bundle.signature', { host: 'win32', refused: 'NotSigned', then: signed.signature });

    // 5b) a cache left by a non-Windows build (Authenticode skipped) is re-checked by a Windows build on every hit:
    //     NotSigned → cache deleted, fetched again, still NotSigned → refused · Valid → the cache is used, verified.
    const x = pwshBuildUniverse(ctx.seed);
    const vendorX = join(ctx.universeRoot, 'shared-cache', 'vendor');
    assert.equal((await fetchPwsh(undefined, x.deps(vendorX))).signature, 'skipped');
    const checked: string[][] = [];
    const sign = x.answer.sign;
    x.answer.sign = file => { checked.push([file]); return /pwsh\.exe$/.test(file) ? { status: 'NotSigned', subject: '' } : sign(file); };
    await assert.rejects(fetchPwsh(undefined, x.deps(vendorX, 'win32')), /signature-invalid: pwsh\.exe/);
    assert.ok(checked.length > 0, 'the Windows build checked the cached folder');
    assert.equal(existsSync(join(vendorX, real.dir, version)), false, 'unverified cache deleted');
    assert.equal(x.fetched.length, 2, 'fetched again after the cache was dropped');
    assert.equal((await fetchPwsh(undefined, x.deps(vendorX))).signature, 'skipped');
    x.answer.sign = sign;
    const reused = await fetchPwsh(undefined, x.deps(vendorX, 'win32'));
    assert.deepEqual([reused.cached, reused.signature, x.fetched.length], [true, 'verified', 3]);
    ctx.recorder.event('pwsh-bundle.cache-recheck', { from: 'skipped', notSigned: 'refused', valid: reused.signature });

    // 6) installer layout: electron-builder ships vendor/<dir>/<version> as resources/<dir> with the marker, fetched before pack.
    const config = createRequire(import.meta.url)('../../../../apps/desktop/electron-builder.config.cjs');
    const shipped = config.win.extraResources.find((r: { to?: string }) => r.to === real.dir);
    assert.deepEqual(shipped, { from: `vendor/${real.dir}/${version}`, to: real.dir, filter: ['**/*', PWSH_RUNTIME_MARKER] });
    assert.match(String(config.beforePack), /scripts\/fetch-pwsh\.ts/);

    // 7) the desktop daemon env carries the bundled folder → the shared door spawns that pwsh.exe (marker = the real lock).
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(home, { recursive: true });
    const env = daemonEnvFromDesktop(home);
    const key = bundledPwshEnvKey();
    const dir = win32.join(RESOURCES, real.dir);
    assert.equal(env[key], dir);
    const good: PwshRuntimeMarker = { schema: 1, version, arch: 'x64', zipSha256: real.arch.x64.sha256,
      manifestSha256: 'f'.repeat(64), files: 3, signer: real.signer, verifiedAt: '2026-12-18T00:00:00Z' };
    const volume = fakeVolume({ [win32.join(dir, PWSH_RUNTIME_MARKER)]: JSON.stringify(good), [win32.join(dir, 'pwsh.exe')]: 'MZ' });
    const probes: string[] = [];
    const picked = resolvePowerShell({ ...env, LOCALAPPDATA: 'C:\\Users\\kim\\AppData\\Local', PROCESSOR_ARCHITECTURE: 'AMD64', SystemRoot: 'C:\\Windows' },
      { fs: volume, probe: file => { probes.push(file); return { status: null }; } });
    assert.deepEqual(picked, { file: win32.join(dir, 'pwsh.exe'), version });
    assert.deepEqual(probes, [], 'the bundled pick spawns no probe');
    ctx.recorder.event('pwsh-bundle.env', { key, picked: 'bundled' });
    return { ok: true };
  },
}];
