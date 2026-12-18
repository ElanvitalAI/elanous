import { describe, expect, test } from 'bun:test';
import { installVerifyArgs, judgeInstallVerify, manifestDigest } from './win-install-verify.js';

const FOLDER = 'C:\\Users\\김엘란\\AppData\\Local\\Programs\\Elanous';
const row = (location: string, icon: string | null) => ({
  hive: 'HKCU', view: 'default', key: 'elanous', displayName: 'Elanous 0.4.19', displayVersion: '0.4.19',
  installLocation: location, ...(icon === null ? {} : { displayIcon: icon }),
});
const line = (entries: unknown[]) => JSON.stringify({
  engine: 'Elanous.Win.Verify', sha256: 'a'.repeat(64), signature: 'valid', timestamped: true,
  authenticode: { kind: 'authenticode', status: 'valid', signer: 'P', timestamped: true },
  uninstall: { kind: 'uninstall', product: 'Elanous', entries },
});

describe('win-install-verify', () => {
  test('TypeScript digest equals the C# FolderManifest digest (real netstandard2.0 build output)', () => {
    // 근거: 내부 문서 `WINDOWS-AUTOMATION` §4 · 12-18 dotnet build -c Release (SDK 8.0.428) · FolderManifest.Build 세 파일 폴더 실측
    const entries = [
      { path: 'A.txt', sha256: '8e35c2cd3bf6641bdb0e2050b76932cbb2e6034a0ddacc1d9bea82a6ba57f7cf', size: 1 }, // 출처: 내부 문서 `WINDOWS-AUTOMATION` §4 C# 실측
      { path: 'a/b/c.txt', sha256: '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881', size: 1 }, // 출처: 내부 문서 `WINDOWS-AUTOMATION` §4 C# 실측
      { path: 'z 파일.txt', sha256: 'aabbe7bf40c652ecd86c3a936144e4a741ee4a70e3872635c22c7c5b69d3331f', size: 8 }, // 출처: 내부 문서 `WINDOWS-AUTOMATION` §4 C# 실측
    ];
    expect(manifestDigest(entries)).toBe('f7fb037be8e09badfc90d3bfc3ae260cb15384001729206578f6da43df0e423b');
  });

  test('argv keeps the module path whole and adds only requested checks', () => {
    const args = installVerifyArgs({ script: 'C:\\a b\\v.ps1', module: 'C:\\a b\\Elanous.Win.Verify.psd1', installer: 'C:\\i.exe', publisher: 'P' });
    expect(args).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', 'C:\\a b\\v.ps1',
      '-Installer', 'C:\\i.exe', '-Publisher', 'P', '-VerifyModule', 'C:\\a b\\Elanous.Win.Verify.psd1']);
  });

  test('InstallLocation must be the folder DisplayIcon points at', () => {
    const want = { uninstall: true, manifest: false };
    const agree = judgeInstallVerify(line([row(FOLDER, FOLDER + '\\\\Elanous.exe,0')]), 'P', {}, want);
    expect(agree).toEqual({ ok: true, reasons: [] });
    // An upgrade over a row electron-builder left empty.
    expect(judgeInstallVerify(line([row('', FOLDER + '\\Elanous.exe,0')]), 'P', {}, want).reasons).toContain('install-location-empty');
    // A custom folder recorded somewhere else than the icon's folder.
    const other = 'D:\\Apps\\Elanous';
    expect(judgeInstallVerify(line([row(other, FOLDER + '\\Elanous.exe,0')]), 'P', {}, want).reasons).toContain('install-location-mismatch');
    // Slash direction and a trailing separator do not count as a difference.
    const slashes = judgeInstallVerify(line([row(FOLDER + '\\', FOLDER.replaceAll('\\', '/') + '/Elanous.exe,0')]), 'P', {}, want);
    expect(slashes.reasons).toEqual([]);
    expect(slashes.ok).toBe(true);
    // A row collected before DisplayIcon was reported still judges; a blank icon does not.
    expect(judgeInstallVerify(line([row(FOLDER, null)]), 'P', {}, want).ok).toBe(true);
    expect(judgeInstallVerify(line([row(FOLDER, '')]), 'P', {}, want).reasons).toContain('display-icon-empty');
    expect(judgeInstallVerify(line([row(FOLDER, 'Elanous.exe,0')]), 'P', {}, want).reasons).toContain('display-icon-malformed');
  });

  test('no success is ever read from a non-module line', () => {
    const want = { uninstall: false, manifest: false };
    for (const raw of ['', 'null', '[]', '{"signature":"valid","timestamped":true}', '{"engine":"Elanous.Win.Verify"}']) {
      expect(judgeInstallVerify(raw, 'P', {}, want).ok).toBe(false);
    }
  });
});
