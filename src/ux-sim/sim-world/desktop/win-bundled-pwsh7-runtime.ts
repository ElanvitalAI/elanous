// WIN-BUNDLED-PWSH7-RUNTIME — test universe: a fake Windows backend (download bytes · unzip · Get-AuthenticodeSignature answers ·
// 5.1 floor) drives the real installer, the real doctor row and the real `--fix` runner. No Windows process runs here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { applyOnboardingFixes, buildOnboardingReport, liveOnboardingFixRunner, pwshRuntimeRow, type OnboardingReport } from '../../../cli/doctor-onboarding.js';
import {
  inspectPwshRuntime, installPwshRuntime, livePwshBaseline, livePwshRuntimeDeps, livePwshRuntimeDoctor, pwshRuntimeArch, pwshRuntimeDoctor, pwshRuntimeLock, PWSH_RUNTIME_FIX_LINE, PWSH_RUNTIME_LAST, PWSH_RUNTIME_MARKER,
  type PwshRuntimeDeps, type PwshSignature,
} from '../../../platform/win-pwsh-runtime.js';
import type { SimWorldScenario } from '../types.js';

/** Every file under `dir` (relative, `/`-separated, sorted) — with `content`, each line also carries the bytes' SHA256. */
function snap(dir: string, content = false): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter(name => statSync(join(dir, name)).isFile())
    .map(name => name.replaceAll('\\', '/') + (content ? ' ' + createHash('sha256').update(readFileSync(join(dir, name))).digest('hex') : ''))
    .sort();
}

const MS = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';

export function universe(root: string, seed: number) {
  const zip = Buffer.from(`official PowerShell ZIP fixture · seed ${seed}`);
  const raw = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/win-pwsh-runtime.lock.yaml'), 'utf8'));
  const digest = createHash('sha256').update(zip).digest('hex');
  // The real lock with the fixture's digest: every other field (version · URL · core files · signer · floor) is the shipped one.
  const lock = pwshRuntimeLock({ ...raw, arch: { x64: { ...raw.arch.x64, sha256: digest }, arm64: { ...raw.arch.arm64, sha256: digest } } });
  const calls = { download: [] as string[], extract: 0, signatures: [] as string[][], baseline: 0 };
  const backend = {
    bytes: zip as Buffer, floor: true, sign: (_file: string): PwshSignature => ({ status: 'Valid', subject: MS }),
  };
  const deps = (arch: 'x64' | 'arm64'): PwshRuntimeDeps => ({
    root, arch, lock, now: () => new Date('2026-12-18T00:00:00Z'),
    baseline: () => { calls.baseline++; return backend.floor ? { ok: true } : { ok: false, missing: '.NET Framework release 461808 < 528040 (4.8)' }; },
    download: (url, file) => { calls.download.push(url); writeFileSync(file, backend.bytes); return true; },
    extract: (_zip, dir) => {
      calls.extract++;
      for (const f of [...lock.coreFiles, 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1']) {
        mkdirSync(join(dir, f, '..'), { recursive: true });
        writeFileSync(join(dir, f), `${f} · seed ${seed}`);
      }
      return true;
    },
    signatures: files => { calls.signatures.push(files.map(f => f.split(/[\\/]/).pop()!)); return files.map(backend.sign); },
  });
  return { lock, calls, backend, deps };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-BUNDLED-PWSH7-RUNTIME',
  title: 'Elanous-owned PowerShell 7: hash-locked ZIP → user-scope folder → Authenticode → doctor row → unpack again',
  async run(ctx) {
    // Korean user name in the profile path · ARM64 machine → the arm64 ZIP.
    const env = { NODE_ENV: 'test' as const, LOCALAPPDATA: join(ctx.universeRoot, 'Users', '김엘란', 'AppData', 'Local'), PROCESSOR_ARCHITECTURE: 'ARM64',
      PATH: 'C:\\Windows\\System32;C:\\Program Files\\PowerShell\\7', SystemRoot: 'C:\\Windows', PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules' };
    const arch = pwshRuntimeArch(env);
    assert.equal(arch, 'arm64');
    const root = join(env.LOCALAPPDATA, 'Elanous', 'runtime', 'pwsh');
    const u = universe(root, ctx.seed);
    const version = u.lock.version;
    const report = (): OnboardingReport => ({ side: 'native', platform: 'win32', tools: [], todo: 1,
      env: [pwshRuntimeRow(pwshRuntimeDoctor(env, { root, arch, lock: u.lock, baseline: u.deps(arch).baseline }))] });
    const spawned: string[] = [];
    const fix = liveOnboardingFixRunner('win32', env, (file) => { spawned.push(file); return { status: 1 }; }, () => u.deps(arch));
    const doctor = () => report().env[0]!;

    // 1) nothing yet → missing · `--fix` unpacks the matching ZIP in process (no shell line, no PATH write, no elevation).
    assert.equal(doctor().pwshRuntime?.status, 'missing');
    assert.equal(doctor().fix, PWSH_RUNTIME_FIX_LINE);
    const first = applyOnboardingFixes(report(), fix);
    assert.deepEqual(first.ran.map(r => [r.id, r.code, r.admin ?? false]), [['pwsh-runtime', 0, false]]);
    assert.equal(first.approval, undefined, 'no administrator step');
    assert.deepEqual(spawned, [], 'the repair spawns nothing outside the injected backend');
    assert.match(u.calls.download[0]!, new RegExp(`/v${version}/PowerShell-${version.replaceAll('.', '\\.')}-win-arm64\\.zip$`));
    assert.deepEqual(u.calls.signatures, [u.lock.coreFiles]);
    const marker = JSON.parse(readFileSync(join(root, version, PWSH_RUNTIME_MARKER), 'utf8'));
    assert.equal(marker.version, version);
    assert.equal(marker.arch, 'arm64');
    assert.equal(marker.zipSha256, u.lock.arch.arm64.sha256);
    assert.equal(doctor().status, 'ok');
    assert.equal(env.PATH, 'C:\\Windows\\System32;C:\\Program Files\\PowerShell\\7', 'PATH untouched');
    assert.deepEqual(readdirSync(root).filter(n => n.startsWith('.stage-')), [], 'stage removed');
    ctx.recorder.event('pwsh-runtime.unpacked', { arch, version, files: marker.files });

    // 2) ok is idempotent: a second ensure downloads nothing.
    assert.equal(installPwshRuntime(u.deps(arch)).unpacked, false);
    assert.equal(u.calls.download.length, 1);

    // 3) folder tampered → doctor says tampered → `--fix` unpacks again.
    writeFileSync(join(root, version, 'pwsh.dll'), 'patched');
    assert.equal(doctor().pwshRuntime?.status, 'tampered');
    assert.equal(applyOnboardingFixes(report(), fix).ran[0]?.code, 0);
    assert.equal(doctor().status, 'ok');
    assert.equal(u.calls.download.length, 2);
    ctx.recorder.event('pwsh-runtime.reunpacked', { after: 'tampered' });

    // 4) hash mismatch → nothing unpacked, the old good folder stays; on a clean machine doctor reports hash-mismatch.
    const root2 = join(ctx.universeRoot, 'clean-hash', 'pwsh');
    const h = universe(root2, ctx.seed);
    h.backend.bytes = Buffer.from('a different ZIP');
    const bad = installPwshRuntime(h.deps('x64'));
    assert.equal(bad.status, 'hash-mismatch');
    assert.equal(h.calls.extract, 0, 'a mismatching ZIP is never unpacked');
    assert.equal(existsSync(join(root2, version)), false);
    assert.equal(pwshRuntimeRow(inspectPwshRuntime(root2, 'x64', h.lock)).pwshRuntime?.status, 'hash-mismatch');
    assert.match(h.calls.download[0]!, /-win-x64\.zip$/);
    ctx.recorder.event('pwsh-runtime.refused', { status: bad.status });

    // 5) pwsh.exe signature not Valid ⊕ Microsoft → the unpacked folder is deleted.
    for (const sign of [{ status: 'NotSigned', subject: '' }, { status: 'Valid', subject: 'CN=Someone Else, O=Someone Else' }]) {
      const root3 = join(ctx.universeRoot, `clean-sig-${sign.status}-${sign.subject.length}`, 'pwsh');
      const s = universe(root3, ctx.seed);
      s.backend.sign = file => /pwsh\.exe$/.test(file) ? sign : { status: 'Valid', subject: MS };
      const r = installPwshRuntime(s.deps('x64'));
      assert.equal(r.status, 'signature-invalid');
      assert.match(r.detail ?? '', /^pwsh\.exe:/);
      assert.deepEqual(readdirSync(root3).filter(n => !n.startsWith('.elanous-runtime-last')), [], 'no version folder · no stage');
      assert.equal(inspectPwshRuntime(root3, 'x64', s.lock).status, 'signature-invalid');
      ctx.recorder.event('pwsh-runtime.refused', { status: r.status, subject: sign.subject ? 'other' : 'none' });
    }

    // 6) the Windows floor through the REAL doctor report (buildOnboardingReport → env row), before any `--fix`, asked again on
    //    every run: 5.1 absent · .NET below 4.8 · then «Windows updated» → the same machine reports missing and `--fix` unpacks.
    const legacy = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const winEnv = { NODE_ENV: 'test' as const, LOCALAPPDATA: 'C:\\Users\\김엘란\\AppData\\Local', SystemRoot: 'C:\\Windows', PROCESSOR_ARCHITECTURE: 'AMD64' };
    const root6 = join(ctx.universeRoot, 'floor-machine', 'pwsh');
    const f = universe(root6, ctx.seed);
    const machine = { has51: false, answer: '5.1|461808' };
    const children: string[] = [];
    const childRun = (file: string, args: string[]) => {
      children.push(file);
      const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1] ?? '', 'base64').toString('utf16le');
      return /NDP\\v4\\Full/.test(script) ? { status: 0, stdout: machine.answer + '\r\n' } : { status: 1 };
    };
    const has = (path: string) => path === legacy && machine.has51;
    const floorReport = () => buildOnboardingReport({ platform: 'win32', env: winEnv, home: join(ctx.universeRoot, 'home'), exists: () => false,
      run: () => null, pwshRuntime: () => livePwshRuntimeDoctor(winEnv, childRun, { root: root6, lock: f.lock, exists: has }) });
    const floorRow = () => floorReport().env.find(e => e.id === 'pwsh-runtime')!;
    // `--fix` is applied to the pwsh-runtime row of that real report only (the other rows' repairs are not this scene's subject).
    const runtimeOnly = (): OnboardingReport => { const r = floorReport(); return { ...r, tools: [], env: r.env.filter(e => e.id === 'pwsh-runtime') }; };
    const floorFix = liveOnboardingFixRunner('win32', winEnv, () => ({ status: 1 }),
      () => ({ ...f.deps('x64'), baseline: () => livePwshBaseline(winEnv, childRun, f.lock, has) }));
    const before6 = snap(join(ctx.universeRoot, 'floor-machine'));
    // 6a) no Windows PowerShell 5.1: no child at all
    let row6 = floorRow();
    assert.equal(row6.pwshRuntime?.status, 'needs-os-baseline');
    assert.equal(row6.status, 'human');
    assert.match(row6.value, /Windows PowerShell 5\.1 not found/);
    assert.match(row6.human ?? '', /update Windows/);
    assert.deepEqual(children, []);
    // .NET Framework below 4.8: one 5.1 child (full path) answers the floor
    machine.has51 = true;
    row6 = floorRow();
    assert.equal(row6.pwshRuntime?.status, 'needs-os-baseline');
    assert.match(row6.value, /\.NET Framework release 461808 < 528040/);
    assert.deepEqual(children, [legacy]);
    // `--fix` below the floor: honest stop · nothing downloaded · nothing written
    const belowFix = applyOnboardingFixes(runtimeOnly(), floorFix);
    assert.deepEqual(belowFix.ran.map(r => [r.id, r.code]), [['pwsh-runtime', 1]]);
    assert.deepEqual(f.calls.download, []);
    assert.deepEqual(snap(join(ctx.universeRoot, 'floor-machine')), before6, 'below the floor: the file system is unchanged');
    // A previous release persisted a failed floor check. Keep that old disk state across the Windows update.
    mkdirSync(root6, { recursive: true });
    writeFileSync(join(root6, PWSH_RUNTIME_LAST), JSON.stringify({ version, arch: 'x64', status: 'needs-os-baseline', detail: 'old floor' }));
    // Windows updated → the floor is read again (no stale record) → missing → `--fix` unpacks
    machine.answer = '5.1|533325';
    row6 = floorRow();
    assert.equal(row6.pwshRuntime?.status, 'missing');
    assert.equal(row6.status, 'fixable');
    assert.equal(applyOnboardingFixes(runtimeOnly(), floorFix).ran[0]?.code, 0);
    assert.equal(floorRow().status, 'ok');
    assert.deepEqual(snap(join(ctx.universeRoot, 'floor-machine')), [
      `pwsh/${version}/${PWSH_RUNTIME_MARKER}`, `pwsh/${version}/Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1`,
      `pwsh/${version}/System.Management.Automation.dll`, `pwsh/${version}/pwsh.dll`, `pwsh/${version}/pwsh.exe`,
    ].sort(), 'after the update: exactly the version folder · no stage · no failure record');
    ctx.recorder.event('pwsh-runtime.floor', { absent51: 'needs-os-baseline', dotnet: 'needs-os-baseline', updated: 'ok' });

    // 6b) no / relative LOCALAPPDATA → the row stays, with the cause and the person's step (no fix line to run blind).
    for (const LOCALAPPDATA of [undefined, 'AppData\\Local']) {
      const noAppEnv = { SystemRoot: 'C:\\Windows', ...(LOCALAPPDATA ? { LOCALAPPDATA } : {}) };
      const doctorReport = buildOnboardingReport({ platform: 'win32', env: noAppEnv, home: join(ctx.universeRoot, 'home'), exists: () => false,
        run: () => null, pwshRuntime: () => livePwshRuntimeDoctor(noAppEnv, () => ({ status: 1 })) });
      const r = doctorReport.env.find(e => e.id === 'pwsh-runtime');
      assert.ok(r, 'doctor keeps a pwsh-runtime row');
      assert.equal(r.pwshRuntime?.status, 'needs-app-folder');
      assert.equal(r.status, 'human');
      assert.equal(r.fix, undefined);
      assert.match(r.value, LOCALAPPDATA ? /not an absolute folder/ : /not set/);
      assert.match(r.human ?? '', /LOCALAPPDATA/);
    }
    ctx.recorder.event('pwsh-runtime.doctor-first', { appFolder: 'needs-app-folder' });

    // 6c) the swap fails after the old folder moved aside.
    const target = join(root, version);
    const isSwap = (from: string, to: string) => to === target && /[\\/]tree$/.test(from);
    const isRestore = (from: string, to: string) => to === target && /[\\/]previous$/.test(from);
    // (i) swap fails · restore works → the old install is back byte for byte · stage gone
    writeFileSync(join(target, 'pwsh.dll'), 'patched again');
    const beforeSwap = snap(root, true);
    const one = installPwshRuntime({ ...u.deps(arch), rename: (from, to) => {
      if (isSwap(from, to)) throw new Error('EBUSY: file in use');
      renameSync(from, to);
    } });
    assert.equal(one.status, 'move-failed');
    assert.equal(one.kept, undefined);
    assert.deepEqual(snap(root, true), beforeSwap, 'old install restored · no stage left');
    // (ii) swap AND restore fail → the stage holding the old install is kept and reported (nothing deleted)
    const two = installPwshRuntime({ ...u.deps(arch), rename: (from, to) => {
      if (isSwap(from, to) || isRestore(from, to)) throw new Error('EBUSY: file in use');
      renameSync(from, to);
    } });
    assert.equal(two.status, 'move-failed');
    assert.ok(two.kept && two.kept.startsWith(root), 'kept location reported');
    assert.match(two.detail ?? '', /old install kept at /);
    assert.equal(existsSync(target), false);
    const keptRel = two.kept.slice(root.length + 1).replaceAll('\\', '/');
    assert.deepEqual(snap(root, true).filter(line => line.startsWith(keptRel + '/')), beforeSwap.map(line => line.replace(`${version}/`, `${keptRel}/`)).sort(),
      'every old file is still on disk, under the kept stage');
    renameSync(two.kept, target);
    rmSync(join(two.kept, '..'), { recursive: true, force: true });
    // (iii) swap fails and the target reappeared meanwhile → no restore over it · the old install is kept
    const three = installPwshRuntime({ ...u.deps(arch), rename: (from, to) => {
      if (isSwap(from, to)) { mkdirSync(to); throw new Error('EBUSY: file in use'); }
      renameSync(from, to);
    } });
    assert.equal(three.status, 'move-failed');
    assert.match(three.detail ?? '', /reappeared/);
    assert.ok(three.kept && existsSync(join(three.kept, PWSH_RUNTIME_MARKER)), 'old install kept in the stage');
    rmSync(target, { recursive: true, force: true });
    renameSync(three.kept, target);
    rmSync(join(three.kept, '..'), { recursive: true, force: true });
    assert.deepEqual(snap(root, true), beforeSwap);
    assert.equal(installPwshRuntime(u.deps(arch)).status, 'ok');
    ctx.recorder.event('pwsh-runtime.swap-rollback', { restored: one.status, kept: 'stage' });

    // 7) a marker from another pinned version → version-mismatch.
    const root5 = join(ctx.universeRoot, 'older', 'pwsh');
    mkdirSync(join(root5, '7.4.6'), { recursive: true });
    writeFileSync(join(root5, '7.4.6', PWSH_RUNTIME_MARKER), JSON.stringify({ ...marker, version: '7.4.6' }));
    assert.equal(inspectPwshRuntime(root5, 'arm64', u.lock).status, 'version-mismatch');

    // 8) the live Authenticode check goes through the 5.1 bootstrap child of the shared door (full path · -NoProfile ·
    //    PSModulePath of the parent dropped) with the paths in -EncodedCommand (Korean user name intact).
    const seen: { file: string; args: string[]; env?: NodeJS.ProcessEnv }[] = [];
    const probe = livePwshRuntimeDeps(env, (file, args, opts) => {
      seen.push({ file, args, env: opts.env });
      return { status: 0, stdout: JSON.stringify([{ status: 'Valid', subject: MS }]) };
    })!;
    const exe = 'C:\\Users\\김엘란\\AppData\\Local\\Elanous\\runtime\\pwsh\\.stage-x\\tree\\pwsh.exe';
    assert.deepEqual(probe.signatures([exe]), [{ status: 'Valid', subject: MS }]);
    assert.equal(seen[0]?.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.deepEqual(seen[0]?.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    assert.equal(seen[0]?.env?.PSModulePath, undefined);
    assert.match(Buffer.from(seen[0]!.args[3]!, 'base64').toString('utf16le'), /@\('C:\\Users\\김엘란\\.*Get-AuthenticodeSignature -LiteralPath \$p/);
    return { ok: true };
  },
}];
