import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import profiles from '../../graphs/policies/shell-profiles.yaml';
import { resolvePowerShell } from './win-powershell-child.cjs';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { parse } from 'yaml';
import {
  InvalidPwshRuntimeLock, pwshRuntimeDoctor, PWSH_RUNTIME_MARKER, pwshRuntimeManifest, parsePwshBaseline, parsePwshSignatures, pwshRuntimeArch, pwshRuntimeExe, pwshRuntimeLock, pwshRuntimeRoot,
  pwshSignatureOk, pwshSignatureScript,
} from './win-pwsh-runtime.js';

const bundleKey = (profiles as { powershell_child: { bundled_env: string } }).powershell_child.bundled_env;
const raw = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/win-pwsh-runtime.lock.yaml'), 'utf8'));

describe('win-pwsh-runtime lock', () => {
  test('shipped lock pins one version with an official URL and SHA256 per architecture', () => {
    const lock = pwshRuntimeLock();
    expect(lock.version).toMatch(/^7\.\d+\.\d+$/);
    for (const arch of ['x64', 'arm64'] as const) {
      expect(lock.arch[arch].url).toBe(`https://github.com/PowerShell/PowerShell/releases/download/v${lock.version}/PowerShell-${lock.version}-win-${arch}.zip`);
      expect(lock.arch[arch].sha256).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(lock.coreFiles).toEqual(['pwsh.exe', 'pwsh.dll', 'System.Management.Automation.dll']);
    expect(lock.signer).toBe('CN=Microsoft Corporation');
    expect(lock.baseline).toEqual({ powershell: '5.1', dotnetRelease: 528040 });
  });

  test('a lock with a bad field is refused', () => {
    expect(() => pwshRuntimeLock({ ...raw, url: 'http://example.invalid/{version}/{arch}.zip' })).toThrow(InvalidPwshRuntimeLock);
    expect(() => pwshRuntimeLock({ ...raw, arch: { ...raw.arch, arm64: { ...raw.arch.arm64, sha256: 'abc' } } })).toThrow(InvalidPwshRuntimeLock);
    expect(() => pwshRuntimeLock({ ...raw, core_files: ['pwsh.dll'] })).toThrow(InvalidPwshRuntimeLock);
  });
});

describe('win-pwsh-runtime paths', () => {
  test('user-scope folder under LOCALAPPDATA · Korean user name · arm64 by PROCESSOR_ARCHITEW6432', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\김엘란\\AppData\\Local', PROCESSOR_ARCHITECTURE: 'x86', PROCESSOR_ARCHITEW6432: 'ARM64' };
    expect(pwshRuntimeArch(env)).toBe('arm64');
    expect(pwshRuntimeArch({ PROCESSOR_ARCHITECTURE: 'AMD64' })).toBe('x64');
    expect(pwshRuntimeRoot(env)).toBe('C:\\Users\\김엘란\\AppData\\Local\\Elanous\\runtime\\pwsh');
    expect(pwshRuntimeExe(env)).toBe(`C:\\Users\\김엘란\\AppData\\Local\\Elanous\\runtime\\pwsh\\${pwshRuntimeLock().version}\\pwsh.exe`);
    expect(pwshRuntimeRoot({ LOCALAPPDATA: 'relative' })).toBeNull();
  });
});

describe('win-pwsh-runtime 5.1 answers', () => {
  test('signature: Valid ⊕ Microsoft only', () => {
    const ms = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
    expect(pwshSignatureOk({ status: 'Valid', subject: ms }, 'CN=Microsoft Corporation')).toBe(true);
    expect(pwshSignatureOk({ status: 'HashMismatch', subject: ms }, 'CN=Microsoft Corporation')).toBe(false);
    expect(pwshSignatureOk({ status: 'Valid', subject: 'CN=Microsoft Corporation Evil, O=x' }, 'CN=Microsoft Corporation')).toBe(false);
    expect(pwshSignatureOk(undefined, 'CN=Microsoft Corporation')).toBe(false);
    expect(parsePwshSignatures(JSON.stringify({ status: 'Valid', subject: ms }), 1)).toEqual([{ status: 'Valid', subject: ms }]);
    expect(parsePwshSignatures('[]', 3)).toBeNull();
    expect(parsePwshSignatures('not json', 1)).toBeNull();
    expect(pwshSignatureScript(["C:\\it's\\pwsh.exe"])).toContain("'C:\\it''s\\pwsh.exe'");
  });

  test('baseline: 5.1 ⊕ .NET Framework 4.8 release', () => {
    const lock = pwshRuntimeLock();
    expect(parsePwshBaseline('5.1|533325\r\n', lock)).toEqual({ ok: true });
    expect(parsePwshBaseline('5.0|533325', lock).ok).toBe(false);
    expect(parsePwshBaseline('5.1|461808', lock)).toEqual({ ok: false, missing: '.NET Framework release 461808 < 528040 (4.8)' });
    expect(parsePwshBaseline('', lock).ok).toBe(false);
  });
});

test('doctor rejects a desktop folder with no marker before offering user repair', () => {
  const base = mkdtempSync(join(tmpdir(), 'pwsh-doctor-'));
  try {
    const env = { [bundleKey]: base };
    const seen = pwshRuntimeDoctor(env, { root: join(base, 'user'), baseline: () => ({ ok: true }) });
    expect(seen.status).toBe('tampered');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('the shared resolver skips a rejected bundle across calls until successful re-verification', () => {
  const base = mkdtempSync(join(tmpdir(), 'pwsh-resolver-'));
  try {
    const dir = join(base, 'desktop');
    mkdirSync(dir);
    const env = { [bundleKey]: dir, LOCALAPPDATA: join(base, 'user') };
    const lock = pwshRuntimeLock();
    for (const name of lock.coreFiles) writeFileSync(join(dir, name), name);
    const manifest = pwshRuntimeManifest(dir);
    writeFileSync(join(dir, PWSH_RUNTIME_MARKER), JSON.stringify({
      schema: 1, version: lock.version, arch: 'x64', zipSha256: lock.arch.x64.sha256,
      files: manifest.files, manifestSha256: manifest.sha256, signer: lock.signer,
    }));
    // Translate the resolver's Windows paths to the test volume on POSIX.
    const local = (file: string) => join(base, ...win32.relative(base, file).split('\\'));
    const fs = { existsSync: (file: string) => existsSync(local(file)), readFileSync: (file: string) => readFileSync(local(file), 'utf8') };
    const exe = win32.join(dir, 'pwsh.exe');
    const pick = () => resolvePowerShell({ ...env }, { fs, discovered: exe, probe: file => { expect(file).not.toBe(exe); return { status: null }; } }).file;
    const root = local(pwshRuntimeRoot(env)!);
    const check = (subject: string) => pwshRuntimeDoctor(env, { root, baseline: () => ({ ok: true }),
      signatures: files => files.map(() => ({ status: 'Valid', subject })) });
    expect(pick()).toBe(exe);
    expect(check('CN=Other').status).toBe('signature-invalid');
    expect(pick()).not.toBe(exe);
    cpSync(dir, join(root, lock.version), { recursive: true });
    expect(pick()).toBe(pwshRuntimeExe(env)!);
    expect(check(lock.signer).status).toBe('ok');
    expect(pick()).toBe(exe);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
