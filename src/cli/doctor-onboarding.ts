// WIN-ONBOARD-DOCTOR-NATIVE-WSL (OP 12-10) — `eln doctor --onboarding` (alias `--classroom`): one run that judges whether this
// machine can use its AI tools now, on the side it runs on (Windows native · WSL · macOS · Linux), and fixes what a command can.
// 🔗 graphs/policies/onboarding-tools.yaml (the tool list is data — adding a tool needs no code)
//
// Rows:
//   env   — os · WSL (from Windows: distros via `wsl.exe -l -v` · from WSL: this distro) · PATH holds the install dirs · proxy
//   tools — per tool on this side: installed (command on PATH or a known path) · on PATH · version · signed in (a credential file
//           exists — presence only, never read) · fix (a command `--fix --yes` runs) · human (one line a person does) · notes
// Pure: every probe is injected (tests and the desktop pass their own); `liveOnboardingDeps()` is the real machine.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { SHELL_PATH_AT_START } from '../shell-path.js';
import { addLaterLine, wslPrecheck, type WslPrecheck } from './onboarding-wsl.js';

export type OnboardingSide = 'native' | 'wsl';
export type OnboardingStatus = 'ok' | 'fixable' | 'human' | 'missing' | 'info';
type PlatformKey = 'win32' | 'darwin' | 'linux';

export interface OnboardingToolSpec {
  id: string;
  label: string;
  platforms: PlatformKey[];
  command?: string;
  versionArgs?: string[];
  paths?: Partial<Record<PlatformKey | 'posix', string[]>>;
  signedInFiles?: Partial<Record<PlatformKey | 'posix', string[]>>;
  install?: Partial<Record<PlatformKey | 'posix', string>>;
  /** Used when the install line's installer (winget) is missing, and chained after it with `||` when it is present. */
  installFallback?: Partial<Record<PlatformKey | 'posix', string>>;
  /** Nice to have, never blocking: not counted as a to-do (PowerShell 7 — 5.1 keeps working). */
  optional?: boolean;
  signIn?: string;
  human?: string;
  /** Where a person downloads it when the install line cannot run (e.g. no winget on this Windows). */
  download?: string;
  /** Desktop update feed pointer — the download link comes from it (graphs/policies/onboarding-tools.yaml `feed`). */
  feed?: { pointer: string; channel: string };
  /** A list applies on every platform · a map (`win32`/`darwin`/`linux`/`posix`) applies only there (12-10 minih: Windows notes showed on macOS). */
  notes?: string[] | Partial<Record<PlatformKey | 'posix', string[]>>;
}
export interface OnboardingPolicy { tools: OnboardingToolSpec[]; pathDirs: string[] }

export interface OnboardingEnvRow {
  id: string; status: OnboardingStatus; value: string; fix?: string; human?: string;
  /** The fix needs a Windows administrator — it runs with every other such line in ONE elevated run (ONBOARD-ELEVATE-ONCE). */
  admin?: boolean;
  /** WSL row: the preconditions, read-only (ONBOARD-WSL-PRECHECK-ADD-LATER) — the screens draw the checklist from it. */
  precheck?: WslPrecheck;
  /** A PATH fix: the directories its line adds (MAC-ONBOARD-FIX-CONVERGE — once the line ran they count as on PATH). */
  pathDirs?: string[];
}
export interface OnboardingToolRow {
  tool: string; label: string; side: OnboardingSide;
  installed: boolean; onPath: boolean | null; path: string | null; version: string | null; signedIn: boolean | null;
  status: OnboardingStatus; fix?: string; human?: string; notes?: string[];
  /** Not counted as a to-do (policy `optional`). */
  optional?: boolean;
  /** A PATH fix: the directory its line adds (MAC-ONBOARD-FIX-CONVERGE). */
  pathDirs?: string[];
  /** The same tool on the other side (Windows native ↔ WSL) when both report a version and they differ. */
  versionSkew?: { otherSide: OnboardingSide; otherVersion: string; older: OnboardingSide; align?: string };
}
export interface OnboardingReport { side: OnboardingSide; platform: PlatformKey; env: OnboardingEnvRow[]; tools: OnboardingToolRow[]; todo: number }

export interface OnboardingDeps {
  platform: PlatformKey;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  exists: (path: string) => boolean;
  /** `{ code, stdout }` of a short command (timeout inside) — null when it could not start. */
  run: (cmd: string, args: string[]) => { code: number; stdout: string } | null;
  /** /proc/version (Linux) — WSL kernels say «microsoft». */
  procVersion?: () => string | null;
  /** Directories a PATH fix line already added in this run — the person's next terminal has them (MAC-ONBOARD-FIX-CONVERGE). */
  pathAdded?: string[];
}

const POLICY_PATH = join(import.meta.dir, '../../graphs/policies/onboarding-tools.yaml');

export function loadOnboardingPolicy(text = readFileSync(POLICY_PATH, 'utf8')): OnboardingPolicy {
  const doc = (parseYaml(text) ?? {}) as { tools?: unknown; path_dirs?: { posix?: unknown } };
  if (!Array.isArray(doc.tools)) throw new Error('onboarding-tools.yaml: tools must be a list');
  const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const map = <T>(v: unknown, f: (x: unknown) => T | undefined): Partial<Record<PlatformKey | 'posix', T>> => {
    const outMap: Partial<Record<PlatformKey | 'posix', T>> = {};
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { const y = f(x); if (y !== undefined) outMap[k as PlatformKey | 'posix'] = y; }
    return outMap;
  };
  const tools = doc.tools.map((raw, i): OnboardingToolSpec => {
    const t = (raw ?? {}) as Record<string, unknown>;
    if (typeof t.id !== 'string' || !t.id) throw new Error(`onboarding-tools.yaml: tools[${i}].id missing`);
    return {
      id: t.id, label: typeof t.label === 'string' ? t.label : t.id,
      platforms: strs(t.platforms).filter((p): p is PlatformKey => p === 'win32' || p === 'darwin' || p === 'linux'),
      ...(typeof t.command === 'string' ? { command: t.command } : {}),
      ...(Array.isArray(t.version_args) ? { versionArgs: strs(t.version_args) } : {}),
      paths: map(t.paths, strs), signedInFiles: map(t.signed_in_files, strs),
      install: map(t.install, (x) => (typeof x === 'string' ? x : undefined)),
      installFallback: map(t.install_fallback, (x) => (typeof x === 'string' ? x : undefined)),
      ...(t.optional === true ? { optional: true } : {}),
      ...(typeof t.sign_in === 'string' ? { signIn: t.sign_in } : {}),
      ...(typeof t.human === 'string' ? { human: t.human } : {}),
      ...(typeof t.download === 'string' ? { download: t.download } : {}),
      ...(t.feed && typeof (t.feed as { pointer?: unknown }).pointer === 'string'
        ? { feed: { pointer: (t.feed as { pointer: string }).pointer, channel: typeof (t.feed as { channel?: unknown }).channel === 'string' ? (t.feed as { channel: string }).channel : 'stable' } } : {}),
      ...(Array.isArray(t.notes) ? { notes: strs(t.notes) } : t.notes && typeof t.notes === 'object' ? { notes: map(t.notes, strs) } : {}),
    };
  });
  return { tools, pathDirs: strs(doc.path_dirs?.posix) };
}

/** `~` → home · `%NAME%` → env (Windows) · unknown variable → null (the path is skipped, never guessed). */
export function expandPath(p: string, deps: Pick<OnboardingDeps, 'home' | 'env'>): string | null {
  let unknown = false;
  const out = p.replace(/^~(?=$|[\\/])/, deps.home).replace(/%([A-Za-z0-9_]+)%/g, (_m, name: string) => {
    const v = deps.env[name] ?? deps.env[name.toUpperCase()];
    if (!v) { unknown = true; return ''; }
    return v;
  });
  return unknown ? null : out;
}

function sideOf(deps: OnboardingDeps): OnboardingSide {
  return deps.platform === 'linux' && /microsoft/i.test(deps.procVersion?.() ?? '') ? 'wsl' : 'native';
}
const pick = <T>(m: Partial<Record<PlatformKey | 'posix', T>> | undefined, platform: PlatformKey): T | undefined =>
  m?.[platform] ?? (platform === 'win32' ? undefined : m?.posix);
/** `wsl.exe -l -v` prints UTF-16LE — NULs between characters when read as UTF-8. */
export const decodeWslText = (s: string): string => s.replace(/\u0000/g, '').replace(/^﻿/, '');

/** Distro names from `wsl.exe -l -v` (header and the default marker dropped). */
export function parseWslList(text: string): { name: string; state: string; version: string }[] {
  return decodeWslText(text).split(/\r?\n/).slice(1).map((l) => l.replace(/^\s*\*?\s*/, '').trim()).filter(Boolean)
    .map((l) => l.split(/\s+/)).filter((c) => c.length >= 3).map((c) => ({ name: c[0]!, state: c[1]!, version: c[2]! }));
}

function brewOk(deps: OnboardingDeps): boolean {
  const r = deps.run('sh', ['-c', 'command -v brew']);
  return !!r && r.code === 0;
}

function wingetOk(deps: OnboardingDeps): boolean {
  const r = deps.run('where', ['winget']);
  return !!r && r.code === 0;
}

/** The startup file the person's login shell reads — macOS zsh never reads ~/.profile (12-10 minih clean user: the fix line landed
 *  in a file no terminal opened). zsh → ~/.zshrc (the elanous installer's file too) · bash on macOS → ~/.bash_profile · otherwise ~/.profile. */
export function shellProfile(deps: Pick<OnboardingDeps, 'platform' | 'env'>): string {
  const sh = (deps.env.SHELL ?? '').split('/').pop() ?? '';
  if (sh === 'zsh' || (!sh && deps.platform === 'darwin')) return '~/.zshrc';
  if (sh === 'bash' && deps.platform === 'darwin') return '~/.bash_profile';
  return '~/.profile';
}
/** The startup files a PATH line goes into. zsh: ~/.zshenv too — every zsh reads it, also the non-interactive ones (ssh commands ·
 *  mission children · `zsh -lc`), which never read ~/.zshrc (12-10 minih clean user: after the fix `claude` stayed off PATH there;
 *  the elanous installer writes both). */
export function shellProfiles(deps: Pick<OnboardingDeps, 'platform' | 'env'>): string[] {
  const main = shellProfile(deps);
  return main === '~/.zshrc' ? ['~/.zshenv', '~/.zshrc'] : [main];
}
/** One line per file, idempotent (a second `--fix` does not append the same export again). */
const pathFixLine = (dir: string, deps: Pick<OnboardingDeps, 'platform' | 'env'>): string => {
  const exp = `export PATH="${dir}:$PATH"`;
  return shellProfiles(deps).map((f) => `{ grep -qsF '${exp}' ${f} || echo '${exp}' >> ${f}; }`).join(' && ');
};

function onPathDirs(deps: OnboardingDeps): string[] {
  const raw = deps.env.PATH ?? deps.env.Path ?? '';
  return [...raw.split(deps.platform === 'win32' ? ';' : delimiter).filter(Boolean), ...(deps.pathAdded ?? [])];
}

function envRows(deps: OnboardingDeps, side: OnboardingSide, policy: OnboardingPolicy): OnboardingEnvRow[] {
  const rows: OnboardingEnvRow[] = [];
  if (deps.platform === 'win32') {
    const ver = deps.run('cmd', ['/c', 'ver']);
    rows.push({ id: 'os', status: 'info', value: ver?.stdout.trim() || 'Windows (version unread)' });
    const wsl = deps.run('wsl.exe', ['-l', '-v']);
    const distros = wsl && wsl.code === 0 ? parseWslList(wsl.stdout) : [];
    if (!wsl || wsl.code !== 0) {
      // WSL is part of the default onboarding (대표 12-10 21:1x) — but only when this PC can take it now; otherwise it is added later
      const precheck = wslPrecheck(deps.run, deps.env);
      rows.push(precheck.ok
        ? { id: 'wsl', status: 'fixable', value: 'WSL is not installed', fix: 'wsl --install --no-distribution', admin: true, precheck,
          human: 'one Windows approval turns it on (with every other step that needs one) · a restart resumes setup at the next sign-in' }
        : { id: 'wsl', status: 'info', value: addLaterLine(precheck), precheck,
          human: precheck.items.filter((i) => i.ok === false).map((i) => i.how).filter(Boolean).join(' · ') });
    }
    else if (!distros.length) rows.push({ id: 'wsl', status: 'fixable', value: 'WSL is on but has no Linux distribution', fix: 'wsl --install -d Ubuntu --no-launch' });
    else {
      // `wsl --install` sets WSL 2 as the default; an older setup may still default to WSL 1 (new distributions would land on WSL 1)
      const st = deps.run('wsl.exe', ['--status']);
      const v1 = !!st && /default version:\s*1\b/i.test(decodeWslText(st.stdout));
      rows.push(v1
        ? { id: 'wsl', status: 'fixable', value: `${distros.map((d) => `${d.name} (WSL${d.version})`).join(', ')} · default version is WSL 1`, fix: 'wsl --set-default-version 2' }
        : { id: 'wsl', status: 'ok', value: distros.map((d) => `${d.name} (WSL${d.version} · ${d.state})`).join(', '), human: 'the WSL side is checked by `wsl -e eln doctor --onboarding` inside the distribution' });
    }
    // Azure/LTSC/fresh images can lack winget (App Installer) — then winget install lines become a download step (toolRow).
    rows.push(wingetOk(deps) ? { id: 'winget', status: 'ok', value: 'winget available' }
      : { id: 'winget', status: 'human', value: 'winget is not available (App Installer missing)', human: 'install «App Installer» from the Microsoft Store, or use the download links below' });
  } else {
    rows.push({ id: 'os', status: 'info', value: side === 'wsl' ? `WSL · ${(deps.procVersion?.() ?? '').split(' ').slice(0, 3).join(' ')}` : deps.platform });
  }
  if (deps.platform === 'darwin') {
    // MAC-ONBOARD-DOCTOR-TOOLS: Homebrew carries the cask install lines — without it those rows become download steps (toolRow).
    rows.push(brewOk(deps) ? { id: 'brew', status: 'ok', value: 'Homebrew available' }
      : { id: 'brew', status: 'human', value: 'Homebrew is not installed', human: 'install Homebrew from https://brew.sh, or use the download links below' });
  }
  if (deps.platform !== 'win32') {
    const dirs = onPathDirs(deps);
    const missing = policy.pathDirs.map((d) => expandPath(d, deps)).filter((d): d is string => !!d && deps.exists(d) && !dirs.includes(d));
    rows.push(missing.length
      ? { id: 'path', status: 'fixable', value: `install directories off PATH: ${missing.join(', ')}`, fix: missing.map((d) => pathFixLine(d, deps)).join(' && '), human: 'open a new terminal after the fix', pathDirs: missing }
      : { id: 'path', status: 'ok', value: 'install directories are on PATH' });
  }
  const proxy = deps.env.HTTPS_PROXY ?? deps.env.https_proxy;
  rows.push({ id: 'proxy', status: 'info', value: proxy ? 'HTTPS proxy set (tools inherit it)' : 'no HTTPS proxy' });
  return rows;
}

/** The download step for a desktop app from its update feed pointer (fetched with curl — present on Windows 10+, macOS, Linux).
 *  A platform build on the channel → its link · none / test-only / unreadable → the row says exactly that. */
export function feedDownloadLine(feed: { pointer: string; channel: string }, platform: PlatformKey, deps: Pick<OnboardingDeps, 'run'>): string {
  const r = deps.run(platform === 'win32' ? 'curl.exe' : 'curl', ['-fsSL', '-m', '10', feed.pointer]);
  if (!r || r.code !== 0) return `the update feed could not be read (${feed.pointer}) — ask the session host for the installer`;
  let doc: { test_only?: unknown; published_at?: unknown; channels?: Record<string, Record<string, unknown>> };
  try { doc = JSON.parse(r.stdout) as typeof doc; } catch { return `the update feed is not valid JSON (${feed.pointer}) — ask the session host for the installer`; }
  const ch = doc.channels?.[feed.channel];
  const keys = platform === 'win32' ? ['win32', 'windows', 'win'] : platform === 'darwin' ? ['darwin', 'mac', 'macos'] : ['linux'];
  for (const k of keys) {
    const entry = ch?.[k] as { url?: unknown } | string | undefined;
    const url = typeof entry === 'string' ? entry : typeof entry?.url === 'string' ? entry.url : null;
    if (url && /^https:\/\//.test(url)) return `download and install: ${url}`;
  }
  const why = doc.test_only === true ? 'the feed pointer is a test pointer' : !ch ? `no «${feed.channel}» channel in the feed` : `no ${platform} build on the «${feed.channel}» channel`;
  return `no published ${platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : 'Linux'} build yet (${why}${typeof doc.published_at === 'string' ? ` · ${doc.published_at}` : ''}) — ask the session host for the installer`;
}

/** Status of an installed row once PATH is settled (sign-in decides). */
function pathlessStatus(signedIn: boolean | null, t: OnboardingToolSpec): { status: OnboardingStatus; human?: string } {
  return signedIn === false ? { status: 'human', human: t.signIn ?? t.human ?? 'sign in once' } : { status: 'ok' };
}

function toolRow(t: OnboardingToolSpec, deps: OnboardingDeps, side: OnboardingSide): OnboardingToolRow {
  const p = deps.platform;
  const which = t.command ? deps.run(p === 'win32' ? 'where' : 'sh', p === 'win32' ? [t.command] : ['-c', `command -v ${t.command}`]) : null;
  const onPathAt = which && which.code === 0 ? which.stdout.split(/\r?\n/)[0]!.trim() || null : null;
  const known = (pick(t.paths, p) ?? []).map((x) => expandPath(x, deps)).find((x): x is string => !!x && deps.exists(x)) ?? null;
  const path = onPathAt ?? known;
  const installed = !!path;
  // a known path whose directory a PATH fix already added in this run counts as on PATH (MAC-ONBOARD-FIX-CONVERGE)
  const addedDir = !onPathAt && known && p !== 'win32' && (deps.pathAdded ?? []).includes(known.replace(/\/[^/]+$/, ''));
  const onPath = t.command ? !!onPathAt || !!addedDir : null;
  let version: string | null = null;
  if (installed && t.command && t.versionArgs) {
    // a .cmd/.bat shim cannot be spawned without a shell on Windows — run it through cmd
    const v = /\.(cmd|bat)$/i.test(path!) ? deps.run('cmd', ['/d', '/c', path!, ...t.versionArgs]) : deps.run(path!, t.versionArgs);
    version = v && v.code === 0 ? v.stdout.split(/\r?\n/)[0]!.trim() || null : null;
  }
  const creds = (pick(t.signedInFiles, p) ?? []).map((x) => expandPath(x, deps)).filter((x): x is string => !!x);
  const signedIn = creds.length ? creds.some((c) => deps.exists(c)) : null;
  const install = pick(t.install, p);
  const notes = Array.isArray(t.notes) ? t.notes : pick(t.notes, p);
  const base = { tool: t.id, label: t.label, side, installed, onPath, path, version, signedIn, ...(notes?.length ? { notes } : {}), ...(t.optional ? { optional: true } : {}) };
  const fallback = pick(t.installFallback, p);
  if (!installed && install && fallback && /^winget\s/.test(install))
    return { ...base, status: 'fixable', fix: wingetOk(deps) ? `${install} || ${fallback}` : fallback, ...(t.human ? { human: t.human } : {}) };
  if (!installed && install && /^brew\s/.test(install) && !brewOk(deps))
    return { ...base, status: 'human', human: [t.download ? `download and install: ${t.download}` : 'install it by hand (Homebrew is not installed)', t.human].filter(Boolean).join(' · ') };
  if (!installed && install && /^winget\s/.test(install) && !wingetOk(deps))
    return { ...base, status: 'human', human: [t.download ? `download and install: ${t.download}` : 'install it by hand (winget is not available)', t.human].filter(Boolean).join(' · ') };
  if (!installed && !install && t.feed) return { ...base, status: 'human', human: [feedDownloadLine(t.feed, p, deps), t.human].filter(Boolean).join(' · ') };
  // no install line but a person step (download page · human line) → «✗ you», like every other person row (12-10 minih: Antigravity app)
  if (!installed && !install && (t.download || t.human))
    return { ...base, status: 'human', human: [t.download && !(t.human ?? '').includes(t.download.replace(/^https?:\/\//, '')) ? `download and install: ${t.download}` : '', t.human].filter(Boolean).join(' · ') };
  if (!installed) return { ...base, status: install ? 'fixable' : 'missing', ...(install ? { fix: install } : {}), ...(t.human ? { human: t.human } : {}) };
  if (onPath === false && p !== 'win32') {
    const dir = path!.replace(/\/[^/]+$/, '');
    return { ...base, status: 'fixable', fix: pathFixLine(dir, deps), human: 'open a new terminal after the fix', pathDirs: [dir] };
  }
  if (onPath === false && p === 'win32') {
    // 12-10 clean W10: Claude Code lands in %USERPROFILE%\.local\bin and its installer does not add it to PATH. A directory already in
    // the saved user PATH only needs a new terminal (this process holds the old PATH) — otherwise append it to the user PATH.
    const dir = path!.replace(/\\[^\\]+$/, '');
    const userPath = deps.run('powershell', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('Path','User')"]);
    const saved = (userPath?.stdout ?? '').split(';').map((x) => x.trim().replace(/\\$/, '').toLowerCase());
    if (saved.includes(dir.toLowerCase())) return { ...base, onPath: true, ...pathlessStatus(signedIn, t) };
    return { ...base, status: 'fixable',
      fix: `powershell -NoProfile -Command "[Environment]::SetEnvironmentVariable('Path', '${dir};' + [Environment]::GetEnvironmentVariable('Path','User'), 'User')"`,
      human: 'open a new terminal after the fix' };
  }
  if (signedIn === false) return { ...base, status: 'human', human: t.signIn ?? t.human ?? 'sign in once' };
  return { ...base, status: 'ok' };
}

/** x.y.z out of a version line («codex-cli 0.175.0» → [0,175,0]) — null when none. */
export function versionTriple(line: string | null): number[] | null {
  const m = line ? /(\d+)\.(\d+)\.(\d+)/.exec(line) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
const cmpTriple = (a: number[], b: number[]): number => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;

/** Windows native ↔ WSL: the same tool reporting two versions is a classroom trap (a fix applied on one side, a turn run on the
 *  other). Ask the other side for its version (interop: `wsl.exe` from Windows · `cmd.exe` from WSL); a difference becomes
 *  `versionSkew` + a note + an align line (the older side's install line, run across). 12-10: codex 0.175 native vs 0.156.1 in WSL. */
function withVersionSkew(row: OnboardingToolRow, t: OnboardingToolSpec, deps: OnboardingDeps, side: OnboardingSide): OnboardingToolRow {
  if (!row.version || !t.command || !t.versionArgs || !t.platforms.includes('win32') || !t.platforms.includes('linux')) return row;
  const ver = `${t.command} ${t.versionArgs.join(' ')}`;
  const other = side === 'wsl'
    ? deps.run('cmd.exe', ['/d', '/c', ver])
    : deps.run('wsl.exe', ['-e', 'bash', '-lc', `command -v ${t.command} >/dev/null && ${ver}`]);
  const otherVersion = other && other.code === 0 ? other.stdout.replace(/\u0000/g, '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null : null;
  const a = versionTriple(row.version); const b = versionTriple(otherVersion);
  if (!a || !b || cmpTriple(a, b) === 0) return row;
  const otherSide: OnboardingSide = side === 'wsl' ? 'native' : 'wsl';
  const older: OnboardingSide = cmpTriple(a, b) < 0 ? side : otherSide;
  const olderInstall = older === 'wsl' ? t.install?.linux ?? t.install?.posix : t.install?.win32;
  const align = !olderInstall ? undefined
    : older === side ? olderInstall
    : older === 'wsl' ? `wsl.exe -e bash -lc "${olderInstall.replace(/"/g, '\\"')}"` : `cmd.exe /d /c ${olderInstall}`;
  const note = `version differs: ${side} ${a.join('.')} · ${otherSide} ${b.join('.')} — the ${older} side is older${align ? '' : ' (update it there)'}`;
  return { ...row, versionSkew: { otherSide, otherVersion: b.join('.'), older, ...(align ? { align } : {}) }, notes: [...(row.notes ?? []), note],
    ...(row.status === 'ok' && align ? { status: 'fixable' as const, fix: align, human: 'open a new terminal on that side after the fix' } : {}) };
}

export function buildOnboardingReport(deps: OnboardingDeps, policy: OnboardingPolicy = loadOnboardingPolicy()): OnboardingReport {
  const side = sideOf(deps);
  const env = envRows(deps, side, policy);
  const wslRow = env.find((e) => e.id === 'wsl');
  const otherSide = side === 'wsl' || (deps.platform === 'win32' && wslRow?.status === 'ok');
  const tools = policy.tools.filter((t) => t.platforms.includes(deps.platform)).map((t) => {
    const row = toolRow(t, deps, side);
    return otherSide ? withVersionSkew(row, t, deps, side) : row;
  });
  const todo = [...env, ...tools].filter((r) => !('optional' in r && r.optional) && (r.status === 'fixable' || r.status === 'human' || r.status === 'missing')).length;
  return { side, platform: deps.platform, env, tools, todo };
}

const MARK: Record<OnboardingStatus, string> = { ok: '✓', fixable: '✗ fix', human: '✗ you', missing: '✗', info: '·' };
export function formatOnboardingReport(r: OnboardingReport): string[] {
  const lines = [`Onboarding check · ${r.platform} · ${r.side} side`];
  for (const e of r.env) lines.push(`  ${MARK[e.status]} ${e.id}: ${e.value}${e.fix ? ` — fix: ${e.fix}` : ''}${e.human ? ` — ${e.human}` : ''}`);
  for (const t of r.tools) {
    const facts = t.installed ? [t.version ?? 'installed', t.onPath === false ? 'off PATH' : '', t.signedIn === true ? 'signed in' : t.signedIn === false ? 'not signed in' : 'sign-in not checked'].filter(Boolean).join(' · ') : 'not installed';
    lines.push(`  ${MARK[t.status]} ${t.label}: ${facts}${t.fix ? ` — fix: ${t.fix}` : ''}${t.human ? ` — ${t.human}` : ''}`);
    for (const n of t.notes ?? []) if (t.status !== 'ok') lines.push(`      note: ${n}`);
  }
  lines.push(r.todo ? `To do: ${r.todo} · run \`eln doctor --onboarding --fix --yes\` for the fix lines · «you» lines need a person` : 'All set — every tool on this side is ready');
  return lines;
}

/** One progress event for the screens (desktop approval guide · installer page · `--events`). */
export type OnboardingEvent =
  | { t: 'step'; id: string; status: 'running' | 'done' | 'failed'; line?: string }
  | { t: 'approval'; status: 'waiting' | 'approved' | 'declined' | 'unavailable'; steps: string[]; reason?: string }
  | { t: 'restart'; resume: boolean };
/** The one elevated run: every admin line together, one approval. `approved` false = the person said No (nothing changed). */
export type AdminRunner = (lines: string[]) => { approved: boolean; codes: number[]; restartNeeded: boolean; reason?: string };

/** `--fix --yes`: user-level fix lines first (each once, through the platform shell), then every line that needs an administrator in
 *  ONE elevated run (ONBOARD-ELEVATE-ONCE) — without an admin runner (not Windows, or a remote session) those lines are reported, not
 *  run. Person-only rows are listed, never run. */
export function applyOnboardingFixes(r: OnboardingReport, run: (line: string) => { code: number; output: string },
  opts: { runAdmin?: AdminRunner; onEvent?: (e: OnboardingEvent) => void; adminUnavailable?: string; skip?: ReadonlySet<string> } = {}):
  { ran: { id: string; line: string; code: number; admin?: boolean }[]; approval?: 'approved' | 'declined' | 'unavailable'; restartNeeded?: boolean } {
  const ran: { id: string; line: string; code: number; admin?: boolean }[] = [];
  const seen = new Set<string>(opts.skip ?? []);
  const admin: { id: string; line: string }[] = [];
  const emit = opts.onEvent ?? (() => {});
  for (const row of [...r.env.map((e) => ({ id: e.id, fix: e.fix, admin: e.admin })), ...r.tools.map((t) => ({ id: t.tool, fix: t.fix, admin: false }))]) {
    if (!row.fix || seen.has(row.fix)) continue;
    seen.add(row.fix);
    if (row.admin) { admin.push({ id: row.id, line: row.fix }); continue; }
    emit({ t: 'step', id: row.id, status: 'running', line: row.fix });
    const res = run(row.fix);
    ran.push({ id: row.id, line: row.fix, code: res.code });
    emit({ t: 'step', id: row.id, status: res.code === 0 ? 'done' : 'failed' });
  }
  if (!admin.length) return { ran };
  const steps = admin.map((a) => a.id);
  if (!opts.runAdmin) {
    emit({ t: 'approval', status: 'unavailable', steps, reason: opts.adminUnavailable ?? 'no administrator runner here' });
    return { ran, approval: 'unavailable' };
  }
  emit({ t: 'approval', status: 'waiting', steps });
  const res = opts.runAdmin(admin.map((a) => a.line));
  if (!res.approved) { emit({ t: 'approval', status: 'declined', steps, ...(res.reason ? { reason: res.reason } : {}) }); return { ran, approval: 'declined' }; }
  emit({ t: 'approval', status: 'approved', steps });
  admin.forEach((a, i) => { ran.push({ id: a.id, line: a.line, code: res.codes[i] ?? 1, admin: true }); emit({ t: 'step', id: a.id, status: (res.codes[i] ?? 1) === 0 ? 'done' : 'failed' }); });
  if (res.restartNeeded) emit({ t: 'restart', resume: true });
  return { ran, approval: 'approved', restartNeeded: res.restartNeeded };
}

/** `--fix --yes` until nothing new to run (MAC-ONBOARD-FIX-CONVERGE · 12-10 minih clean user: installing Claude Code put it in
 *  ~/.local/bin off PATH — a new fix line the same run never ran, so the to-do went 4 → 5 and a second `--fix` was needed).
 *  Each pass re-checks; a fix line runs at most once; the administrator approval is asked at most once; a PATH line that ran
 *  counts its directories as on PATH for the re-check (the person's next terminal reads the startup file). */
export function settleOnboardingFixes(deps: OnboardingDeps, run: (line: string) => { code: number; output: string },
  opts: { runAdmin?: AdminRunner; onEvent?: (e: OnboardingEvent) => void; adminUnavailable?: string; maxPasses?: number; policy?: OnboardingPolicy } = {}):
  { report: OnboardingReport; ran: { id: string; line: string; code: number; admin?: boolean }[]; approval?: 'approved' | 'declined' | 'unavailable'; restartNeeded?: boolean; passes: number } {
  const { maxPasses = 3, policy = loadOnboardingPolicy(), ...applyOpts } = opts;
  const done = new Set<string>();
  const added: string[] = [];
  const ran: { id: string; line: string; code: number; admin?: boolean }[] = [];
  let approval: 'approved' | 'declined' | 'unavailable' | undefined;
  let restartNeeded: boolean | undefined;
  let report = buildOnboardingReport(deps, policy);
  let passes = 0;
  const rows = (r: OnboardingReport) => [...r.env, ...r.tools] as { fix?: string; pathDirs?: string[] }[];
  while (passes < maxPasses && rows(report).some((x) => x.fix && !done.has(x.fix))) {
    passes++;
    const pathDirsOf = new Map(rows(report).filter((x) => x.fix && x.pathDirs).map((x) => [x.fix!, x.pathDirs!]));
    // the administrator approval is asked once: a later pass reports new admin lines instead of asking again
    const { runAdmin, ...rest } = applyOpts;
    const res = applyOnboardingFixes(report, run, { ...rest, skip: done, ...(runAdmin && !approval ? { runAdmin } : {}) });
    for (const x of rows(report)) if (x.fix) done.add(x.fix);
    for (const r of res.ran) if (r.code === 0) for (const d of pathDirsOf.get(r.line) ?? []) if (!added.includes(d)) added.push(d);
    ran.push(...res.ran);
    approval ??= res.approval;
    restartNeeded ||= res.restartNeeded;
    report = buildOnboardingReport({ ...deps, pathAdded: added }, policy);
  }
  return { report, ran, ...(approval ? { approval } : {}), ...(restartNeeded ? { restartNeeded } : {}), passes };
}

export function liveOnboardingDeps(): OnboardingDeps {
  const platform = (process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux') as PlatformKey;
  // The person's PATH, not the one ensure-bin-path widened for elanous' own subprocesses (12-10 minih clean user: `claude` in ~/.local/bin
  // read «on PATH» while a new terminal said «command not found»). Windows keeps process.env — ensure-bin-path adds no Windows dirs.
  const shellPath = platform !== 'win32' && SHELL_PATH_AT_START !== undefined ? SHELL_PATH_AT_START : undefined;
  const env = shellPath === undefined ? process.env : { ...process.env, PATH: shellPath };
  return {
    platform, env, home: homedir(), exists: (p) => existsSync(p),
    run: (cmd, args) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15_000, windowsHide: true, env });
      return r.error ? null : { code: r.status ?? 1, stdout: `${r.stdout ?? ''}` };
    },
    procVersion: () => { try { return readFileSync('/proc/version', 'utf8'); } catch { return null; } },
  };
}

export function liveOnboardingFixRunner(platform: PlatformKey): (line: string) => { code: number; output: string } {
  return (line) => {
    const r = platform === 'win32'
      // verbatim: Node would otherwise re-escape the quotes inside the line («irm … | iex») and cmd runs a broken command (12-10 Azure W11:
      // the Claude Code and agy installers «exit 0» and installed nothing)
      ? spawnSync('cmd', ['/d', '/s', '/c', `"${line}"`], { encoding: 'utf8', timeout: 600_000, windowsHide: true, windowsVerbatimArguments: true })
      : spawnSync('sh', ['-c', line], { encoding: 'utf8', timeout: 600_000 });
    return { code: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-2000) };
  };
}

/** Windows: the one elevated run. The admin lines go into one script; `Start-Process -Verb RunAs` asks Windows once (the person sees
 *  the approval guide meanwhile). Declined → nothing ran. A pending restart registers a per-user RunOnce that resumes setup at the
 *  next sign-in (HKCU — no administrator needed for that). A remote (ssh) session never tries: elevation needs the person at the PC. */
export function liveAdminRunner(env: Readonly<Record<string, string | undefined>>, resumeCommand: string): { runner?: AdminRunner; unavailable?: string } {
  if (process.platform !== 'win32') return { unavailable: 'not Windows' };
  if (env.SSH_CONNECTION || env.SSH_CLIENT) return { unavailable: 'a remote (ssh) session — the approval needs the person at this PC' };
  return { runner: (lines) => {
    const dir = mkdtempSync(join(tmpdir(), 'eln-elevate-'));
    const script = join(dir, 'elevated.ps1');
    const result = join(dir, 'result.txt');
    writeFileSync(script, [
      '$ErrorActionPreference = "Continue"', '$codes = @()',
      ...lines.map((l) => `cmd /d /s /c "${l.replace(/"/g, '""')}"; $codes += $LASTEXITCODE`),
      `Set-Content -LiteralPath '${result.replace(/'/g, "''")}' -Value ($codes -join ',')`,
    ].join('\r\n'));
    // the approval guide page (Figma 78-2 F2b · src/onboarding/setup-guide/approve.html) opens in the system browser just before
    // Windows asks — the same design as the desktop guide · Korean when this PC's language is Korean
    const guide = join(import.meta.dir, '../onboarding/setup-guide/approve.html');
    if (!env.ELANOUS_NO_GUIDE_PAGE && existsSync(guide)) {
      const lang = /^ko/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko' : 'en';
      const page = `${pathToFileURL(guide).href}#${lang}`;
      spawnSync('powershell', ['-NoProfile', '-Command', `Start-Process '${page.replace(/'/g, "''")}'`], { windowsHide: true, timeout: 15_000 });
    }
    const r = spawnSync('powershell', ['-NoProfile', '-Command',
      `try { Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${script.replace(/'/g, "''")}'; exit 0 } catch { exit 5 }`],
    { encoding: 'utf8', timeout: 1_800_000, windowsHide: true });
    let codes: number[] = [];
    try { codes = readFileSync(result, 'utf8').trim().split(',').filter(Boolean).map(Number); } catch { codes = []; }
    rmSync(dir, { recursive: true, force: true });
    if (r.status !== 0 || !codes.length) return { approved: false, codes: [], restartNeeded: false, reason: r.status === 5 ? 'the approval was declined' : 'the elevated run did not report back' };
    const pending = [
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending'],
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'],
    ].some((args) => spawnSync('reg', args, { windowsHide: true }).status === 0);
    if (pending) spawnSync('reg', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce', '/v', 'ElanousSetupResume', '/t', 'REG_SZ', '/d', resumeCommand, '/f'], { windowsHide: true });
    return { approved: true, codes, restartNeeded: pending };
  } };
}
