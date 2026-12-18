// WIN-DOTNET-INSTALL-VERIFY — the judge over Elanous.Win.Verify facts (apps/desktop/native/windows/Elanous.Win.Verify).
// The C# assembly only reports (WinVerifyTrust status · signer · timestamp · Uninstall rows · folder manifest); every verdict is
// made here so a doctor row, the real-machine runner and the signing build read the same rules. The PowerShell child is the
// shared one (spawnWindowsPowerShell · src/platform/win-powershell-child.cjs) and the module is imported by its full path —
// never through PSModulePath. Honest by construction: anything that is not exactly one well-formed line from the module is FAIL.
import { createHash } from 'node:crypto';
import { spawnWindowsPowerShell } from './win-powershell-child.cjs';

type Env = Readonly<Record<string, string | undefined>>;
export type InstallVerifyRun = (file: string, args: string[], env: NodeJS.ProcessEnv) => string;
export type InstallVerifyInput = {
  /** Full Windows path of apps/desktop/build/verify-windows-installer.ps1 (or its packaged copy). */
  script: string;
  /** Full Windows path of Elanous.Win.Verify.psd1. */
  module: string;
  installer: string;
  publisher: string;
  /** Product name for the Uninstall rows (electron-builder writes «<productName> <version>»). */
  displayName?: string;
  installFolder?: string;
  /** Test universe only: the module itself also requires NODE_ENV=test before it loads an unsigned DLL. */
  allowUnsignedDev?: boolean;
};
export type InstallVerifyExpect = { version?: string; manifestDigest?: string };
export type InstallVerdict = { ok: boolean; reasons: string[] };
type PowerShellOptions = Parameters<typeof spawnWindowsPowerShell>[4];

const MODULE_FILE = /\\Elanous\.Win\.Verify\.psd1$/;
/**
 * One full-path rule for every path handed to the child, shared verbatim with verify-windows-installer.ps1 (`-cnotmatch` —
 * the scene reads the script and pins the two equal). Allowed: drive-absolute `X:\…` or a complete UNC `\\server\share\…`.
 * Refused before PowerShell starts: drive-relative `\dir\…` and `X:dir`, relative paths, device/long-path prefixes `\\?\` ·
 * `\\.\`, forward slashes, `.`/`..` segments and the characters Windows forbids in names.
 */
export const WIN_FULL_PATH_SOURCE = String.raw`^(?![\s\S]*\\\.{1,2}(?:\\|$))(?:[A-Za-z]:\\|\\\\[^\\/?.:*"<>|][^\\/?:*"<>|]*\\[^\\/?:*"<>|]+\\)[^/?:*"<>|]*$`;
const WIN_FULL_PATH = new RegExp(WIN_FULL_PATH_SOURCE);
export const isWindowsFullPath = (path: string) => WIN_FULL_PATH.test(path);
const SHA256 = /^[a-f0-9]{64}$/i;
// The status words Elanous.Win.Verify/Authenticode.cs StatusOf writes (plus «missing» for an absent file).
const STATUS_WORDS = new Set(['valid', 'not-signed', 'hash-mismatch', 'untrusted', 'distrusted', 'expired', 'revoked', 'revocation-offline', 'error', 'missing']);

/** argv for the shared PowerShell child — RemoteSigned keeps signature checks (WINDOWS-AUTOMATION §4); paths stay whole. */
export function installVerifyArgs(input: InstallVerifyInput): string[] {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', input.script,
    '-Installer', input.installer, '-Publisher', input.publisher, '-VerifyModule', input.module];
  if (input.displayName) args.push('-DisplayName', input.displayName);
  if (input.installFolder) args.push('-InstallFolder', input.installFolder);
  if (input.allowUnsignedDev) args.push('-AllowUnsignedDev');
  return args;
}

/** Runs the module through the shared child and judges its line. A child that throws or prints nothing is FAIL, never skipped. */
export function runInstallVerify(run: InstallVerifyRun, input: InstallVerifyInput, expect: InstallVerifyExpect = {},
  parent: Env = process.env, options?: PowerShellOptions): InstallVerdict {
  const paths = { module: input.module, script: input.script, installer: input.installer, installFolder: input.installFolder };
  const refused = Object.entries(paths).filter(([, path]) => path !== undefined && !isWindowsFullPath(path)).map(([name]) => 'path-not-full:' + name);
  if (!MODULE_FILE.test(input.module) && !refused.includes('path-not-full:module')) refused.unshift('path-not-full:module');
  if (refused.length) return { ok: false, reasons: refused };
  let raw: string;
  try {
    raw = String(spawnWindowsPowerShell(run, installVerifyArgs(input), parent, undefined, options));
  } catch {
    // PowerShell errors may carry user paths: only the fact that it failed crosses this line.
    return { ok: false, reasons: ['spawn-failed'] };
  }
  return judgeInstallVerify(raw, input.publisher, expect, { uninstall: !!input.displayName, manifest: !!input.installFolder });
}

type Want = { uninstall: boolean; manifest: boolean };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** digest = SHA256 over «path\tsha256\tsize\n» of the sorted entries — the same lines FolderManifest.Digest hashes. */
export function manifestDigest(entries: readonly { path: string; sha256: string; size: number }[]): string {
  return createHash('sha256').update(entries.map(e => `${e.path}\t${e.sha256}\t${e.size}\n`).join(''), 'utf8').digest('hex');
}

export function judgeInstallVerify(raw: string, publisher: string, expect: InstallVerifyExpect, want: Want): InstallVerdict {
  // Exactly one JSON object line: strip ONE final line ending (\r\n or \n), then no CR/LF may remain anywhere and the rest must be
  // a whole {…} — checked by explicit string tests, not a `$` anchor, so nothing after the object can slip through.
  if (!raw) return { ok: false, reasons: ['empty'] };
  const line = raw.endsWith('\r\n') ? raw.slice(0, -2) : raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  if (line.includes('\n') || line.includes('\r')) return { ok: false, reasons: ['not-one-line'] };
  if (!line.startsWith('{') || !line.endsWith('}')) return { ok: false, reasons: ['parse-failed'] };
  let facts: unknown;
  try { facts = JSON.parse(line); } catch { return { ok: false, reasons: ['parse-failed'] }; }
  if (!isObject(facts) || facts.engine !== 'Elanous.Win.Verify') return { ok: false, reasons: ['engine-missing'] };
  const reasons: string[] = [];
  const auth = facts.authenticode;
  if (!isObject(auth) || auth.kind !== 'authenticode' || typeof auth.status !== 'string' || !STATUS_WORDS.has(auth.status)) {
    reasons.push('authenticode-malformed');
  } else {
    if (auth.status !== 'valid') reasons.push('signature:' + auth.status);
    else if (auth.signer !== publisher) reasons.push('publisher-mismatch');
    if (auth.timestamped !== true) reasons.push('not-timestamped');
    // The script's legacy field must agree with the module — a «valid» summary over a failing module line is forged.
    const summary = auth.status !== 'valid' ? auth.status : auth.signer !== publisher ? 'publisher-mismatch' : 'valid';
    if (facts.signature !== summary || facts.timestamped !== auth.timestamped) reasons.push('summary-inconsistent');
  }
  if (typeof facts.sha256 !== 'string' || !SHA256.test(facts.sha256)) reasons.push('sha256-invalid');
  if (want.uninstall) reasons.push(...judgeUninstall(facts.uninstall, expect));
  if (want.manifest) reasons.push(...judgeManifest(facts.manifest, expect));
  return { ok: reasons.length === 0, reasons };
}

function judgeUninstall(value: unknown, expect: InstallVerifyExpect): string[] {
  if (!isObject(value) || value.kind !== 'uninstall' || !Array.isArray(value.entries) || !value.entries.every(isObject)) return ['uninstall-malformed'];
  const entries = value.entries as Record<string, unknown>[];
  if (!entries.length) return ['uninstall-missing'];
  // Rows are kept per registry view (HKCU · HKLM 64 · HKLM 32): a row without its view cannot be told apart from another view's.
  if (!entries.every(e => (e.hive === 'HKCU' && e.view === 'default') || (e.hive === 'HKLM' && (e.view === '64' || e.view === '32')))) return ['uninstall-malformed'];
  if (expect.version && !entries.some(e => e.displayVersion === expect.version)) return ['uninstall-version'];
  return entries.flatMap(installLocationAgrees);
}

/** DisplayIcon is `$INSTDIR\Elanous.exe,0` (or `uninstallerIcon.ico`). Its folder must be InstallLocation. */
function installLocationAgrees(entry: Record<string, unknown>): string[] {
  const location = entry.installLocation;
  const icon = entry.displayIcon;
  if (typeof location !== 'string' || location.trim() === '') return ['install-location-empty'];
  // A row the collector built before DisplayIcon was reported has no icon to compare. A present but blank icon is a fact.
  if (icon === undefined) return [];
  if (typeof icon !== 'string' || icon.trim() === '') return ['display-icon-empty'];
  const folder = iconFolder(icon);
  if (!folder) return ['display-icon-malformed'];
  if (winPathKey(folder) !== winPathKey(location)) return ['install-location-mismatch'];
  return [];
}

/** Directory of a DisplayIcon value: drop the `,N` icon index, then the last path segment. */
function iconFolder(displayIcon: string): string | null {
  const file = displayIcon.replace(/,\d+$/, '');
  const slash = Math.max(file.lastIndexOf('\\'), file.lastIndexOf('/'));
  if (slash <= 0) return null;
  return file.slice(0, slash).replace(/[\\/]+$/, '');
}

function winPathKey(path: string): string {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function judgeManifest(value: unknown, expect: InstallVerifyExpect): string[] {
  if (!isObject(value) || value.kind !== 'manifest') return ['manifest-malformed'];
  if (value.status !== 'ok') return ['manifest:' + String(value.status)];
  const entries = value.entries;
  if (!Array.isArray(entries) || !entries.every(e => isObject(e) && typeof e.path === 'string' && typeof e.sha256 === 'string' &&
      SHA256.test(e.sha256) && Number.isSafeInteger(e.size) && (e.size as number) >= 0)) return ['manifest-malformed'];
  const rows = entries as { path: string; sha256: string; size: number }[];
  const reasons: string[] = [];
  if (value.reparsePoints !== 0) reasons.push('manifest-reparse');
  // Recompute: sorted ordinal paths, count and digest must all come from the listed entries.
  const sorted = rows.every((e, i) => i === 0 || rows[i - 1]!.path < e.path);
  if (!sorted || value.files !== rows.length || value.digest !== manifestDigest(rows)) reasons.push('manifest-forged');
  else if (expect.manifestDigest && value.digest !== expect.manifestDigest) reasons.push('manifest-mismatch');
  return reasons;
}
