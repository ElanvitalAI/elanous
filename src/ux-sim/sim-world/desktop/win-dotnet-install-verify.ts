// WIN-DOTNET-INSTALL-VERIFY — test universe: a fake PowerShell child answers with the lines Elanous.Win.Verify writes, and the
// real judge (runInstallVerify → shared spawnWindowsPowerShell → judgeInstallVerify) decides. No Windows process runs here;
// the real registry/WinVerifyTrust paths are proven on the real machine (Azure x64 · signed build).
// The Uninstall and manifest lines are NOT hand-written: they are the stdout of the C# harness
// (apps/desktop/native/windows/Elanous.Win.Verify.Harness — the real UninstallEntries.Collect over an injected fake registry and
// the real FolderManifest.Build), pinned with its SHA256 in win-dotnet-install-verify.harness.json. Where `dotnet` exists
// (ELANOUS_DOTNET or PATH) the scene runs the harness again and requires the same bytes; where it does not, it says so
// («dotnet 없음 = 픽스처 대조만») and checks the fixture hash only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInstallVerify, WIN_FULL_PATH_SOURCE, type InstallVerifyInput, type InstallVerifyRun } from '../../../platform/win-install-verify.js';
import type { SimWorldScenario } from '../types.js';

const PUBLISHER = 'ElanvitalAI';
const PWSH = 'C:\\Users\\김엘란\\AppData\\Local\\Programs\\Elanous\\resources\\pwsh\\pwsh.exe';
const MODULE = 'C:\\Users\\김엘란\\AppData\\Local\\Programs\\Elanous\\resources\\win-modules\\Elanous.Win.Verify\\0.1.0\\Elanous.Win.Verify.psd1';
const SCRIPT = 'C:\\Users\\김엘란\\AppData\\Local\\Programs\\Elanous\\resources\\build\\verify-windows-installer.ps1';
const INSTALLER = 'C:\\Users\\김엘란\\Downloads\\Elanous-0.4.19-windows-x64-setup.exe';
const FOLDER = 'C:\\Users\\김엘란\\AppData\\Local\\Programs\\Elanous';
const SHA = 'A'.repeat(64);

const REPO = join(import.meta.dir, '../../../..');
const HARNESS = join(REPO, 'apps/desktop/native/windows/Elanous.Win.Verify.Harness');
const FIXTURE = join(import.meta.dir, 'win-dotnet-install-verify.harness.json');
type Fixture = { source: string; sources: Record<string, string>; sha256: string; stdout: string };
const fixture: Fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
export const REGENERATE = 'ELANOUS_DOTNET=<dotnet> bun src/ux-sim/sim-world/desktop/win-dotnet-install-verify.ts --regenerate';

/** sha256 of every C# source the harness output depends on (*.cs · *.csproj of the module and the harness; LF-normalised so a
 *  CRLF checkout hashes the same). A collector edit without a regenerated fixture is RED even where dotnet is absent. */
export function csharpSources(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const dir of ['Elanous.Win.Verify', 'Elanous.Win.Verify.Harness']) {
    const rel = 'apps/desktop/native/windows/' + dir;
    for (const name of readdirSync(join(REPO, rel)).filter(n => /\.(?:cs|csproj)$/.test(n)).sort()) {
      out[rel + '/' + name] = sha256(readFileSync(join(REPO, rel, name), 'utf8').replaceAll('\r\n', '\n'));
    }
  }
  return out;
}
const harnessLines = new Map(fixture.stdout.split('\n').filter(Boolean).map(l => l.split('\t') as [string, string]));
const harness = (name: string) => {
  const value = harnessLines.get(name);
  if (!value) throw Error('harness fixture lacks ' + name);
  return value;
};
const MANIFEST = harness('manifest:three-files');
const UNINSTALL = harness('uninstall:hkcu');
const VIEWS = harness('uninstall:views-kept-apart');
const NO_ROWS = harness('uninstall:none');

/** Re-runs the C# harness when dotnet exists. Cached per process (seeds share one run). Never reports success it did not see. */
let csharpRun: { mode: 'dotnet'; stdout: string | null } | { mode: 'fixture-only'; why: string } | undefined;
function csharp() {
  if (csharpRun) return csharpRun;
  const dotnet = process.env.ELANOUS_DOTNET && existsSync(process.env.ELANOUS_DOTNET) ? process.env.ELANOUS_DOTNET : Bun.which('dotnet');
  if (!dotnet) return (csharpRun = { mode: 'fixture-only', why: 'dotnet 없음 = 픽스처 대조만' });
  const r = spawnSync(dotnet, ['run', '-c', 'Release', '--project', HARNESS], {
    encoding: 'utf8', timeout: 300_000, // 출처: 내부 문서 `WINDOWS-AUTOMATION` §4 — 첫 restore·build 포함 상한
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
  });
  return (csharpRun = { mode: 'dotnet', stdout: r.status === 0 ? r.stdout : null });
}
const DIGEST = 'f7fb037be8e09badfc90d3bfc3ae260cb15384001729206578f6da43df0e423b';

type Auth = { status: string; signer: string | null; timestamped: boolean };
const VALID: Auth = { status: 'valid', signer: PUBLISHER, timestamped: true };
// Drive-relative · drive-current-dir · relative · long-path/device prefixes · forward slashes · dot segments · half UNC.
const REFUSED_PATHS = [
  '\\Users\\m\\Elanous.Win.Verify.psd1', 'C:m\\Elanous.Win.Verify.psd1', 'm\\Elanous.Win.Verify.psd1', 'Elanous.Win.Verify.psd1',
  '\\\\?\\C:\\m\\Elanous.Win.Verify.psd1', '\\\\.\\C:\\m\\Elanous.Win.Verify.psd1', 'C:/m/Elanous.Win.Verify.psd1',
  'C:\\m\\..\\Elanous.Win.Verify.psd1', 'C:\\m\\.\\Elanous.Win.Verify.psd1', '//server/share/Elanous.Win.Verify.psd1',
  '\\\\server\\Elanous.Win.Verify.psd1', 'C:\\m\\Elanous.Win.Verify.psd1:stream',
];

/** The line verify-windows-installer.ps1 -VerifyModule prints: its summary head ⊕ the module lines spliced verbatim. */
function line(auth: Auth, o: { uninstall?: string; manifest?: string; summary?: string } = {}) {
  const summary = o.summary ?? (auth.status !== 'valid' ? auth.status : auth.signer !== PUBLISHER ? 'publisher-mismatch' : 'valid');
  const authLine = JSON.stringify({ kind: 'authenticode', file: 'Elanous-0.4.19-windows-x64-setup.exe', status: auth.status,
    hresult: '0x00000000', signer: auth.signer, thumbprint: null, timestamped: auth.timestamped });
  return `{"engine":"Elanous.Win.Verify","sha256":"${SHA}","signature":"${summary}","timestamped":${auth.timestamped},"authenticode":${authLine},` +
    `"uninstall":${o.uninstall ?? UNINSTALL},"manifest":${o.manifest ?? MANIFEST}}\r\n`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOTNET-INSTALL-VERIFY',
  title: 'Installed Elanous judged from Elanous.Win.Verify facts: signature · Uninstall row · folder manifest — forged or broken lines FAIL',
  async run(ctx) {
    // The fixture is the C# harness output, byte for byte — and, where dotnet exists, still is.
    if (sha256(fixture.stdout) !== fixture.sha256) return { ok: false, diff: 'harness fixture changed without its hash' };
    const sources = csharpSources();
    const stale = [...new Set([...Object.keys(sources), ...Object.keys(fixture.sources)])].filter(f => sources[f] !== fixture.sources[f]);
    ctx.recorder.event('windows.install-verify.csharp-sources', { files: Object.keys(sources).length, stale });
    if (stale.length) return { ok: false, diff: `픽스처 재생성 필요 — dotnet 있는 곳에서 하니스 재실행: ${REGENERATE} (바뀐 C# 소스: ${stale.join(', ')})` };
    const run = csharp();
    ctx.recorder.event('windows.install-verify.csharp-harness', run.mode === 'dotnet'
      ? { mode: 'dotnet', same: run.stdout === fixture.stdout } : { mode: run.mode, why: run.why });
    if (run.mode === 'dotnet' && run.stdout === null) return { ok: false, diff: 'C# harness did not run (dotnet run failed)' };
    if (run.mode === 'dotnet' && run.stdout !== fixture.stdout) {
      return { ok: false, diff: `C# harness output ${sha256(run.stdout!)} ≠ fixture ${fixture.sha256} — ${REGENERATE}` };
    }
    if (run.mode === 'fixture-only') process.stderr.write(`WIN-DOTNET-INSTALL-VERIFY: ${run.why} (sha256 ${fixture.sha256})\n`);

    const env = { NODE_ENV: 'test' as const, SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\김엘란\\AppData\\Local' };
    const input: InstallVerifyInput = { script: SCRIPT, module: MODULE, installer: INSTALLER, publisher: PUBLISHER,
      displayName: 'Elanous', installFolder: FOLDER, allowUnsignedDev: true };
    const expect = { version: '0.4.19', manifestDigest: DIGEST };
    // The bundled pwsh 7 answers the shared child's version probe — the judge must ride that child, not a private spawn.
    const options = { runtime: PWSH, probe: (file: string) => (file === PWSH ? { status: 0, stdout: '7.6.1\n' } : null) };
    const calls: { file: string; args: string[] }[] = [];
    const judge = (answer: string | (() => never), over: Partial<InstallVerifyInput> = {}, want: Partial<typeof expect> = {}) => {
      const run: InstallVerifyRun = (file, args) => {
        calls.push({ file, args });
        return typeof answer === 'string' ? answer : answer();
      };
      return runInstallVerify(run, { ...input, ...over }, { ...expect, ...want }, env, options);
    };

    const cases: { name: string; answer: string | (() => never); over?: Partial<InstallVerifyInput>; want?: Partial<typeof expect>; reasons: string[] }[] = [
      { name: 'normal', answer: line(VALID), reasons: [] },
      { name: 'signature-invalid', answer: line({ ...VALID, status: 'hash-mismatch' }), reasons: ['signature:hash-mismatch'] },
      { name: 'not-signed', answer: line({ status: 'not-signed', signer: null, timestamped: false }), reasons: ['signature:not-signed', 'not-timestamped'] },
      { name: 'publisher-mismatch', answer: line({ ...VALID, signer: 'Someone Else' }), reasons: ['publisher-mismatch'] },
      { name: 'not-timestamped', answer: line({ ...VALID, timestamped: false }), reasons: ['not-timestamped'] },
      { name: 'key-missing', answer: line(VALID, { uninstall: NO_ROWS }), reasons: ['uninstall-missing'] },
      { name: 'old-version-row', answer: line(VALID, { uninstall: UNINSTALL.replaceAll('0.4.19', '0.4.18') }), reasons: ['uninstall-version'] },
      // HKLM 64 and 32 views with the same key name and folder but different versions: both rows survive, the 32-bit one matches.
      { name: 'views-kept-apart', answer: line(VALID, { uninstall: VIEWS }), reasons: [] },
      { name: 'row-without-view', answer: line(VALID, { uninstall: UNINSTALL.replace('"view":"default",', '') }), reasons: ['uninstall-malformed'] },
      { name: 'manifest-mismatch', answer: line(VALID), want: { manifestDigest: '0'.repeat(64) }, reasons: ['manifest-mismatch'] },
      { name: 'manifest-forged-digest', answer: line(VALID, { manifest: MANIFEST.replace(DIGEST, 'f'.repeat(64)) }), reasons: ['manifest-forged'] },
      { name: 'manifest-forged-entry', answer: line(VALID, { manifest: MANIFEST.replace('"size":8', '"size":9') }), reasons: ['manifest-forged'] },
      { name: 'manifest-folder-missing', answer: line(VALID, { manifest: '{"kind":"manifest","status":"missing","files":0,"bytes":0,"reparsePoints":0,"digest":null}' }), reasons: ['manifest:missing'] },
      { name: 'summary-forged', answer: line({ ...VALID, status: 'revoked' }, { summary: 'valid' }), reasons: ['signature:revoked', 'summary-inconsistent'] },
      { name: 'icon-mismatch', answer: line(VALID, { uninstall: harness('uninstall:icon-mismatch') }), reasons: ['install-location-mismatch'] },
      { name: 'legacy-line', answer: `{"sha256":"${SHA}","signature":"valid","timestamped":true}`, reasons: ['engine-missing'] },
      { name: 'parse-failed', answer: '{"engine":"Elanous.Win.Verify",', reasons: ['parse-failed'] },
      { name: 'two-lines', answer: 'WARNING: module loaded\n' + line(VALID), reasons: ['not-one-line'] },
      { name: 'blank-line-before', answer: '\r\n' + line(VALID), reasons: ['not-one-line'] },
      { name: 'blank-line-after', answer: line(VALID) + '\r\n', reasons: ['not-one-line'] },
      { name: 'whitespace-line-after', answer: line(VALID) + '  \n', reasons: ['not-one-line'] },
      { name: 'two-lf', answer: line(VALID).trimEnd() + '\n\n', reasons: ['not-one-line'] },
      { name: 'two-crlf', answer: line(VALID).trimEnd() + '\r\n\r\n', reasons: ['not-one-line'] },
      { name: 'lf-then-cr', answer: line(VALID).trimEnd() + '\n\r', reasons: ['not-one-line'] },
      { name: 'lone-cr', answer: line(VALID).trimEnd() + '\r', reasons: ['not-one-line'] },
      { name: 'one-lf', answer: line(VALID).trimEnd() + '\n', reasons: [] },
      { name: 'no-line-ending', answer: line(VALID).trimEnd(), reasons: [] },
      { name: 'empty', answer: '', reasons: ['empty'] },
      { name: 'child-threw', answer: () => { throw new Error('C:\\Users\\김엘란 · exit 1'); }, reasons: ['spawn-failed'] },
      { name: 'unc-module', answer: line(VALID), over: { module: '\\\\fileserver\\share\\Elanous.Win.Verify\\Elanous.Win.Verify.psd1' }, reasons: [] },
      ...REFUSED_PATHS.map(module => ({ name: 'module:' + module, answer: line(VALID), over: { module }, reasons: ['path-not-full:module'] })),
      { name: 'other-module-file', answer: line(VALID), over: { module: 'C:\\m\\Other.psd1' }, reasons: ['path-not-full:module'] },
      { name: 'installer-drive-relative', answer: line(VALID), over: { installer: '\\Users\\Downloads\\setup.exe' }, reasons: ['path-not-full:installer'] },
      { name: 'folder-relative', answer: line(VALID), over: { installFolder: 'Programs\\Elanous' }, reasons: ['path-not-full:installFolder'] },
      { name: 'script-device', answer: line(VALID), over: { script: '\\\\.\\C:\\v.ps1' }, reasons: ['path-not-full:script'] },
    ];
    for (const c of cases) {
      const verdict = judge(c.answer, c.over, c.want);
      const want = c.reasons;
      ctx.recorder.event('windows.install-verify.synthetic', { name: c.name, synthetic: true, verdict });
      if (verdict.ok !== (want.length === 0) || JSON.stringify(verdict.reasons) !== JSON.stringify(want)) {
        return { ok: false, diff: `${c.name}: ${JSON.stringify(verdict)} ≠ ${JSON.stringify(want)}` };
      }
    }

    // Every spawn went through the shared child: the bundled pwsh 7 first, -NoProfile once, the module by its full path.
    assert.ok(calls.length > 0);
    for (const { file, args } of calls) {
      assert.equal(file, PWSH);
      assert.equal(args.filter(a => /^-noprofile$/i.test(a)).length, 1);
      assert.deepEqual(args.slice(args.indexOf('-File'), args.indexOf('-File') + 2), ['-File', SCRIPT]);
      assert.match(args[args.indexOf('-VerifyModule') + 1]!, new RegExp(WIN_FULL_PATH_SOURCE), 'only full module paths reach PowerShell');
      assert.ok(!args.includes('Bypass'), 'RemoteSigned keeps script signature checks on user PCs');
    }
    for (const module of REFUSED_PATHS) assert.ok(!calls.some(c => c.args.includes(module)), `${module} never reaches PowerShell`);

    // The PowerShell side refuses with the very same rule: verify-windows-installer.ps1 carries the identical pattern text.
    const ps1 = readFileSync(join(import.meta.dir, '../../../../apps/desktop/build/verify-windows-installer.ps1'), 'utf8');
    assert.equal(/^\s*\$fullPath = '([^']*)'$/m.exec(ps1)?.[1], WIN_FULL_PATH_SOURCE, 'TS and PS full-path rules are one rule');
    assert.match(ps1, /\$path -cnotmatch \$fullPath/);
    return { ok: true };
  },
}];

// Regenerate the fixture from a real harness run (never by hand): see REGENERATE.
if (import.meta.main && process.argv.includes('--regenerate')) {
  const run = csharp();
  if (run.mode !== 'dotnet' || run.stdout === null) throw Error('dotnet 이 필요하다 (ELANOUS_DOTNET 또는 PATH) · 하니스 실행 실패');
  const next: Fixture = { source: 'dotnet run -c Release --project apps/desktop/native/windows/Elanous.Win.Verify.Harness',
    sources: csharpSources(), sha256: sha256(run.stdout), stdout: run.stdout };
  // ps1-encoding: not-ps1 JSON fixture of the C# harness output
  writeFileSync(FIXTURE, JSON.stringify(next, null, 2) + '\n');
  process.stdout.write(`fixture ${next.sha256} · ${Object.keys(next.sources).length} C# sources\n`);
}
