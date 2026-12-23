// WIN-BUNDLED-PWSH7-RUNTIME (대표 12-16 «PowerShell 7 = 선택지 아님 · Elanous 전용 런타임» · 12-18 «제안대로»)
// 🔗 내부 문서 `WINDOWS-PS-AUTOMATION` §0 ① ⑤ · §0.1 · lock = graphs/policies/win-pwsh-runtime.lock.yaml
//
// Elanous-owned PowerShell 7: the official release ZIP for this architecture, pinned and SHA256-locked, unpacked into
// %LOCALAPPDATA%\Elanous\runtime\pwsh\<version>\ — user scope, no UAC, never added to PATH, the system pwsh 7 untouched.
//   1. received ZIP  → SHA256 against the lock · different → nothing is unpacked (hash-mismatch)
//   2. unpacked tree → pwsh.exe · pwsh.dll · System.Management.Automation.dll Authenticode through the Windows PowerShell 5.1
//                      bootstrap child (the shared door in win-powershell-child.cjs) · Valid ⊕ Microsoft, or the stage is
//                      deleted (signature-invalid)
//   3. afterwards    → the marker .elanous-runtime.json keeps a hash of the folder listing (path · size · SHA256 per file);
//                      doctor recomputes it — a difference is `tampered` and `--fix` unpacks again
// Below the floor (5.1 ⊕ .NET Framework 4.8) → needs-os-baseline, an honest stop: nothing is downloaded or installed.
// Every side effect outside the runtime folder is injected (download · extract · signature · baseline), so the test universe
// drives the same code with recorded answers. The next PRs (WIN-PWSH7-CHILD-FIRST · WIN-PWSH7-DESKTOP-BUNDLE) import the
// names exported here: PWSH_RUNTIME_MARKER · PwshRuntimeMarker · pwshRuntimeLock · pwshRuntimeExe · inspectPwshRuntime.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import profiles from '../../graphs/policies/shell-profiles.yaml';
import lockYaml from '../../graphs/policies/win-pwsh-runtime.lock.yaml';
import { legacyPowerShell, refuseBundledPowerShell, spawnWindowsPowerShell } from './win-powershell-child.cjs';
import { tarPlace } from './tar-place.js';

export const PWSH_RUNTIME_LOCK_PATH = 'graphs/policies/win-pwsh-runtime.lock.yaml';
/** Marker inside `<root>\<version>\` — written last, after hash and signature checks passed. */
export const PWSH_RUNTIME_MARKER = '.elanous-runtime.json';
/** Last failed install attempt, beside the version folders — lets doctor report why there is no runtime. */
export const PWSH_RUNTIME_LAST = '.elanous-runtime-last.json';
/** The in-process repair line of the doctor row (liveOnboardingFixRunner matches it exactly). */
export const PWSH_RUNTIME_FIX_LINE = 'eln doctor --onboarding --fix --yes';

export type PwshRuntimeArch = 'x64' | 'arm64';
export const PWSH_RUNTIME_STATUSES = ['ok', 'missing', 'hash-mismatch', 'signature-invalid', 'tampered', 'version-mismatch', 'needs-os-baseline', 'needs-app-folder'] as const;
export type PwshRuntimeStatus = typeof PWSH_RUNTIME_STATUSES[number];
export type PwshRuntimeInstallStatus = PwshRuntimeStatus | 'download-failed' | 'extract-failed' | 'move-failed';

export interface PwshRuntimeLock {
  version: string;
  source: string;
  dir: string;
  signer: string;
  coreFiles: string[];
  arch: Record<PwshRuntimeArch, { url: string; sha256: string; size: number }>;
  baseline: { powershell: string; dotnetRelease: number };
}

export interface PwshRuntimeMarker {
  schema: 1;
  version: string;
  arch: PwshRuntimeArch;
  /** The lock's ZIP SHA256 the folder was unpacked from. */
  zipSha256: string;
  /** SHA256 over the sorted `path\tsize\tsha256` lines of every file except this marker. */
  manifestSha256: string;
  files: number;
  signer: string;
  verifiedAt: string;
}

export class InvalidPwshRuntimeLock extends Error {
  constructor(field: string) { super(`invalid ${PWSH_RUNTIME_LOCK_PATH}: ${field}`); }
}

const sha = /^[a-f0-9]{64}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The validated lock (bundledGitPolicy shape: one YAML, read through one function, rejected when any field is off). */
export function pwshRuntimeLock(value: unknown = lockYaml): PwshRuntimeLock {
  if (!isRecord(value)) throw new InvalidPwshRuntimeLock('root');
  const { version, source, url, dir, signer, core_files, arch, baseline } = value;
  if (typeof version !== 'string' || !/^7\.\d+\.\d+$/.test(version)) throw new InvalidPwshRuntimeLock('version');
  if (typeof source !== 'string' || new URL(source).protocol !== 'https:') throw new InvalidPwshRuntimeLock('source');
  if (typeof url !== 'string' || !url.includes('{version}') || !url.includes('{arch}') || new URL(url).protocol !== 'https:') {
    throw new InvalidPwshRuntimeLock('url');
  }
  if (typeof dir !== 'string' || !/^[\w-]+$/.test(dir)) throw new InvalidPwshRuntimeLock('dir');
  if (typeof signer !== 'string' || !/^CN=/.test(signer)) throw new InvalidPwshRuntimeLock('signer');
  if (!Array.isArray(core_files) || !core_files.includes('pwsh.exe')
    || !core_files.every(f => typeof f === 'string' && /^[\w.-]+$/.test(f))) throw new InvalidPwshRuntimeLock('core_files');
  if (!isRecord(arch)) throw new InvalidPwshRuntimeLock('arch');
  const pinned = {} as PwshRuntimeLock['arch'];
  for (const a of ['x64', 'arm64'] as const) {
    const row = arch[a];
    if (!isRecord(row) || typeof row.sha256 !== 'string' || !sha.test(row.sha256)
      || typeof row.size !== 'number' || !Number.isSafeInteger(row.size) || row.size <= 0) throw new InvalidPwshRuntimeLock(`arch.${a}`);
    pinned[a] = { url: url.replaceAll('{version}', version).replaceAll('{arch}', a), sha256: row.sha256, size: row.size };
  }
  if (!isRecord(baseline) || typeof baseline.powershell !== 'string' || !/^\d+\.\d+$/.test(baseline.powershell)
    || typeof baseline.dotnet_release !== 'number' || !Number.isSafeInteger(baseline.dotnet_release)) throw new InvalidPwshRuntimeLock('baseline');
  return { version, source, dir, signer, coreFiles: [...core_files] as string[], arch: pinned,
    baseline: { powershell: baseline.powershell, dotnetRelease: baseline.dotnet_release } };
}

type Env = Readonly<Record<string, string | undefined>>;

/** ZIP architecture of this Windows (a 32-bit process on 64-bit Windows reads PROCESSOR_ARCHITEW6432). */
export function pwshRuntimeArch(env: Env): PwshRuntimeArch {
  const a = (env.PROCESSOR_ARCHITEW6432 || env.PROCESSOR_ARCHITECTURE || '').toUpperCase();
  return a === 'ARM64' ? 'arm64' : 'x64';
}

/** `%LOCALAPPDATA%\Elanous\runtime\pwsh` — null without an absolute LOCALAPPDATA (never guessed). */
export function pwshRuntimeRoot(env: Env, lock = pwshRuntimeLock()): string | null {
  const base = env.LOCALAPPDATA;
  return base && win32.isAbsolute(base) ? win32.join(base, 'Elanous', 'runtime', lock.dir) : null;
}

/** Full path of the Elanous pwsh.exe for the pinned version — whether it is usable is `inspectPwshRuntime`'s answer. */
export function pwshRuntimeExe(env: Env, lock = pwshRuntimeLock()): string | null {
  const root = pwshRuntimeRoot(env, lock);
  return root ? win32.join(root, lock.version, 'pwsh.exe') : null;
}

function fileSha256(file: string): string {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) hash.update(buf.subarray(0, n));
  } finally { closeSync(fd); }
  return hash.digest('hex');
}

/** Hash of the folder listing — every file but the marker, `/`-separated relative paths, sorted. */
export function pwshRuntimeManifest(dir: string): { files: number; sha256: string } {
  const lines: string[] = [];
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const rel = name.replaceAll('\\', '/');
    if (rel === PWSH_RUNTIME_MARKER) continue;
    const file = join(dir, name);
    const st = statSync(file);
    if (st.isFile()) lines.push(`${rel}\t${st.size}\t${fileSha256(file)}`);
  }
  lines.sort();
  return { files: lines.length, sha256: createHash('sha256').update(lines.join('\n')).digest('hex') };
}

export interface PwshRuntimeInspection {
  status: PwshRuntimeStatus;
  version: string;
  arch: PwshRuntimeArch;
  /** Version folder (where pwsh.exe lives when ok). */
  dir: string;
  detail?: string;
}

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function markerOf(dir: string): PwshRuntimeMarker | null {
  const m = readJson(join(dir, PWSH_RUNTIME_MARKER));
  return isRecord(m) && m.schema === 1 && typeof m.version === 'string' && (m.arch === 'x64' || m.arch === 'arm64')
    && typeof m.zipSha256 === 'string' && typeof m.manifestSha256 === 'string' ? m as unknown as PwshRuntimeMarker : null;
}

/** Read-only judgement of the runtime folder (doctor). No download, no child process. The Windows floor is never read from a
 *  record here — it is a property of the machine now, so `pwshRuntimeDoctor` asks it again on every run. */
export function inspectPwshRuntime(root: string, arch: PwshRuntimeArch, lock = pwshRuntimeLock()): PwshRuntimeInspection {
  const dir = join(root, lock.version);
  const base = { version: lock.version, arch, dir };
  if (!existsSync(dir)) {
    const last = readJson(join(root, PWSH_RUNTIME_LAST));
    if (isRecord(last) && last.version === lock.version && last.arch === arch
      && (last.status === 'hash-mismatch' || last.status === 'signature-invalid')) {
      return { ...base, status: last.status, ...(typeof last.detail === 'string' ? { detail: last.detail } : {}) };
    }
    const other = existsSync(root) ? readdirSync(root).find(name => !name.startsWith('.') && markerOf(join(root, name))) : undefined;
    return other ? { ...base, status: 'version-mismatch', detail: `found ${other} · lock ${lock.version}` } : { ...base, status: 'missing' };
  }
  return inspectFolder(dir, arch, lock);
}

function inspectFolder(dir: string, arch: PwshRuntimeArch, lock: PwshRuntimeLock): PwshRuntimeInspection {
  const base = { version: lock.version, arch, dir };
  const marker = markerOf(dir);
  if (!marker) return { ...base, status: 'tampered', detail: `${PWSH_RUNTIME_MARKER} missing or unreadable` };
  if (marker.version !== lock.version || marker.arch !== arch || marker.zipSha256 !== lock.arch[arch].sha256) {
    return { ...base, status: 'version-mismatch', detail: `marker ${marker.version} ${marker.arch} · lock ${lock.version} ${arch}` };
  }
  if (marker.signer !== lock.signer) return { ...base, status: 'tampered', detail: 'marker signer differs from lock' };
  const missing = lock.coreFiles.find(f => !existsSync(join(dir, f)));
  if (missing) return { ...base, status: 'tampered', detail: `${missing} missing` };
  const now = pwshRuntimeManifest(dir);
  if (now.files !== marker.files || now.sha256 !== marker.manifestSha256) return { ...base, status: 'tampered', detail: `folder listing changed (${marker.files} → ${now.files} files)` };
  return { ...base, status: 'ok' };
}

const bundlePolicy = (profiles as { powershell_child: { bundled_env: string; bundled_skip: string; signature_timeout_ms: number } }).powershell_child;

function signatureFailure(dir: string, lock: PwshRuntimeLock, signatures: PwshRuntimeDeps['signatures']): string | undefined {
  const sigs = signatures(lock.coreFiles.map(f => join(dir, f)));
  const i = lock.coreFiles.findIndex((_, index) => !pwshSignatureOk(sigs?.[index], lock.signer));
  if (i < 0) return;
  const sig = sigs?.[i];
  return `${lock.coreFiles[i]}: ${sig ? `${sig.status} · ${sig.subject || 'no signer'}` : 'no answer from Windows PowerShell'}`;
}

function inspectBundle(dir: string, arch: PwshRuntimeArch, lock: PwshRuntimeLock, signatures: PwshRuntimeDeps['signatures']): PwshRuntimeInspection {
  const base = { dir, arch, version: lock.version };
  try {
    const seen = inspectFolder(dir, arch, lock);
    if (seen.status !== 'ok') return seen;
    const detail = signatureFailure(dir, lock, signatures);
    return detail ? { ...base, status: 'signature-invalid', detail } : seen;
  } catch (error) {
    return { ...base, status: 'tampered', detail: String(error) };
  }
}

/** Verify the flat desktop bundle first. Only a rejected or absent bundle needs a user runtime and possibly the OS floor. */
export function pwshRuntimeDoctor(env: Env, deps: Pick<PwshRuntimeDeps, 'baseline'> & { signatures?: PwshRuntimeDeps['signatures']; root?: string | null; arch?: PwshRuntimeArch; lock?: PwshRuntimeLock }): PwshRuntimeInspection {
  const lock = deps.lock ?? pwshRuntimeLock();
  const arch = deps.arch ?? pwshRuntimeArch(env);
  const root = deps.root === undefined ? pwshRuntimeRoot(env, lock) : deps.root;
  const dir = env[bundlePolicy.bundled_env];
  const bundle = dir && win32.isAbsolute(dir) ? inspectBundle(dir, arch, lock, deps.signatures ?? (() => null)) : undefined;
  // Not «ok» = this process stops using it now, whether or not the flag below can be written for the others.
  if (bundle) refuseBundledPowerShell(dir!, bundle.status !== 'ok');
  if (bundle && root) {
    // The desktop directory can be read-only. Persist rejection before any repair or other shell probe.
    const flag = join(root, bundlePolicy.bundled_skip);
    try {
      if (bundle.status === 'ok') rmSync(flag, { force: true });
      else if (!existsSync(flag)) {
        mkdirSync(root, { recursive: true });
        writeFileSync(flag, bundle.status, { flag: 'wx' });
      }
    } catch (error) {
      return { ...bundle, status: 'needs-app-folder', detail: `cannot update bundle rejection: ${error}` };
    }
  }
  if (bundle?.status === 'ok') return bundle;
  if (!root) {
    return { status: 'needs-app-folder', version: lock.version, arch, dir: '',
      detail: env.LOCALAPPDATA ? `LOCALAPPDATA is not an absolute folder (${env.LOCALAPPDATA})` : 'LOCALAPPDATA is not set' };
  }
  const user = inspectPwshRuntime(root, arch, lock);
  if (user.status === 'ok') return bundle ? { ...user, detail: `bundled skipped (${bundle.status}) · user scope` } : user;
  const seen = bundle ? { ...bundle, detail: `bundled skipped · ${bundle.detail} · user scope: ${user.status}` } : user;
  const floor = deps.baseline();
  return floor.ok ? seen : { ...seen, status: 'needs-os-baseline', detail: bundle ? `${seen.detail} · ${floor.missing}` : floor.missing };
}

export type PwshRuntimeBaseline = { ok: true } | { ok: false; missing: string };
export interface PwshSignature { status: string; subject: string }

export interface PwshRuntimeDeps {
  /** `%LOCALAPPDATA%\Elanous\runtime\pwsh` (a test universe passes its own folder). */
  root: string;
  arch: PwshRuntimeArch;
  lock?: PwshRuntimeLock;
  /** 5.1 ⊕ .NET Framework 4.8 floor (§0 ②). */
  baseline(): PwshRuntimeBaseline;
  download(url: string, file: string): boolean;
  extract(zip: string, dir: string): boolean;
  /** Get-AuthenticodeSignature per file, same order — null when the 5.1 child could not answer. */
  signatures(files: string[]): PwshSignature[] | null;
  now?: () => Date;
  /** Folder rename (default renameSync) — injected so a failed swap can be proven to roll back. */
  rename?: (from: string, to: string) => void;
}

export interface PwshRuntimeInstallResult {
  status: PwshRuntimeInstallStatus;
  version: string;
  arch: PwshRuntimeArch;
  /** pwsh.exe when ok. */
  exe?: string;
  detail?: string;
  /** True when this call unpacked a new folder (false = the folder was already ok). */
  unpacked: boolean;
  /** move-failed and the old install could not be put back: where it is kept (never deleted). */
  kept?: string;
}

/** Signed by the lock's signer: Status Valid ⊕ subject starts with `CN=Microsoft Corporation,` (or is exactly it). */
export function pwshSignatureOk(sig: PwshSignature | undefined, signer: string): boolean {
  return !!sig && sig.status === 'Valid' && (sig.subject === signer || sig.subject.startsWith(signer + ','));
}

/** Ensure the pinned runtime: ok stays untouched · otherwise download → hash → unpack in a stage → signatures → atomic move. */
export function installPwshRuntime(deps: PwshRuntimeDeps): PwshRuntimeInstallResult {
  const lock = deps.lock ?? pwshRuntimeLock();
  const { root, arch } = deps;
  const pin = lock.arch[arch];
  const target = join(root, lock.version);
  const result = (status: PwshRuntimeInstallStatus, detail?: string, unpacked = false): PwshRuntimeInstallResult => {
    if (status === 'ok') rmSync(join(root, PWSH_RUNTIME_LAST), { force: true });
    else if (status === 'hash-mismatch' || status === 'signature-invalid') {
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, PWSH_RUNTIME_LAST), JSON.stringify({ version: lock.version, arch, status, detail,
        at: (deps.now?.() ?? new Date()).toISOString() }) + '\n');
    }
    return { status, version: lock.version, arch, unpacked, ...(status === 'ok' ? { exe: join(target, 'pwsh.exe') } : {}), ...(detail ? { detail } : {}) };
  };
  if (inspectPwshRuntime(root, arch, lock).status === 'ok') return result('ok');
  const floor = deps.baseline();
  if (!floor.ok) return result('needs-os-baseline', floor.missing);

  mkdirSync(root, { recursive: true });
  const stage = mkdtempSync(join(root, '.stage-'));
  const previous = join(stage, 'previous');
  let swapped = false;
  try {
    const zip = join(stage, 'pwsh.zip');
    if (!deps.download(pin.url, zip) || !existsSync(zip)) return result('download-failed', pin.url);
    const got = fileSha256(zip);
    if (got !== pin.sha256) return result('hash-mismatch', `sha256 ${got} · lock ${pin.sha256}`);
    const tree = join(stage, 'tree');
    mkdirSync(tree);
    if (!deps.extract(zip, tree)) return result('extract-failed', 'unzip failed');
    rmSync(zip, { force: true });
    const absent = lock.coreFiles.find(f => !existsSync(join(tree, f)));
    if (absent) return result('extract-failed', `${absent} not in the ZIP`);
    const failure = signatureFailure(tree, lock, deps.signatures);
    if (failure) return result('signature-invalid', failure);
    const manifest = pwshRuntimeManifest(tree);
    const marker: PwshRuntimeMarker = { schema: 1, version: lock.version, arch, zipSha256: pin.sha256,
      manifestSha256: manifest.sha256, files: manifest.files, signer: lock.signer, verifiedAt: (deps.now?.() ?? new Date()).toISOString() };
    writeFileSync(join(tree, PWSH_RUNTIME_MARKER), JSON.stringify(marker, null, 2) + '\n');
    // Atomic swap: the old folder moves into the stage, the verified tree takes its name. A failed swap puts the old folder
    // back; if that also fails (or the target reappeared) the old folder stays in the stage and the stage is NOT deleted (see
    // finally) — a failed repair never removes the install it was repairing.
    const move = deps.rename ?? renameSync;
    const why = (error: unknown) => error instanceof Error ? error.message.split('\n')[0]! : String(error);
    if (existsSync(target)) {
      try { move(target, previous); } catch (error) { return result('move-failed', `old folder could not move aside: ${why(error)}`); }
    }
    try { move(tree, target); swapped = true; } catch (error) {
      if (existsSync(previous)) {
        try {
          if (existsSync(target)) throw new Error(`${target} reappeared`);
          move(previous, target);
        } catch (restore) {
          return { ...result('move-failed', `${why(error)} · old install kept at ${previous} (${why(restore)})`), kept: previous };
        }
      }
      return result('move-failed', why(error));
    }
    for (const name of readdirSync(root)) {
      if (name !== lock.version && !name.startsWith('.') && markerOf(join(root, name))) rmSync(join(root, name), { recursive: true, force: true });
    }
    return result('ok', undefined, true);
  } finally {
    // One rule: the stage is deleted unless it holds the old install of a swap that did not complete.
    if (swapped || !existsSync(previous)) rmSync(stage, { recursive: true, force: true });
  }
}

// ── live Windows deps ─────────────────────────────────────────────────────────────────────────────────────────────────

type Run = (file: string, args: string[], opts: import('node:child_process').SpawnSyncOptionsWithStringEncoding) =>
  { status: number | null; stdout?: string; stderr?: string; error?: Error };

const psQuote = (s: string) => `'${s.replace(/['‘’‚‛]/g, '$&$&')}'`;
const encoded = (script: string) => Buffer.from(script, 'utf16le').toString('base64');

/** One Windows PowerShell 5.1 bootstrap child through the shared door (full path · -NoProfile · PSModulePath cleared). */
function legacyChild(env: Env, run: Run, script: string, timeout: number) {
  const file = legacyPowerShell(env);
  return spawnWindowsPowerShell((f: string, args: string[], childEnv: NodeJS.ProcessEnv) =>
    run(f, args, { encoding: 'utf8', timeout, windowsHide: true, env: childEnv }),
  ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(script)], env, file) as ReturnType<Run>;
}

export function pwshSignatureScript(files: readonly string[]): string {
  return "$ErrorActionPreference = 'Stop'; $r = foreach ($p in @(" + files.map(psQuote).join(', ') + ')) { '
    + '$s = Get-AuthenticodeSignature -LiteralPath $p; [pscustomobject]@{ status = [string]$s.Status; '
    + "subject = $(if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { '' }) } }; "
    + 'ConvertTo-Json -Compress -InputObject @($r)';
}

export function parsePwshSignatures(stdout: string, count: number): PwshSignature[] | null {
  try {
    const rows = JSON.parse(stdout.trim()) as unknown;
    const list = Array.isArray(rows) ? rows : [rows];
    if (list.length !== count) return null;
    return list.map(r => ({ status: isRecord(r) && typeof r.status === 'string' ? r.status : '', subject: isRecord(r) && typeof r.subject === 'string' ? r.subject : '' }));
  } catch { return null; }
}

export const PWSH_BASELINE_SCRIPT = "$v = $PSVersionTable.PSVersion; $n = (Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full' -ErrorAction SilentlyContinue).Release; "
  + "Write-Output ('{0}.{1}|{2}' -f $v.Major, $v.Minor, [int]$n)";

export function parsePwshBaseline(stdout: string, lock: PwshRuntimeLock): PwshRuntimeBaseline {
  const m = /^(\d+)\.(\d+)\|(\d+)\s*$/.exec(stdout.trim());
  if (!m) return { ok: false, missing: `Windows PowerShell ${lock.baseline.powershell} did not answer` };
  const [maj, min] = lock.baseline.powershell.split('.').map(Number) as [number, number];
  if (Number(m[1]) < maj || (Number(m[1]) === maj && Number(m[2]) < min)) return { ok: false, missing: `Windows PowerShell ${m[1]}.${m[2]} < ${lock.baseline.powershell}` };
  if (Number(m[3]) < lock.baseline.dotnetRelease) return { ok: false, missing: `.NET Framework release ${m[3]} < ${lock.baseline.dotnetRelease} (4.8)` };
  return { ok: true };
}

/** Real Windows: curl.exe / tar.exe by full System32 path · 5.1 child for baseline and Authenticode. */
/** The 5.1 ⊕ .NET Framework 4.8 floor on this Windows, read through the 5.1 child (no child when 5.1 is absent). */
export function livePwshBaseline(env: Env = process.env, run: Run = spawnSync as unknown as Run, lock = pwshRuntimeLock(),
  exists: (path: string) => boolean = existsSync): PwshRuntimeBaseline {
  if (!exists(legacyPowerShell(env))) return { ok: false, missing: `Windows PowerShell ${lock.baseline.powershell} not found` };
  const r = legacyChild(env, run, PWSH_BASELINE_SCRIPT, 30_000);
  return parsePwshBaseline(r?.status === 0 ? r.stdout ?? '' : '', lock);
}

function liveSignatures(env: Env, run: Run): PwshRuntimeDeps['signatures'] {
  return files => {
    const r = legacyChild(env, run, pwshSignatureScript(files), bundlePolicy.signature_timeout_ms);
    return r?.status === 0 ? parsePwshSignatures(r.stdout ?? '', files.length) : null;
  };
}

/** doctor on this Windows: folder state ⊕ floor (live 5.1 child) ⊕ a row even without LOCALAPPDATA. */
export function livePwshRuntimeDoctor(env: Env = process.env, run: Run = spawnSync as unknown as Run,
  opts: { exists?: (path: string) => boolean; root?: string; lock?: PwshRuntimeLock } = {}): PwshRuntimeInspection {
  const lock = opts.lock ?? pwshRuntimeLock();
  return pwshRuntimeDoctor(env, { lock, signatures: liveSignatures(env, run), ...(opts.root ? { root: opts.root } : {}), baseline: () => livePwshBaseline(env, run, lock, opts.exists) });
}

export function livePwshRuntimeDeps(env: Env = process.env, run: Run = spawnSync as unknown as Run): PwshRuntimeDeps | null {
  const lock = pwshRuntimeLock();
  const root = pwshRuntimeRoot(env, lock);
  if (!root) return null;
  const sys = win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32');
  return {
    root, arch: pwshRuntimeArch(env), lock,
    baseline: () => livePwshBaseline(env, run, lock),
    download(url, file) {
      const r = run(win32.join(sys, 'curl.exe'), ['-fsSL', '--proto', '=https', '--retry', '2', '-o', file, url], { encoding: 'utf8', timeout: 900_000, windowsHide: true });
      return r.status === 0;
    },
    extract(zip, dir) {
      const place = tarPlace(zip, dir);
      try { return run(win32.join(sys, 'tar.exe'), ['-xf', place.archive], { cwd: place.cwd, encoding: 'utf8', timeout: 600_000, windowsHide: true }).status === 0; }
      finally { place.done(); }
    },
    signatures: liveSignatures(env, run),
  };
}
