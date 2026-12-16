// WIN-NATIVE-LIVE-SWEEP — Bun probe driver called by scripts/win/native-live-probe.ps1
// and exercised directly on win32 OS-boundary seams by desktop/WIN-NATIVE-LIVE-SWEEP.
//
// Each row runs through the real product path inside an isolated temporary directory,
// emits only a fixed one-line verdict (`PASS|FAIL|SKIP <row> (<reason>)`) with zero
// secrets, tokens, usernames, or operating-universe / Task Scheduler writes.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, sep, win32 } from 'node:path';
import { Command } from 'commander';
import { firstRunPolicy } from '../../apps/desktop/src/first-run-setup.js';
import { createWindowsAppHost, nativeFallbackPolicy, nativePaths } from '../../apps/desktop/src/first-run-win-native.js';
import { normalizeDesktopFolderPath } from '../../apps/desktop/src/project-folders.js';
import {
  getElanousConfigDir,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../src/elanous-config-dir.js';
import { generateIndexKeyPair, signIndex } from '../../src/market/signed-index.js';
import { packDirDeterministic } from '../../src/market/tgz.js';
import { createFileBackend, setSecretFileSyncHooksForTest } from '../../src/nexus/config/secrets/file-backend.js';
import { bundledGitPolicy, scriptShell, userShell, type ShellAdapterDeps } from '../../src/platform/default-shell.js';
import { createDpapi, type Dpapi } from '../../src/platform/dpapi.js';
import type { UserConfig } from '../../src/user-config/types.js';

import type { InstalledPlugin } from '../../src/plugins/install/plugin-install.js';
import type { RunCli } from '../../src/nexus/config/secrets/cli-helper.js';
import { initSessionWorkingDir } from '../../src/session/working-dir.js';

// The logger creates its project directory at import time, even on a guard diagnostic.
// Pin the standalone session before loading modules that can initialize it.
if (import.meta.main && !process.env.PROBE_WORK_ROOT) {
  const base = tmpdir().split(sep).includes('.elanous') ? join(sep, 'tmp') : tmpdir();
  const session = mkdtempSync(join(base, 'win-live-session-'));
  process.once('exit', () => rmSync(session, { recursive: true, force: true }));
  initSessionWorkingDir(session);
}
const { isInsideOpsRoot } = await import('../../src/instance/test-write-guard.js');

export const PROBE_ROWS = [
  'caps',
  'vault-dpapi',
  'path-bridge',
  'self-update',
  'mingit',
  'plugin',
  'logon',
] as const;

export type ProbeRowName = (typeof PROBE_ROWS)[number];
export type ProbeVerdictStatus = 'PASS' | 'FAIL' | 'SKIP';

export interface ProbeRowResult {
  readonly row: ProbeRowName;
  readonly status: ProbeVerdictStatus;
  readonly reason: string;
}

export interface ProbeSweepResult {
  readonly rows: readonly ProbeRowResult[];
  readonly lines: readonly string[];
  readonly summary: string;
  readonly pass: number;
  readonly fail: number;
  readonly skip: number;
  readonly tempDir: string;
  readonly tempDirCleaned: boolean;
}

export interface ProbeShellDeps extends ShellAdapterDeps {
  readonly which?: (name: string) => string | null;
  readonly resourcesPath?: string;
}

export interface ProbeDeps {
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly capsLedgerPath?: string;
  readonly workRoot?: string;
  readonly keepTempDir?: boolean;
  readonly dpapi?: Dpapi;
  readonly probeSecret?: string;
  readonly shell?: ProbeShellDeps;
  readonly logonControl?: { readonly dryRun: false; readonly runCli: RunCli };
  readonly redactValues?: readonly string[];
  readonly onSchtasksAttempt?: (argv: readonly string[]) => void;
}

const SENSITIVE_ENV_KEY = /(?:TOKEN|KEY|SECRET|PASSWORD|PASS|AUTH|COOKIE|CREDENTIAL)/i;
const PROBE_FIXTURE_VERSION = '0.0.0-probe';
const PROBE_SECRET_KEY = 'win_native_live_probe';
const MAX_REASON_CHARS = 180; // not-policy: single-line receipt length cap

function safeTmpBase(): string {
  return isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir();
}

function collectRedactValues(deps: ProbeDeps, extraSecrets: readonly string[] = []): string[] {
  const env = deps.env ?? process.env;
  const values = new Set<string>();
  const add = (value: string | undefined): void => {
    if (typeof value === 'string' && value.length >= 2) values.add(value);
  };
  add(deps.probeSecret);
  add(env.USERNAME);
  add(env.USER);
  add(env.LOGNAME);
  for (const [key, value] of Object.entries(env)) {
    if (SENSITIVE_ENV_KEY.test(key) && typeof value === 'string' && value.length >= 3) {
      values.add(value);
    }
  }
  for (const value of deps.redactValues ?? []) add(value);
  for (const value of extraSecrets) add(value);
  return [...values].sort((a, b) => b.length - a.length);
}

/** Produce a strictly single-line, ASCII-safe, secret/username-free verdict reason. */
export function sanitizeProbeReason(reason: string, redactValues: readonly string[] = []): string {
  let text = String(reason ?? '').replace(/[\r\n\t]+/g, ' ');
  for (const sensitive of redactValues) {
    if (!sensitive) continue;
    text = text.split(sensitive).join('redacted');
  }
  text = text.replace(/([A-Za-z]:\\Users\\)([^\\/\s]+)/gi, '$1user');
  text = text.replace(/(\/(?:Users|home)\/)([^/\s]+)/g, '$1user');
  text = text.replace(/[()]/g, ' ');
  text = text.replace(/[^A-Za-z0-9._:=,/+-]/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_REASON_CHARS) text = text.slice(0, MAX_REASON_CHARS).trim();
  return text || 'unknown';
}

export function formatProbeLine(result: ProbeRowResult, redactValues: readonly string[] = []): string {
  return `${result.status} ${result.row} (${sanitizeProbeReason(result.reason, redactValues)})`;
}

export function formatSummaryLine(counts: { pass: number; fail: number; skip: number }): string {
  return `SUMMARY pass=${counts.pass} fail=${counts.fail} skip=${counts.skip}`;
}

export function parseReceiptLines(lines: readonly string[]): {
  readonly rows: readonly ProbeRowResult[];
  readonly summary: { readonly pass: number; readonly fail: number; readonly skip: number };
} {
  if (lines.length !== PROBE_ROWS.length + 1) {
    throw new Error(`receipt must contain ${PROBE_ROWS.length} rows plus 1 SUMMARY line (got ${lines.length})`);
  }
  const rows: ProbeRowResult[] = [];
  let pass = 0;
  let fail = 0;
  let skip = 0;
  for (let i = 0; i < PROBE_ROWS.length; i += 1) {
    const expectedRow = PROBE_ROWS[i]!;
    const line = lines[i]!;
    const match = /^(PASS|FAIL|SKIP) ([a-z0-9-]+) \(([^()\r\n]+)\)$/.exec(line);
    if (!match) throw new Error(`malformed receipt row ${i + 1}: ${line}`);
    const status = match[1] as ProbeVerdictStatus;
    const row = match[2] as ProbeRowName;
    const reason = match[3]!;
    if (row !== expectedRow) throw new Error(`unexpected receipt row order at ${i + 1}: expected ${expectedRow}, got ${row}`);
    if (status === 'PASS') pass += 1;
    else if (status === 'FAIL') fail += 1;
    else skip += 1;
    rows.push({ row, status, reason });
  }
  const summaryLine = lines[PROBE_ROWS.length]!;
  const summaryMatch = /^SUMMARY pass=(\d+) fail=(\d+) skip=(\d+)$/.exec(summaryLine);
  if (!summaryMatch) throw new Error(`malformed SUMMARY line: ${summaryLine}`);
  const summary = {
    pass: Number(summaryMatch[1]),
    fail: Number(summaryMatch[2]),
    skip: Number(summaryMatch[3]),
  };
  if (summary.pass !== pass || summary.fail !== fail || summary.skip !== skip) {
    throw new Error(`SUMMARY counts mismatch: expected pass=${pass} fail=${fail} skip=${skip}, got ${summaryLine}`);
  }
  return { rows, summary };
}

function effectiveShellDeps(deps: ProbeDeps): ProbeShellDeps {
  const platform = deps.platform ?? process.platform;
  const env = deps.shell?.env ?? deps.env ?? process.env;
  return {
    platform,
    env,
    ...deps.shell,
  };
}

function fileExistsWithShell(path: string, shell: ProbeShellDeps): boolean {
  if (shell.existsSync) return shell.existsSync(path);
  try {
    const st = shell.statSync ? shell.statSync(path) : statSync(path, { throwIfNoEntry: false });
    return st?.isFile() === true;
  } catch {
    return false;
  }
}

async function probeCaps(workRoot: string, deps: ProbeDeps): Promise<ProbeRowResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') return { row: 'caps', status: 'SKIP', reason: 'non-win32' };
  const localDir = join(workRoot, 'caps-local');
  const markerDir = join(localDir, 'Elanous', 'native');
  mkdirSync(markerDir, { recursive: true });
  // ps1-encoding: not-ps1 native mode JSON fixture
  writeFileSync(join(markerDir, 'mode.json'), JSON.stringify({ mode: 'native', codes: ['probe'], since: '' }));

  const env = deps.env ?? process.env;
  const lines: string[] = [];
  const errors: string[] = [];
  let exitCode = 0;
  const program = new Command().exitOverride();
  const { registerDoctorCommand } = await import('../../src/cli/doctor-cli.js');
  const { checkNodeLts } = await import('../../src/cli/doctor-node-lts.js');
  registerDoctorCommand(program, {
    platform,
    env: {
      ...env,
      NODE_ENV: 'test',
      LOCALAPPDATA: localDir,
      ELANOUS_WINDOWS_LIMITED_REASONS: undefined,
      WSL_DISTRO_NAME: undefined,
      ELANOUS_KEY_CACHE_DIR: localDir,
      TAVILY_ENV_FILE: join(localDir, 'absent'),
    },
    configPath: join(localDir, 'config.json'),
    userConfig: { registry: { discovery: { firecrawl: {} } } } as UserConfig,
    readiness: {},
    exists: () => false,
    commandExists: () => true,
    resolveNativeModuleDir: () => null,
    discoverChromeBinary: () => null,
    readFile: (path) => readFileSync(
      deps.capsLedgerPath && basename(path) === 'desktop-win-native-caps.yaml' ? deps.capsLedgerPath : path,
      'utf8',
    ),
    localLlmInventory: async () => ({ nodes: [], models: [], at: 0, cached: false, warnings: [] }),
    probeSubscriptionBrains: async () => [],
    probeNodeLts: () => checkNodeLts({ platform, fetchIndex: async () => [], nodeVersion: () => null, hasBrew: () => false, distro: () => 'unknown' }),
    out: { log: (line) => { lines.push(line); } },
    err: { error: (line) => { errors.push(line); } },
    setExitCode: (code) => { exitCode = code; },
  });
  await program.parseAsync(['node', 'eln', 'doctor', '--json']);
  if (errors.length > 0 || lines.length !== 1) {
    return { row: 'caps', status: 'FAIL', reason: `doctor json failed exit=${exitCode}` };
  }
  const report = JSON.parse(lines[0]!) as {
    winNativeCaps?: Array<{ id: string; status: string }>;
    winNativeCapsError?: string;
  };
  if (report.winNativeCapsError) {
    return { row: 'caps', status: 'FAIL', reason: `ledger error ${report.winNativeCapsError}` };
  }
  if (!Array.isArray(report.winNativeCaps) || report.winNativeCaps.length === 0) {
    return { row: 'caps', status: 'FAIL', reason: 'winNativeCaps missing' };
  }
  const needsWsl = report.winNativeCaps
    .filter((entry) => entry.status === 'needs-wsl')
    .map((entry) => entry.id);
  const needsText = needsWsl.length > 0 ? needsWsl.join(',') : 'none';
  return {
    row: 'caps',
    status: 'PASS',
    reason: `rows=${report.winNativeCaps.length} needs-wsl=${needsText}`,
  };
}

async function probeVaultDpapi(
  workRoot: string,
  deps: ProbeDeps,
  generatedSecrets: string[],
): Promise<ProbeRowResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') return { row: 'vault-dpapi', status: 'SKIP', reason: 'non-win32' };
  const dpapi = deps.dpapi ?? createDpapi(platform);
  if (!dpapi.available()) return { row: 'vault-dpapi', status: 'SKIP', reason: 'dpapi unavailable' };

  const probeSecret = deps.probeSecret ?? `probe-${randomBytes(16).toString('hex')}`;
  generatedSecrets.push(probeSecret);
  const vaultDir = join(workRoot, 'vault-probe');
  mkdirSync(vaultDir, { recursive: true });
  const secretsFile = join(vaultDir, 'secrets.json');

  const previousSource = getElanousConfigDirOverrideSource();
  const previousRoot = previousSource ? getElanousConfigDir() : undefined;
  setElanousConfigDir(vaultDir);
  if (deps.dpapi) {
    setSecretFileSyncHooksForTest({ platform, dpapi: deps.dpapi });
  }
  try {
    const backend = createFileBackend();
    await backend.set(PROBE_SECRET_KEY, probeSecret);
    const disk = readFileSync(secretsFile, 'utf8');
    if (disk.includes(probeSecret)) {
      return { row: 'vault-dpapi', status: 'FAIL', reason: 'plaintext secret on disk' };
    }
    if (!disk.includes('dpapi:v1:')) {
      return { row: 'vault-dpapi', status: 'FAIL', reason: 'dpapi envelope missing' };
    }
    const reopened = createFileBackend();
    const restored = await reopened.get(PROBE_SECRET_KEY);
    if (typeof restored !== 'string') {
      return { row: 'vault-dpapi', status: 'FAIL', reason: 'secret missing on reopen' };
    }
    const expectedHash = createHash('sha256').update(probeSecret).digest('hex');
    const actualHash = createHash('sha256').update(restored).digest('hex');
    if (expectedHash !== actualHash) {
      return { row: 'vault-dpapi', status: 'FAIL', reason: 'roundtrip hash mismatch' };
    }
    const deleted = await reopened.delete(PROBE_SECRET_KEY);
    const afterDelete = await reopened.get(PROBE_SECRET_KEY);
    if (!deleted || afterDelete !== undefined) {
      return { row: 'vault-dpapi', status: 'FAIL', reason: 'secret delete failed' };
    }
    return {
      row: 'vault-dpapi',
      status: 'PASS',
      reason: 'envelope=dpapi:v1 hash=match deleted=true',
    };
  } finally {
    if (deps.dpapi) setSecretFileSyncHooksForTest(null);
    if (previousRoot) setElanousConfigDir(previousRoot, previousSource);
    else resetElanousConfigDir();
  }
}

async function probePathBridge(workRoot: string, deps: ProbeDeps): Promise<ProbeRowResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') return { row: 'path-bridge', status: 'SKIP', reason: 'non-win32' };
  const shellDeps = effectiveShellDeps(deps);
  let shellKind: string;
  try {
    const selected = userShell(shellDeps);
    shellKind = selected.kind;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('needs-user-shell')) {
      return { row: 'path-bridge', status: 'SKIP', reason: 'needs-user-shell' };
    }
    return { row: 'path-bridge', status: 'FAIL', reason: message };
  }

  const base = join(workRoot, 'path-bridge');
  const nativeLocal = join(base, 'native-local');
  const wslLocal = join(base, 'wsl-local');
  const home = join(base, 'home');
  mkdirSync(home, { recursive: true });
  const { stateDir } = nativePaths(nativeLocal, home);
  mkdirSync(stateDir, { recursive: true });
  // ps1-encoding: not-ps1 native fallback JSON marker
  writeFileSync(join(stateDir, nativeFallbackPolicy().markerFile), JSON.stringify({ mode: 'native', codes: ['probe'], since: '' }));

  const policy = firstRunPolicy();
  const hostEnv: NodeJS.ProcessEnv = { ...(deps.env ?? process.env), NODE_ENV: 'test' };
  const nativeHost = createWindowsAppHost({ policy, localAppData: nativeLocal, home, env: hostEnv });
  const wslHost = createWindowsAppHost({ policy, localAppData: wslLocal, home, env: hostEnv });

  if (nativeHost.mode() !== 'native') {
    return { row: 'path-bridge', status: 'FAIL', reason: 'native host mode mismatch' };
  }
  if (wslHost.mode() !== 'wsl') {
    return { row: 'path-bridge', status: 'FAIL', reason: 'wsl host mode mismatch' };
  }
  const nativeMapped = normalizeDesktopFolderPath('C:/probe/proj/', 'win32', undefined, nativeHost.pathForDaemon);
  if (nativeMapped !== 'C:\\probe\\proj') {
    return { row: 'path-bridge', status: 'FAIL', reason: 'native path bridge mismatch' };
  }
  const wslMapped = normalizeDesktopFolderPath('C:/probe/proj/', 'win32', undefined, wslHost.pathForDaemon);
  if (wslMapped !== '/mnt/c/probe/proj') {
    return { row: 'path-bridge', status: 'FAIL', reason: 'wsl path bridge mismatch' };
  }
  if (nativeHost.pathForDaemon('\\\\server\\share\\p') !== null) {
    return { row: 'path-bridge', status: 'FAIL', reason: 'unc path not rejected' };
  }
  return {
    row: 'path-bridge',
    status: 'PASS',
    reason: `native=win32 wsl=mnt unc=rejected shell=${shellKind}`,
  };
}

async function probeSelfUpdate(workRoot: string, deps: ProbeDeps): Promise<ProbeRowResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') return { row: 'self-update', status: 'SKIP', reason: 'non-win32' };
  const shellDeps = effectiveShellDeps(deps);
  let installerShellKind: string;
  try {
    const selected = userShell({
      ...shellDeps,
      env: { ...shellDeps.env, SHELL: undefined, ELANOUS_GIT_BASH_PATH: undefined },
    });
    if (selected.kind !== 'pwsh' && selected.kind !== 'powershell') {
      return { row: 'self-update', status: 'SKIP', reason: 'needs-user-shell' };
    }
    installerShellKind = selected.kind;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('needs-user-shell')) {
      return { row: 'self-update', status: 'SKIP', reason: 'needs-user-shell' };
    }
    return { row: 'self-update', status: 'FAIL', reason: message };
  }

  const prefix = join(workRoot, 'self-update-probe');
  const cliRoot = join(prefix, 'current', 'node_modules', 'elanous');
  mkdirSync(cliRoot, { recursive: true });
  const installJsonPath = join(prefix, 'install.json');
  const installJsonText = JSON.stringify({
    version: PROBE_FIXTURE_VERSION,
    source: `https://example.invalid/releases/download/v${PROBE_FIXTURE_VERSION}/elanous.tgz`,
  });
  // ps1-encoding: not-ps1 install metadata JSON
  writeFileSync(installJsonPath, installJsonText);
  // ps1-encoding: not-ps1 package metadata JSON
  writeFileSync(join(cliRoot, 'package.json'), JSON.stringify({ version: PROBE_FIXTURE_VERSION }));

  let writes = 0;
  const { runUpdateForInstallation } = await import('../../src/cli/self-update.js');
  const result = await runUpdateForInstallation(
    { dryRun: true, json: true },
    {
      cliRoot,
      release: {
        os: platform,
        out: { log() {}, error() {} },
        fetchInstaller: async () => {
          writes += 1;
          throw new Error('dry-run must not fetch installer');
        },
        run: () => {
          writes += 1;
          throw new Error('dry-run must not execute installer');
        },
      },
    },
  );
  if (readFileSync(installJsonPath, 'utf8') !== installJsonText) writes += 1;
  if (result.exitCode !== 0 || result.restarted || !result.reason.includes('dry-run') || writes !== 0) {
    return { row: 'self-update', status: 'FAIL', reason: `dry-run exit=${result.exitCode} writes=${writes}` };
  }
  return {
    row: 'self-update',
    status: 'PASS',
    reason: `dry-run version=${result.installedVersion ?? PROBE_FIXTURE_VERSION} shell=${installerShellKind} writes=0`,
  };
}

async function probeMingit(_workRoot: string, deps: ProbeDeps): Promise<ProbeRowResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') return { row: 'mingit', status: 'SKIP', reason: 'non-win32' };
  const gitPolicy = bundledGitPolicy();
  const shellDeps = effectiveShellDeps(deps);
  const env = shellDeps.env ?? {};

  const bundledRoot = env[gitPolicy.root]
    || (shellDeps.resourcesPath ? win32.join(shellDeps.resourcesPath, gitPolicy.dir) : '');
  const hasBundled = Boolean(
    bundledRoot
    && win32.isAbsolute(bundledRoot)
    && fileExistsWithShell(win32.join(bundledRoot, gitPolicy.git_rel), shellDeps)
    && fileExistsWithShell(win32.join(bundledRoot, gitPolicy.sh_rel), shellDeps),
  );

  const whichGit = shellDeps.which
    ? shellDeps.which('git.exe')
    : (typeof Bun !== 'undefined' ? Bun.which('git.exe', { PATH: env.PATH }) : null);
  const programFilesGit = env.ProgramFiles ? win32.join(env.ProgramFiles, 'Git', 'cmd', 'git.exe') : '';
  const hasSystemGit = Boolean(
    whichGit
    || (programFilesGit && fileExistsWithShell(programFilesGit, shellDeps)),
  );

  const sh = scriptShell(shellDeps);
  if (hasBundled) {
    if (!sh.found) return { row: 'mingit', status: 'FAIL', reason: 'bundled sh unresolved' };
    return { row: 'mingit', status: 'PASS', reason: 'source=bundled sh=ok' };
  }
  if (hasSystemGit || sh.found) {
    if (!sh.found) return { row: 'mingit', status: 'FAIL', reason: 'system git without sh' };
    return { row: 'mingit', status: 'PASS', reason: 'source=system sh=ok' };
  }
  return { row: 'mingit', status: 'SKIP', reason: 'git not found' };
}

async function probePlugin(workRoot: string): Promise<ProbeRowResult> {
  const { handlePluginsGet } = await import('../../src/nexus/api/plugins-market.js');
  const { installPlugin, removePlugin } = await import('../../src/plugins/install/plugin-install.js');
  const base = join(workRoot, 'plugin-probe');
  const source = join(base, 'source');
  const marketDir = join(base, 'markets');
  const market = join(marketDir, 'probe-market');
  const root = join(base, 'installed');
  mkdirSync(source, { recursive: true });
  mkdirSync(market, { recursive: true });

  // ps1-encoding: not-ps1 plugin manifest JSON
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({
    id: 'probe-demo',
    name: 'probe-demo',
    version: '1.0.0',
    main: './plugin.ts',
    capabilities: [],
  }));
  // ps1-encoding: not-ps1 TypeScript plugin stub
  writeFileSync(join(source, 'plugin.ts'), 'export default {}');

  const tgzBytes = packDirDeterministic(source);
  const artifactKey = 'probe-demo.tgz';
  // ps1-encoding: not-ps1 plugin archive bytes
  writeFileSync(join(market, artifactKey), tgzBytes);
  const indexBytes = Buffer.from(JSON.stringify({
    name: 'probe-market',
    interface: { displayName: 'Probe Market' },
    sequence: 1,
    plugins: [{
      name: 'probe-demo',
      version: '1.0.0',
      source: { source: 'local', path: 'source' },
      artifact: {
        key: artifactKey,
        bytes: tgzBytes.length,
        sha256: createHash('sha256').update(tgzBytes).digest('hex'),
      },
      'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } },
    }],
  }));
  const keys = generateIndexKeyPair();
  // ps1-encoding: not-ps1 marketplace JSON
  writeFileSync(join(market, 'marketplace.json'), indexBytes);
  // ps1-encoding: not-ps1 index signature
  writeFileSync(join(market, 'index.sig'), signIndex(indexBytes, keys.privateKeyPem, keys.keyId));

  const installed = await installPlugin('probe-demo@probe-market', {
    root,
    marketDir,
    configPath: join(base, 'config.json'),
    trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }],
    yes: true,
    fetcher: (async () => { throw new Error('offline local tgz probe'); }) as unknown as typeof fetch,
  });

  const beforeResp = handlePluginsGet(new Request('https://probe.invalid/v1/plugins'), { noAuth: true }, root);
  if (beforeResp.status !== 200) {
    return { row: 'plugin', status: 'FAIL', reason: `menu query status=${beforeResp.status}` };
  }
  const beforeRows = await beforeResp.json() as InstalledPlugin[];
  if (beforeRows.length !== 1 || beforeRows[0]?.name !== installed.name) {
    return { row: 'plugin', status: 'FAIL', reason: `menu rows=${beforeRows.length}` };
  }

  const removed = removePlugin(installed.name, root);
  const afterResp = handlePluginsGet(new Request('https://probe.invalid/v1/plugins'), { noAuth: true }, root);
  const afterRows = await afterResp.json() as InstalledPlugin[];
  if (removed !== 1 || afterRows.length !== 0) {
    return { row: 'plugin', status: 'FAIL', reason: `removed=${removed} remaining=${afterRows.length}` };
  }
  return {
    row: 'plugin',
    status: 'PASS',
    reason: `installed=1 menu=${beforeRows.length} removed=${removed} remaining=${afterRows.length}`,
  };
}

async function probeLogon(workRoot: string, deps: ProbeDeps): Promise<ProbeRowResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') return { row: 'logon', status: 'SKIP', reason: 'non-win32' };
  const { loadDaemonResidentPolicy, resolveWindowsLogonEnvironment, installWindowsLogonTask } = await import('../../src/nexus/install/windows-logon.js');
  const policy = loadDaemonResidentPolicy();
  const localAppData = join(workRoot, 'logon-probe');
  const shimRelParts = policy.shim.split('\\');
  const shimPath = join(localAppData, policy.installPrefix, ...shimRelParts);
  mkdirSync(join(localAppData, policy.installPrefix, ...shimRelParts.slice(0, -1)), { recursive: true });
  // ps1-encoding: not-ps1 batch shim fixture
  writeFileSync(shimPath, [
    '@echo off',
    'rem elanous-wrapper',
    '"C:\\probe\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*',
    '',
  ].join('\r\n'));

  // Only a test supplying its own executor can exercise registration. Never use the OS default.
  const control = deps.logonControl;
  const options = {
    platformOverride: platform,
    localAppData,
    policy,
    runCli: (async (argv, opts) => {
      deps.onSchtasksAttempt?.(argv);
      if (!control) throw new Error('unexpected schtasks attempt');
      return control.runCli(argv, opts);
    }) satisfies RunCli,
  };
  if (control?.dryRun === false) {
    const result = await installWindowsLogonTask(options);
    return { row: 'logon', status: result.outcome === 'installed' ? 'PASS' : 'FAIL', reason: result.outcome };
  }
  const resolved = resolveWindowsLogonEnvironment(options);
  if (resolved.taskName !== policy.taskName || resolved.trigger !== 'ONLOGON' || resolved.runLevel !== 'LIMITED') {
    return { row: 'logon', status: 'FAIL', reason: 'policy plan mismatch' };
  }
  if (!resolved.taskRun.includes('nexus run')) {
    return { row: 'logon', status: 'FAIL', reason: 'task command missing nexus run' };
  }
  return {
    row: 'logon',
    status: 'PASS',
    reason: `dry-run task=${resolved.taskName} trigger=${resolved.trigger} run-level=${resolved.runLevel} registered=0`,
  };
}

export async function runProbeRow(row: ProbeRowName, deps: ProbeDeps = {}): Promise<ProbeRowResult> {
  const ownsTempDir = !deps.workRoot;
  const workRoot = deps.workRoot ?? mkdtempSync(join(safeTmpBase(), `win-live-row-${row}-`));
  const generatedSecrets: string[] = [];
  try {
    let raw: ProbeRowResult;
    switch (row) {
      case 'caps':
        raw = await probeCaps(workRoot, deps);
        break;
      case 'vault-dpapi':
        raw = await probeVaultDpapi(workRoot, deps, generatedSecrets);
        break;
      case 'path-bridge':
        raw = await probePathBridge(workRoot, deps);
        break;
      case 'self-update':
        raw = await probeSelfUpdate(workRoot, deps);
        break;
      case 'mingit':
        raw = await probeMingit(workRoot, deps);
        break;
      case 'plugin':
        raw = await probePlugin(workRoot);
        break;
      case 'logon':
        raw = await probeLogon(workRoot, deps);
        break;
    }
    const redact = collectRedactValues(deps, generatedSecrets);
    return { row: raw.row, status: raw.status, reason: sanitizeProbeReason(raw.reason, redact) };
  } catch (error) {
    const redact = collectRedactValues(deps, generatedSecrets);
    const message = error instanceof Error ? error.message : String(error);
    return { row, status: 'FAIL', reason: sanitizeProbeReason(message, redact) };
  } finally {
    if (ownsTempDir && !deps.keepTempDir) {
      rmSync(workRoot, { recursive: true, force: true });
    }
  }
}

export async function runProbeSweep(deps: ProbeDeps = {}): Promise<ProbeSweepResult> {
  const ownsTempDir = !deps.workRoot;
  const tempDir = deps.workRoot ?? mkdtempSync(join(safeTmpBase(), 'win-native-live-sweep-'));
  const rows: ProbeRowResult[] = [];
  const lines: string[] = [];
  let pass = 0;
  let fail = 0;
  let skip = 0;
  const redact = collectRedactValues(deps);

  try {
    for (const row of PROBE_ROWS) {
      const result = await runProbeRow(row, { ...deps, workRoot: tempDir, keepTempDir: true });
      rows.push(result);
      if (result.status === 'PASS') pass += 1;
      else if (result.status === 'FAIL') fail += 1;
      else skip += 1;
      lines.push(formatProbeLine(result, redact));
    }
  } finally {
    if (ownsTempDir && !deps.keepTempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  const summary = formatSummaryLine({ pass, fail, skip });
  lines.push(summary);
  const tempDirCleaned = ownsTempDir && !deps.keepTempDir ? !existsSync(tempDir) : false;
  return { rows, lines, summary, pass, fail, skip, tempDir, tempDirCleaned };
}

function isProbeRowName(value: string): value is ProbeRowName {
  return (PROBE_ROWS as readonly string[]).includes(value);
}

if (import.meta.main) {
  const arg = process.argv[2] ?? '';
  if (arg === '--all') {
    const sweep = await runProbeSweep();
    for (const line of sweep.lines) console.log(line);
    process.exit(sweep.fail > 0 ? 1 : 0);
  }
  if (!isProbeRowName(arg)) {
    console.log('FAIL caps (unknown probe row)');
    process.exit(1);
  }
  const workRoot = process.env.PROBE_WORK_ROOT;
  const result = await runProbeRow(arg, workRoot ? { workRoot } : {});
  console.log(formatProbeLine(result, collectRedactValues({})));
  process.exit(result.status === 'FAIL' ? 1 : 0);
}
