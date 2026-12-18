// WIN-PWSH7-CHILD-FIRST — test universe: a fake Windows file system (markers · pwsh.exe) and a recording `run` drive the
// shared PowerShell door (`spawnWindowsPowerShell` → `resolvePowerShell`) and the doctor fix runner. Nothing is written to
// the host file system and no Windows process runs here.
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { liveOnboardingFixRunner } from '../../../cli/doctor-onboarding.js';
import { resolvePowerShell, spawnWindowsPowerShell } from '../../../platform/win-powershell-child.cjs';
import { PWSH_RUNTIME_MARKER, pwshRuntimeArch, pwshRuntimeExe, pwshRuntimeLock, pwshRuntimeRoot, type PwshRuntimeMarker } from '../../../platform/win-pwsh-runtime.js';
import type { SimWorldScenario } from '../types.js';

const SYSTEM7 = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
const LEGACY = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const BUNDLED = 'C:\\Program Files\\Elanous\\resources\\pwsh';

/** In-memory Windows volume: path → contents (keys compared case-insensitively, as NTFS does). */
function fakeFs(files: Record<string, string>) {
  const map = new Map(Object.entries(files).map(([k, v]) => [k.toLowerCase(), v]));
  const reads: string[] = [];
  return {
    reads,
    fs: {
      readFileSync(file: string) {
        reads.push(file);
        const v = map.get(file.toLowerCase());
        if (v === undefined) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
        return v;
      },
      existsSync: (file: string) => map.has(file.toLowerCase()),
    },
  };
}

function runtimeFolder(dir: string, marker: PwshRuntimeMarker): Record<string, string> {
  return { [win32.join(dir, PWSH_RUNTIME_MARKER)]: JSON.stringify(marker), [win32.join(dir, 'pwsh.exe')]: 'MZ' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PWSH7-CHILD-FIRST',
  title: 'shared PowerShell door: marked Elanous pwsh 7 (bundled → user scope) first · mismatched marker → system 7 · none → 5.1',
  async run(ctx) {
    const lock = pwshRuntimeLock();
    const env = { NODE_ENV: 'test' as const, LOCALAPPDATA: 'C:\\Users\\김엘란\\AppData\\Local', ProgramFiles: 'C:\\Program Files', SystemRoot: 'C:\\Windows',
      PROCESSOR_ARCHITECTURE: 'AMD64', PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\other' };
    const arch = pwshRuntimeArch(env);
    const userDir = win32.join(pwshRuntimeRoot(env, lock)!, lock.version);
    assert.equal(win32.join(userDir, 'pwsh.exe'), pwshRuntimeExe(env, lock));
    const good: PwshRuntimeMarker = { schema: 1, version: lock.version, arch, zipSha256: lock.arch[arch].sha256,
      manifestSha256: 'f'.repeat(64), files: 3, signer: lock.signer, verifiedAt: '2026-12-18T00:00:00Z' };
    const stale: PwshRuntimeMarker = { ...good, version: '7.6.10' };

    // A system pwsh 7 answers the version probe in every case; probes are recorded to show the Elanous pick spawns nothing.
    const universe = (files: Record<string, string>, system7 = true) => {
      const { fs, reads } = fakeFs(files);
      const probes: string[] = [];
      const probe = (file: string) => { probes.push(file); return file === SYSTEM7 && system7 ? { status: 0, stdout: '7.5.1\n' } : { status: null }; };
      return { fs, reads, probes, probe };
    };
    // The door every caller uses: same run signature as the desktop/CLI callers (file · argv · cleaned env).
    const door = (u: ReturnType<typeof universe>, parent: Record<string, string>) => {
      const seen: { file: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
      spawnWindowsPowerShell((file, args, childEnv) => { seen.push({ file, args, env: childEnv }); return 0; },
        ['-NonInteractive', '-Command', '$PSVersionTable.PSVersion'], parent, undefined, { fs: u.fs, probe: u.probe });
      assert.equal(seen.length, 1);
      return seen[0]!;
    };

    const cases: { name: string; parent: Record<string, string>; files: Record<string, string>; system7?: boolean; exe: string; probes: number }[] = [
      { name: 'bundled', parent: { ...env, ELANOUS_BUNDLED_PWSH_DIR: BUNDLED },
        files: { ...runtimeFolder(BUNDLED, good), ...runtimeFolder(userDir, good) }, exe: win32.join(BUNDLED, 'pwsh.exe'), probes: 0 },
      { name: 'user-scope', parent: env, files: runtimeFolder(userDir, good), exe: win32.join(userDir, 'pwsh.exe'), probes: 0 },
      { name: 'bundled-stale→user', parent: { ...env, ELANOUS_BUNDLED_PWSH_DIR: BUNDLED },
        files: { ...runtimeFolder(BUNDLED, stale), ...runtimeFolder(userDir, good) }, exe: win32.join(userDir, 'pwsh.exe'), probes: 0 },
      { name: 'marker-version-mismatch', parent: env, files: runtimeFolder(userDir, stale), exe: SYSTEM7, probes: 1 },
      { name: 'marker-arch-mismatch', parent: env, files: runtimeFolder(userDir, { ...good, arch: 'arm64' }), exe: SYSTEM7, probes: 1 },
      { name: 'marker-zip-mismatch', parent: env, files: runtimeFolder(userDir, { ...good, zipSha256: '0'.repeat(64) }), exe: SYSTEM7, probes: 1 },
      { name: 'no-marker', parent: env, files: { [win32.join(userDir, 'pwsh.exe')]: 'MZ' }, exe: SYSTEM7, probes: 1 },
      { name: 'marker-without-exe', parent: env, files: { [win32.join(userDir, PWSH_RUNTIME_MARKER)]: JSON.stringify(good) }, exe: SYSTEM7, probes: 1 },
      { name: 'none', parent: env, files: {}, system7: false, exe: LEGACY, probes: 3 }, // every pwsh 7 location in shell-profiles.yaml
    ];
    for (const c of cases) {
      const u = universe(c.files, c.system7);
      const got = door(u, c.parent);
      assert.equal(got.file, c.exe, c.name);
      assert.equal(u.probes.length, c.probes, `${c.name}: probes ${u.probes.join(',')}`);
      // 5.1 gets PSModulePath cleared (WIN-PS-CHILD-MODULEPATH); every pwsh 7 keeps the parent's.
      assert.equal(got.env.PSModulePath, c.exe === LEGACY ? undefined : env.PSModulePath, c.name);
      assert.deepEqual(got.args, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion'], c.name);
      const picked = resolvePowerShell(c.parent, { fs: u.fs, probe: u.probe });
      assert.equal(picked.version, c.exe === LEGACY ? null : c.exe === SYSTEM7 ? '7.5.1' : lock.version, c.name);
      ctx.recorder.event('powershell.child.resolve', { case: c.name, exe: c.exe, probes: u.probes.length, markerReads: u.reads.length });
    }

    // ARM64 machine: an x64 marker is not ours (the lock pins a different ZIP per arch).
    const arm = { ...env, PROCESSOR_ARCHITECTURE: 'ARM64' };
    const armU = universe(runtimeFolder(userDir, good));
    assert.equal(door(armU, arm).file, SYSTEM7);
    const armOk = universe(runtimeFolder(userDir, { ...good, arch: 'arm64', zipSha256: lock.arch.arm64.sha256 }));
    assert.equal(door(armOk, arm).file, win32.join(userDir, 'pwsh.exe'));

    // Real caller, real node:fs: the doctor fix runner on this host. The Windows paths do not exist here, so the marker gate
    // fails closed and the runner keeps its old order (system 7 → 5.1) — no file is created anywhere.
    for (const modern of [true, false]) {
      const calls: string[][] = [];
      const fix = liveOnboardingFixRunner('win32', { ...env, ELANOUS_BUNDLED_PWSH_DIR: BUNDLED }, (file, args, options) => {
        if (/pwsh\.exe$/i.test(file)) return modern && file === SYSTEM7 ? { status: 0, stdout: '7.5.1' } : { status: null };
        calls.push([file, ...args]);
        assert.equal(options.env?.PSModulePath, modern ? env.PSModulePath : undefined);
        return { status: 0 };
      });
      assert.equal(fix('powershell -NoProfile -Command "Get-Date"').code, 0);
      const exe = modern ? SYSTEM7 : LEGACY;
      assert.deepEqual(calls, [['cmd', '/d', '/s', '/c', `""${exe}" -NoProfile -Command "Get-Date""`]]);
      ctx.recorder.event('doctor.powershell.child', { exe, realFs: true });
    }
    return { ok: true };
  },
}];
