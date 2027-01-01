import { classifyWslListFailure, serviceFromScExit, wslPresenceFrom, type WslPresence } from '../../../src/desktop/wsl-first-run.js';
import { execFile } from 'node:child_process';
import { accessSync, constants as fsConstants, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import daemonProbePolicyPack from '../../../graphs/policies/desktop-daemon-probe.yaml';

export interface DesktopConsoleEntry {
  ts: string;
  level: string;
  message: string;
}

export interface DesktopIpcEntry {
  ts: string;
  channel: string;
  direction: 'invoke' | 'send' | 'handle';
  ok: boolean;
  detail?: string;
}

export interface DesktopMainLogEntry {
  ts: string;
  level: string;
  category: string;
  event: string;
  message: string;
  data?: Record<string, unknown>;
}

export interface DesktopProbeBundle {
  layout: unknown[];
  screenshot: string;
  console: DesktopConsoleEntry[];
  ipc: DesktopIpcEntry[];
  mainLogs: DesktopMainLogEntry[];
}

function readSnapshotCapability(capabilityFile: string): { port: number; token: string } {
  const capability = JSON.parse(readFileSync(capabilityFile, 'utf8')) as { port?: unknown; token?: unknown };
  if (!Number.isInteger(capability.port) || (capability.port as number) < 1 || (capability.port as number) > 65535 ||
      typeof capability.token !== 'string' || !/^[0-9a-f]{64}$/.test(capability.token)) throw new Error('Invalid desktop snapshot capability');
  return { port: capability.port as number, token: capability.token };
}

/** Read a development shell's local snapshot capability and request its current page. */
export async function probeDesktopSnapshot(capabilityFile: string, fetchImpl: typeof fetch = fetch): Promise<{ layout: unknown; screenshot: string; console?: string[]; ipc?: string[]; main?: string[]; eventIds?: { console: string[]; ipc: string[]; main: string[] } }> {
  const { port, token } = readSnapshotCapability(capabilityFile);
  const response = await fetchImpl(`http://127.0.0.1:${port}/snapshot`, {
    headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Desktop snapshot refused: ${response.status}`);
  const result = await response.json() as { layout?: unknown; screenshot?: unknown; console?: unknown; ipc?: unknown; main?: unknown; eventIds?: unknown };
  if (!Array.isArray(result.layout) || !result.layout.every((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return false;
    const row = entry as Record<string, unknown>;
    return typeof row.id === 'string' && row.id.length > 0 && typeof row.visible === 'boolean' &&
      ['x', 'y', 'width', 'height'].every(key => typeof row[key] === 'number' && Number.isFinite(row[key]));
  }) || typeof result.screenshot !== 'string' || !result.screenshot) throw new Error('Invalid desktop snapshot');
  const keys = ['console', 'ipc', 'main'] as const;
  if (keys.some(key => result[key] !== undefined) && !keys.every(key => Array.isArray(result[key]) && result[key].every((entry: unknown) => typeof entry === 'string'))) throw new Error('Invalid desktop snapshot events');
  if (Array.isArray(result.console) && Array.isArray(result.ipc) && Array.isArray(result.main)) {
    if (result.eventIds !== undefined) {
      if (!result.eventIds || typeof result.eventIds !== 'object') throw new Error('Invalid desktop snapshot event IDs');
      const ids = result.eventIds as Record<string, unknown>;
      if (!keys.every(key => Array.isArray(ids[key]) && ids[key].length === (result[key] as unknown[]).length && ids[key].every((id: unknown) => typeof id === 'string' && id.length > 0))) throw new Error('Invalid desktop snapshot event IDs');
      return { layout: result.layout, screenshot: result.screenshot, console: result.console, ipc: result.ipc, main: result.main, eventIds: ids as { console: string[]; ipc: string[]; main: string[] } };
    }
    return { layout: result.layout, screenshot: result.screenshot, console: result.console, ipc: result.ipc, main: result.main };
  }
  return { layout: result.layout, screenshot: result.screenshot };
}

/** Request the full five-artifact probe bundle (layout, screenshot, console, ipc, mainLogs) from a development shell. */
export async function probeDesktopBundle(capabilityFile: string, fetchImpl: typeof fetch = fetch): Promise<DesktopProbeBundle> {
  const { port, token } = readSnapshotCapability(capabilityFile);
  const response = await fetchImpl(`http://127.0.0.1:${port}/probe`, {
    headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Desktop probe refused: ${response.status}`);
  const result = await response.json() as Partial<DesktopProbeBundle>;
  if (!Array.isArray(result.layout) || typeof result.screenshot !== 'string' || !result.screenshot ||
      !Array.isArray(result.console) || !Array.isArray(result.ipc) || !Array.isArray(result.mainLogs)) {
    throw new Error('Invalid desktop probe bundle');
  }
  return {
    layout: result.layout,
    screenshot: result.screenshot,
    console: result.console,
    ipc: result.ipc,
    mainLogs: result.mainLogs,
  };
}

import { probeDaemon, type DaemonProbeResult } from '../../../src/desktop/daemon-health.js';
export { probeDaemon } from '../../../src/desktop/daemon-health.js';
export type { DaemonProbeResult, ProbeDaemonOptions } from '../../../src/desktop/daemon-health.js';

/**
 * What the shell should show. The platform branch lives only here: macOS keeps the launchd path
 * (daemon on the host), Windows reaches the daemon inside WSL and wakes it over `wsl.exe`.
 */
export type DaemonConnection =
  /** `distro` is set on Windows: the WSL distro the daemon runs in (the shell keeps it awake, wsl-keepalive.ts). */
  | { kind: 'up'; baseUrl: string; version: string; distro?: string }
  /** `reason` says why, for the not-running page (no sidecar, no executable, health refused…). */
  | { kind: 'down'; reason?: string; /** it starts and ends again, so nothing is starting any more */ ended?: true }
  | { kind: 'wsl-missing' }
  | { kind: 'wsl-no-distro' }
  | { kind: 'wsl-no-eln'; distro: string }
  | { kind: 'wsl-setup-incomplete'; distro: string }
  | { kind: 'port-taken'; distro: string; baseUrl: string }
  | { kind: 'wake-failed'; distro: string; detail: string };

/** Parse `nexus show --json`: only a loopback REST URL ending in /v1/ is accepted. */
export function parseNexusShow(output: string): string | null {
  try {
    const info = JSON.parse(output) as { urls?: { rest?: { loopback?: unknown } } };
    const rest = info.urls?.rest?.loopback;
    if (typeof rest !== 'string') return null;
    const url = new URL(rest);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.pathname === '/v1/'
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

function overrideBaseUrl(env: Readonly<Record<string, string | undefined>> = process.env): string | null | undefined {
  const override = env.ELANOUS_DAEMON_URL?.trim();
  if (!override) return undefined;
  try {
    const url = new URL(override);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

// ── Where the daemon is (macOS/Linux) ────────────────────────────────────────────────
// An app opened from Finder/Dock inherits launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin): `elanous` is not on it.
// So the daemon's own runtime sidecar is read first (no subprocess), and `nexus show --json` is only the fallback,
// run with an executable resolved from graphs/policies/desktop-daemon-probe.yaml — never from PATH — and off the UI thread.

export interface DaemonProbePolicy {
  /** Runtime sidecars ({pid, httpHost, httpPort}); `~/` is the user's home. */
  readonly runtimeFiles: readonly string[];
  /** Env var naming the elanous executable; wins over `binCandidates`. */
  readonly binEnv: string;
  readonly binCandidates: readonly string[];
  readonly nexusShowTimeoutMs: number;
}

function policyList(sec: Record<string, unknown>, key: string): string[] {
  const value = sec[key];
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim() !== '')) {
    throw new Error(`desktop-daemon-probe policy: ${key} must be a non-empty list of strings`);
  }
  return value as string[];
}

/** Parse the policy pack; throws on any missing or malformed value. */
export function parseDaemonProbePolicy(raw: unknown): DaemonProbePolicy {
  const root = (raw as Record<string, unknown> | null)?.desktop_daemon_probe as Record<string, unknown> | undefined;
  if (!root || typeof root !== 'object' || root.version !== 1) throw new Error('desktop-daemon-probe policy: desktop_daemon_probe.version must be 1');
  const bin = root.elanous_bin as Record<string, unknown> | undefined;
  if (!bin || typeof bin !== 'object') throw new Error('desktop-daemon-probe policy: elanous_bin missing');
  const envName = bin.env;
  if (typeof envName !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(envName)) {
    throw new Error('desktop-daemon-probe policy: elanous_bin.env must be an env var name');
  }
  const timeout = root.nexus_show_timeout_ms;
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 1) {
    throw new Error('desktop-daemon-probe policy: nexus_show_timeout_ms must be a positive number');
  }
  return {
    runtimeFiles: policyList(root, 'runtime_files'),
    binEnv: envName,
    binCandidates: policyList(bin, 'candidates'),
    nexusShowTimeoutMs: timeout,
  };
}

let cachedPolicy: DaemonProbePolicy | null = null;
export function daemonProbePolicy(): DaemonProbePolicy {
  cachedPolicy ??= parseDaemonProbePolicy(daemonProbePolicyPack);
  return cachedPolicy;
}

/** `~` / `~/x` → the home directory; anything else is returned as is. */
export function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  return path.startsWith('~/') ? join(home, path.slice(2)) : path;
}

/**
 * Parse a daemon runtime sidecar into its origin. Wildcard binds (0.0.0.0, ::) become 127.0.0.1;
 * a sidecar whose pid is not alive is stale and answers null.
 */
export function parseRuntimeSidecar(text: string, isAlive: (pid: number) => boolean): string | null {
  let meta: { pid?: unknown; httpHost?: unknown; httpPort?: unknown };
  try {
    meta = JSON.parse(text) as typeof meta;
  } catch {
    return null;
  }
  if (!meta || typeof meta !== 'object') return null;
  const { pid, httpPort } = meta;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1 || !isAlive(pid)) return null;
  if (typeof httpPort !== 'number' || !Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65_535) return null;
  const rawHost = typeof meta.httpHost === 'string' ? meta.httpHost.trim() : '';
  const host = !rawHost || rawHost === '0.0.0.0' || rawHost === '::' || rawHost === '[::]' ? '127.0.0.1' : rawHost;
  try {
    const url = new URL(`http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${httpPort}/`);
    return url.username || url.password || url.pathname !== '/' ? null : url.origin;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else — still alive.
    return (error as { code?: unknown }).code === 'EPERM';
  }
}

export interface ShowResult {
  /** null when the executable could not be started; otherwise the exit code (timeouts count as 1). */
  code: number | null;
  stdout: string;
}

export interface LocateDaemonDeps {
  env?: Readonly<Record<string, string | undefined>>;
  home?: string;
  policy?: DaemonProbePolicy;
  readFile?: (path: string) => string;
  isExecutable?: (path: string) => boolean;
  isAlive?: (pid: number) => boolean;
  runShow?: (bin: string, timeoutMs: number) => Promise<ShowResult>;
}

export type DaemonAddress =
  | { baseUrl: string; source: 'override' | 'runtime-file' | 'nexus-show'; detail: string }
  | { baseUrl: null; reason: string };

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The elanous executable: `$ELANOUS_BIN` (policy `elanous_bin.env`) first, then the policy candidates. PATH is never read. */
export function resolveElanousBin(deps: LocateDaemonDeps = {}): string | null {
  const env = deps.env ?? process.env;
  const home = deps.home ?? homedir();
  const policy = deps.policy ?? daemonProbePolicy();
  const isExecutable = deps.isExecutable ?? isExecutableFile;
  const fromEnv = env[policy.binEnv]?.trim();
  for (const candidate of [...(fromEnv ? [fromEnv] : []), ...policy.binCandidates]) {
    const path = expandHome(candidate, home);
    if (isAbsolute(path) && isExecutable(path)) return path;
  }
  return null;
}

/** Async `nexus show --json` from the home directory (a Dock-launched app sits in `/`; `nexus show` answers for its cwd). */
export const defaultRunShow = (bin: string, timeoutMs: number): Promise<ShowResult> => new Promise((resolve) => {
  execFile(bin, ['nexus', 'show', '--json'], { encoding: 'utf8', timeout: timeoutMs, cwd: homedir(), windowsHide: true }, (error, stdout) => {
    const raw = (error as { code?: unknown } | null)?.code;
    const code = !error ? 0 : typeof raw === 'number' ? raw : raw === 'ENOENT' || raw === 'EACCES' ? null : 1;
    resolve({ code, stdout: String(stdout ?? '') });
  });
});

/**
 * Find the daemon without relying on PATH. Order: ELANOUS_DAEMON_URL → runtime sidecar → `<elanous> nexus show --json`.
 * Never throws; a miss carries the reason the not-running page shows.
 */
export async function locateDaemon(deps: LocateDaemonDeps = {}): Promise<DaemonAddress> {
  const env = deps.env ?? process.env;
  const override = overrideBaseUrl(env);
  if (override) return { baseUrl: override, source: 'override', detail: 'ELANOUS_DAEMON_URL' };
  if (override === null) return { baseUrl: null, reason: 'ELANOUS_DAEMON_URL is not a valid http(s) URL' };

  const home = deps.home ?? homedir();
  const readFile = deps.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const isAlive = deps.isAlive ?? pidAlive;
  let policy: DaemonProbePolicy;
  try {
    policy = deps.policy ?? daemonProbePolicy();
  } catch (error) {
    return { baseUrl: null, reason: error instanceof Error ? error.message : String(error) };
  }

  const nexusDir = env.ELANOUS_NEXUS_DIR?.trim();
  const sidecars = [...(nexusDir ? [join(nexusDir, 'runtime.json')] : []), ...policy.runtimeFiles.map((file) => expandHome(file, home))];
  const misses: string[] = [];
  for (const file of sidecars) {
    let text: string;
    try {
      text = readFile(file);
    } catch {
      misses.push(`${file} missing`);
      continue;
    }
    const baseUrl = parseRuntimeSidecar(text, isAlive);
    if (baseUrl) return { baseUrl, source: 'runtime-file', detail: file };
    misses.push(`${file} stale or invalid`);
  }

  const bin = resolveElanousBin({ ...deps, env, home, policy });
  if (!bin) {
    return { baseUrl: null, reason: [...misses, `elanous executable not found (${policy.binEnv}, ${policy.binCandidates.join(', ')})`].join('; ') };
  }
  const show = await (deps.runShow ?? defaultRunShow)(bin, policy.nexusShowTimeoutMs);
  const baseUrl = show.code === 0 ? parseNexusShow(show.stdout) : null;
  if (baseUrl) return { baseUrl, source: 'nexus-show', detail: bin };
  const why = show.code === 0 ? 'reported no daemon address' : show.code === null ? 'could not start' : `exited ${show.code}`;
  return { baseUrl: null, reason: [...misses, `${bin} nexus show ${why}`].join('; ') };
}

/** The daemon origin, or null. Async: the `nexus show` fallback never blocks the Electron main thread. */
export async function daemonBaseUrl(deps: LocateDaemonDeps = {}): Promise<string | null> {
  return (await locateDaemon(deps)).baseUrl;
}

// ── Windows: the daemon lives inside WSL ──────────────────────────────────────────────

export interface WslExecResult {
  /** A timeout, signal or execution error mapped to code 1 is not a stub exit. */
  executionFailed?: boolean;
  /** null when the executable itself could not be started (no WSL on this PC). */
  code: number | null;
  stdout: Buffer;
}

export type WslExec = (args: readonly string[], timeoutMs: number) => Promise<WslExecResult>;

export interface WslDistro {
  name: string;
  isDefault: boolean;
  running: boolean;
  version: number;
}

/** `wsl.exe -l -v` prints UTF-16LE on most Windows builds and UTF-8 under WSL_UTF8=1; accept both. */
export function decodeWslOutput(stdout: Buffer): string {
  const bom = stdout.length >= 2 && stdout[0] === 0xff && stdout[1] === 0xfe;
  let zeroOddBytes = 0;
  for (let index = 1; index < Math.min(stdout.length, 80); index += 2) if (stdout[index] === 0) zeroOddBytes += 1;
  let text = stdout.toString(bom || zeroOddBytes > 4 ? 'utf16le' : 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text.replaceAll('\u0000', '');
}

/** Parse `wsl.exe -l -v` (header row, `*` marks the default). Docker Desktop's internal distros are not user distros. */
export function parseWslDistros(stdout: Buffer): WslDistro[] {
  return parseWslList(stdout).distros;
}

/** Only blank output or a recognized header proves emptiness. Unparsed diagnostics and rejected rows do not. */
export function parseWslList(stdout: Buffer) {
  const lines = decodeWslOutput(stdout).split(/\r?\n/).filter((line) => line.trim());
  const distros: WslDistro[] = [];
  for (const line of lines.slice(1)) {
    const isDefault = line.trimStart().startsWith('*');
    const fields = line.trim().replace(/^\*\s*/, '').split(/\s{2,}/);
    if (fields.length < 3) continue;
    const [name, state, version] = fields;
    const versionNumber = Number.parseInt(version ?? '', 10);
    if (!name || !/^[\w.-]+$/.test(name) || (versionNumber !== 1 && versionNumber !== 2)) continue;
    if (name.toLowerCase().startsWith('docker-desktop')) continue;
    distros.push({ name, isDefault, running: state?.toLowerCase() === 'running', version: versionNumber });
  }
  const empty = !lines.length || (lines.length === 1 && /^NAME[ \t]+STATE[ \t]+VERSION$/i.test(lines[0]!.trim()));
  return { distros, empty };
}

/** ELANOUS_WSL_DISTRO picks a distro by name; otherwise the default, otherwise the only one. */
export function pickWslDistro(distros: readonly WslDistro[], preferred = process.env.ELANOUS_WSL_DISTRO?.trim()): WslDistro | null {
  if (preferred) return distros.find((distro) => distro.name.toLowerCase() === preferred.toLowerCase()) ?? null;
  return distros.find((distro) => distro.isDefault) ?? (distros.length === 1 ? distros[0]! : null);
}

/** Login shell so the installer-owned ~/.local/share/elanous/bin is on PATH. */
// `--exec` runs bash directly; plain `--` re-parses the line through the default shell and breaks the quoting below.
// Both run from the WSL home: `nexus show` answers for the project of its cwd, and wsl.exe would otherwise start in /mnt/c/….
export const WSL_NEXUS_SHOW = 'cd ~ && eln nexus show --json';
/** Where a detached `nexus run` writes its output, so a boot refusal can be shown instead of silence. */
export const WSL_WAKE_LOG = '${XDG_STATE_HOME:-$HOME/.local/state}/elanous/desktop-wake.log';
/** systemd user unit first (with linger so the daemon survives after wsl.exe exits without sshd); detached `nexus run` fallback. */
// The log is emptied first so a refusal left by an earlier wake is never read as this wake's verdict.
export const WSL_NEXUS_WAKE = `mkdir -p "$(dirname "${WSL_WAKE_LOG}")" && : >"${WSL_WAKE_LOG}" && { loginctl enable-linger "$USER" 2>/dev/null || true; systemctl --user start elanous-nexus.service 2>/dev/null || { cd ~ && nohup setsid -f eln nexus run >"${WSL_WAKE_LOG}" 2>&1 </dev/null; }; }`;
/** Last lines of the wake log (empty when the unit path was used). */
export const WSL_WAKE_LOG_TAIL = `tail -n 40 "${WSL_WAKE_LOG}" 2>/dev/null`;

/** `nexus run` refuses to boot until onboarding is finished, or WSL has not finished creating its default Unix user. */
export function wakeLogVerdict(log: string): 'setup-incomplete' | null {
  return /setup incomplete|create a default unix user|finish setting up/i.test(log) ? 'setup-incomplete' : null;
}

/** The wsl.exe runner (the executable is a seam so a test can watch stdin reach EOF on a real process). */
export function createWslExec(file = 'wsl.exe'): WslExec {
  return (args, timeoutMs) => new Promise((resolve) => {
    const child = execFile(file, [...args], { encoding: 'buffer', timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
      // Non-zero exit → numeric code; missing wsl.exe → ENOENT; timeout or signal → treated as exit 1.
      const raw = (error as { code?: unknown } | null)?.code;
      const code = !error ? 0 : typeof raw === 'number' ? raw : raw === 'ENOENT' ? null : 1;
      const failed = error && code !== null && (typeof raw !== 'number' || error.killed || error.signal);
      resolve({ code, ...(failed ? { executionFailed: true } : {}), stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? '')) });
    });
    // An empty stdin: the inbox stub on a PC without WSL otherwise waits up to 60 s on «press any key to install».
    child.stdin?.on('error', () => undefined);
    child.stdin?.end();
  });
}
export const defaultWslExec: WslExec = createWslExec();

/** `sc.exe query <name>` → its exit code (null = sc.exe could not run). */
export type ServiceQuery = (name: string) => Promise<number | null>;
const defaultServiceQuery: ServiceQuery = (name) => new Promise((resolve) => {
  execFile('sc.exe', ['query', name], { timeout: 10_000, windowsHide: true }, (error) => {
    const raw = (error as { code?: unknown } | null)?.code;
    resolve(!error ? 0 : typeof raw === 'number' ? raw : null);
  });
});

/** DESKTOP-WIN-WSL-MISSING-LOCALE: WSL's presence from the policy's services (sc.exe exit codes) and the Store package's wsl.exe —
 *  no wsl.exe run, no text read. The process and file boundaries are the seams. */
export async function measureWslPresence(deps: { queryService?: ServiceQuery; fileExists?: (path: string) => boolean; env?: NodeJS.ProcessEnv } = {}): Promise<WslPresence> {
  const policy = daemonProbePolicyPack.desktop_daemon_probe.wsl_presence as { services: string[]; store_exe_under_program_files: string[] };
  const query = deps.queryService ?? defaultServiceQuery;
  const env = deps.env ?? process.env;
  const services = await Promise.all(policy.services.map(async (name) => serviceFromScExit(await query(name))));
  const programFiles = env.ProgramFiles ?? env.PROGRAMFILES;
  const storeExe = programFiles ? (deps.fileExists ?? existsSync)(join(programFiles, ...policy.store_exe_under_program_files)) : null;
  return wslPresenceFrom({ services, storeExe });
}

/** A successful registry query must contain the root; an unreadable or missing key is unknown. */
export function parseWslRegistration(code: number | null, stdout: string, key: string): 'empty' | 'nonempty' | 'unknown' {
  if (code !== 0) return 'unknown';
  const lines = stdout.split(/\r?\n/).map((line) => line.trim().toLowerCase());
  const root = key.toLowerCase();
  if (!lines.includes(root)) return 'unknown';
  return lines.some((line) => line.startsWith(`${root}\\`)) ? 'nonempty' : 'empty';
}

async function defaultWslRegistration(): Promise<'empty' | 'nonempty' | 'unknown'> {
  const key = daemonProbePolicyPack.desktop_daemon_probe.wsl_registry_key;
  return new Promise((resolve) => {
    execFile('reg.exe', ['query', key], { timeout: 10_000, windowsHide: true }, (error, stdout) => {
      resolve(parseWslRegistration(error ? 1 : 0, stdout, key));
    });
  });
}

export interface ConnectDaemonOptions {
  platform?: NodeJS.Platform;
  wslExec?: WslExec;
  wslRegistration?: () => Promise<'empty' | 'nonempty' | 'unknown'>;
  /** Is WSL installed at all (locale-free facts) — asked before any wsl.exe run. Default = measureWslPresence over the two seams below. */
  wslPresence?: () => Promise<WslPresence>;
  /** Test seams for the default presence measure: the `sc.exe query` exit code · a file's existence · the environment. */
  serviceQuery?: ServiceQuery;
  fileExists?: (path: string) => boolean;
  env?: NodeJS.ProcessEnv;
  probe?: (baseUrl: string) => Promise<DaemonProbeResult>;
  sleep?: (ms: number) => Promise<void>;
  /** Health polls after a wake; one second apart. */
  wakePolls?: number;
  /** Test seam for the macOS/Linux address lookup. */
  locate?: LocateDaemonDeps;
}

export async function connectDaemon(options: ConnectDaemonOptions = {}): Promise<DaemonConnection> {
  const platform = options.platform ?? process.platform;
  const probe = options.probe ?? ((baseUrl: string) => probeDaemon({ baseUrl }));
  const override = overrideBaseUrl();

  if (platform !== 'win32' || override !== undefined) {
    const address = await locateDaemon(options.locate);
    if (!address.baseUrl) return { kind: 'down', reason: 'reason' in address ? address.reason : undefined };
    const { baseUrl } = address;
    const result = await probe(baseUrl);
    return result.state === 'up'
      ? { kind: 'up', baseUrl, version: result.version }
      : { kind: 'down', reason: `${baseUrl}/v1/health answered ${result.state} (address from ${address.source})` };
  }
  return connectWslDaemon(options, probe);
}

async function connectWslDaemon(options: ConnectDaemonOptions, probe: (baseUrl: string) => Promise<DaemonProbeResult>): Promise<DaemonConnection> {
  const exec = options.wslExec ?? defaultWslExec;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  // WSL absent (every service key measured absent, no Store wsl.exe) → the one-UAC install, without running the inbox stub.
  const presence = await (options.wslPresence ?? (() => measureWslPresence({
    ...(options.serviceQuery ? { queryService: options.serviceQuery } : {}),
    ...(options.fileExists ? { fileExists: options.fileExists } : {}),
    ...(options.env ? { env: options.env } : {}),
  })))();
  if (presence === 'missing') return { kind: 'wsl-missing' };
  const list = await exec(['-l', '-v'], 10_000);
  const distros = parseWslDistros(list.stdout);
  if (list.code !== 0) return classifyWslListFailure(list.code, distros.length > 0, presence, options.wslRegistration ?? defaultWslRegistration);
  const distro = pickWslDistro(distros);
  if (!distro) return { kind: 'wsl-no-distro' };

  // Any command boots a stopped distro. `nexus show` exits 0 with {status:"absent", urls:null} when no daemon runs,
  // so a missing address means «off» and leads to a wake, not a failure.
  const lookup = async (timeoutMs: number): Promise<{ code: number | null; baseUrl: string | null; output: string }> => {
    const show = await exec(['-d', distro.name, '--exec', 'bash', '-lc', WSL_NEXUS_SHOW], timeoutMs);
    const output = decodeWslOutput(show.stdout);
    return { code: show.code, baseUrl: show.code === 0 ? parseNexusShow(output) : null, output };
  };
  // The first call may boot the distro (slow); polls after the wake run against a booted distro.
  let { code, baseUrl, output } = await lookup(60_000);
  if (code === 127) return { kind: 'wsl-no-eln', distro: distro.name };
  if (code !== 0) {
    if (wakeLogVerdict(output) === 'setup-incomplete') return { kind: 'wsl-setup-incomplete', distro: distro.name };
    return { kind: 'wake-failed', distro: distro.name, detail: `nexus show exited ${code}` };
  }

  if (baseUrl) {
    const first = await probe(baseUrl);
    if (first.state === 'up') return { kind: 'up', baseUrl, version: first.version, distro: distro.name };
    if (first.state === 'not-elanous') return { kind: 'port-taken', distro: distro.name, baseUrl };
  }

  const wake = await exec(['-d', distro.name, '--exec', 'bash', '-lc', WSL_NEXUS_WAKE], 30_000);
  if (wake.code !== 0) return { kind: 'wake-failed', distro: distro.name, detail: `wake exited ${wake.code}` };
  for (let attempt = 0; attempt < (options.wakePolls ?? 15); attempt += 1) {
    await sleep(1_000);
    // The daemon publishes its address only once it is up; re-read it until it appears.
    if (!baseUrl) {
      const next = await lookup(5_000);
      if (next.code !== 0 || !next.baseUrl) {
        // A refused boot never publishes an address; stop waiting as soon as the wake log says so.
        const log = await exec(['-d', distro.name, '--exec', 'bash', '-lc', WSL_WAKE_LOG_TAIL], 10_000);
        if (wakeLogVerdict(decodeWslOutput(log.stdout)) === 'setup-incomplete') return { kind: 'wsl-setup-incomplete', distro: distro.name };
        continue;
      }
      baseUrl = next.baseUrl;
    }
    const result = await probe(baseUrl);
    if (result.state === 'up') return { kind: 'up', baseUrl, version: result.version, distro: distro.name };
    if (result.state === 'not-elanous') return { kind: 'port-taken', distro: distro.name, baseUrl };
  }
  const log = await exec(['-d', distro.name, '--exec', 'bash', '-lc', WSL_WAKE_LOG_TAIL], 10_000);
  if (wakeLogVerdict(decodeWslOutput(log.stdout)) === 'setup-incomplete') return { kind: 'wsl-setup-incomplete', distro: distro.name };
  return { kind: 'wake-failed', distro: distro.name, detail: 'health did not answer after wake' };
}
