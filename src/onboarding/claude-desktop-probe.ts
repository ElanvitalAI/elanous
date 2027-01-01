import { psQuote } from '../platform/ps-quote.js';
import { spawnWindowsPowerShell } from '../platform/win-powershell-child.cjs';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import { spawnSync } from 'node:child_process';

export type ClaudeDesktopFlavor = 'exe' | 'msix' | 'mac' | 'none';
export type SignedInEvidence = 'signed-in' | 'not-signed-in' | 'unknown';
export type ConfigStatus = 'missing' | 'ok' | 'unparsable';

export interface ClaudeDesktopThirdPartyInfo {
  configured: boolean;
  provider: string | null;
  baseUrlHost: string | null;
}

export interface ClaudeDesktopProbeResult {
  installed: boolean;
  flavor: ClaudeDesktopFlavor;
  installPath: string | null;
  version: string | null;
  configPaths: string[];
  activeConfigPath: string | null;
  configStatus: ConfigStatus;
  fixable?: boolean;
  mcpServers: string[];
  thirdParty: ClaudeDesktopThirdPartyInfo;
  plaintextKeyOnDisk: boolean;
  plaintextKeySources: string[];
  signedInEvidence: SignedInEvidence;
  unmeasured?: boolean;
  human?: string;
}

export interface ClaudeDesktopProbeFs {
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding: 'utf8'): string;
  readdirSync(path: string): string[];
  isDirectory?(path: string): boolean;
}

export interface ClaudeDesktopProbeExecResult {
  status: number | null;
  stdout?: string;
  error?: unknown;
}

export interface ClaudeDesktopProbeDeps {
  platform?: NodeJS.Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  fs?: ClaudeDesktopProbeFs;
  exec?: (command: string, args: readonly string[], env?: NodeJS.ProcessEnv) => ClaudeDesktopProbeExecResult;
}

const DEFAULT_FS: ClaudeDesktopProbeFs = {
  existsSync: (p) => existsSync(p),
  readFileSync: (p, enc) => readFileSync(p, enc),
  readdirSync: (p) => readdirSync(p),
  isDirectory: (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
};

function defaultExec(command: string, args: readonly string[], env?: NodeJS.ProcessEnv): ClaudeDesktopProbeExecResult {
  try {
    const res = spawnSync(command, [...args], {
      env,
      encoding: 'utf8',
      timeout: 5_000,
      maxBuffer: 64 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { status: res.status, stdout: res.stdout, error: res.error };
  } catch (error) {
    return { status: null, error };
  }
}

function safeIsDir(fs: ClaudeDesktopProbeFs, p: string): boolean {
  if (!fs.existsSync(p)) return false;
  if (fs.isDirectory) return fs.isDirectory(p);
  return true;
}

function safeReadDir(fs: ClaudeDesktopProbeFs, p: string): string[] {
  try {
    return fs.readdirSync(p);
  } catch {
    return [];
  }
}

function extractUrlHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.host || null;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Extract only non-secret 3P gateway metadata (configured, provider, baseUrlHost).
 * Never reads or forwards apiKey, token, bearer, headers, or URL credentials/query.
 */
function parseThirdParty(root: Record<string, unknown>): ClaudeDesktopThirdPartyInfo {
  const candidates = [
    asRecord(root.thirdPartyInference),
    asRecord(root.thirdParty),
    asRecord(root.inference),
    asRecord(root.gateway),
    root,
  ].filter((c): c is Record<string, unknown> => c !== null);

  for (const obj of candidates) {
    const rawProvider = obj.provider ?? obj.apiProvider ?? obj.format;
    const provider = typeof rawProvider === 'string' && rawProvider.trim() ? rawProvider.trim() : null;
    const rawUrl = obj.baseUrl ?? obj.base_url ?? obj.gatewayUrl ?? obj.anthropicBaseUrl ?? obj.endpoint ?? obj.url;
    const baseUrlHost = extractUrlHost(rawUrl);
    const enabledFlag = obj.enabled === true || obj.configured === true;
    if (enabledFlag || provider !== null || baseUrlHost !== null) {
      return {
        configured: obj.enabled === false ? false : Boolean(enabledFlag || baseUrlHost || provider),
        provider,
        baseUrlHost,
      };
    }
  }

  return { configured: false, provider: null, baseUrlHost: null };
}

const SECRET_FIELD_NAME_RE =
  /^(?:api[_-]?key|x[-_]api[-_]key|bearer[_-]?token|auth(?:orization)?|access[_-]?token|secret(?:[_-]?key)?|token|password|anthropic[_-]?api[_-]?key)$|(?:api[_-]?key|bearer[_-]?token|grant[_-]?token|access[_-]?token|secret|password)/i;

const SECRET_HEADER_NAME_RE = /^(?:authorization|x-api-key|api-key|x-auth-token)$/i;

const URL_FIELD_KEYS = ['baseUrl', 'base_url', 'gatewayUrl', 'anthropicBaseUrl', 'endpoint', 'url'] as const;

function isEnvReference(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  return (
    /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(trimmed)
    || /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)
    || /^%[A-Za-z_][A-Za-z0-9_]*%$/.test(trimmed)
  );
}

function looksLikePlaintextKey(value: string): boolean {
  const trimmed = value.trim();
  return /^(?:sk-ant-|sk-[A-Za-z0-9_-]{12,}|bearer\s+\S+)/i.test(trimmed);
}

/**
 * Report structural locations of any plaintext credentials stored on disk in
 * claude_desktop_config.json. Never copies, returns, or logs secret values.
 */
function detectPlaintextKeySources(root: Record<string, unknown>): string[] {
  const sources = new Set<string>();

  const scanContainer = (obj: Record<string, unknown>, prefix: string) => {
    for (const [key, val] of Object.entries(obj)) {
      if (typeof val === 'string' && !isEnvReference(val)) {
        if (SECRET_FIELD_NAME_RE.test(key) || looksLikePlaintextKey(val)) {
          sources.add(prefix ? `${prefix}.${key}` : key);
        }
      }
    }

    const headers = asRecord(obj.headers);
    if (headers) {
      for (const [headerKey, headerVal] of Object.entries(headers)) {
        if (
          typeof headerVal === 'string'
          && !isEnvReference(headerVal)
          && (SECRET_HEADER_NAME_RE.test(headerKey) || looksLikePlaintextKey(headerVal))
        ) {
          sources.add(prefix ? `${prefix}.headers.${headerKey}` : `headers.${headerKey}`);
        }
      }
    }

    for (const urlKey of URL_FIELD_KEYS) {
      const rawUrl = obj[urlKey];
      if (typeof rawUrl !== 'string' || !rawUrl.trim()) continue;
      try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.username || parsed.password) {
          sources.add(prefix ? `${prefix}.${urlKey}(userinfo)` : `${urlKey}(userinfo)`);
        }
        for (const [param, paramVal] of parsed.searchParams.entries()) {
          if (
            !isEnvReference(paramVal)
            && (SECRET_FIELD_NAME_RE.test(param) || looksLikePlaintextKey(paramVal))
          ) {
            sources.add(prefix ? `${prefix}.${urlKey}?${param}` : `${urlKey}?${param}`);
          }
        }
      } catch {
        // Ignore unparsable URL strings.
      }
    }
  };

  scanContainer(root, '');
  for (const sectionName of ['thirdPartyInference', 'thirdParty', 'inference', 'gateway'] as const) {
    const section = asRecord(root[sectionName]);
    if (section) scanContainer(section, sectionName);
  }

  const serversObj = asRecord(root.mcpServers);
  if (serversObj) {
    for (const [serverName, serverVal] of Object.entries(serversObj)) {
      const serverObj = asRecord(serverVal);
      if (!serverObj) continue;
      const envObj = asRecord(serverObj.env);
      if (envObj) {
        for (const [envKey, envVal] of Object.entries(envObj)) {
          if (
            typeof envVal === 'string'
            && !isEnvReference(envVal)
            && (SECRET_FIELD_NAME_RE.test(envKey) || looksLikePlaintextKey(envVal))
          ) {
            sources.add(`mcpServers.${serverName}.env.${envKey}`);
          }
        }
      }
      const headersObj = asRecord(serverObj.headers);
      if (headersObj) {
        for (const [headerKey, headerVal] of Object.entries(headersObj)) {
          if (
            typeof headerVal === 'string'
            && !isEnvReference(headerVal)
            && (SECRET_HEADER_NAME_RE.test(headerKey) || looksLikePlaintextKey(headerVal))
          ) {
            sources.add(`mcpServers.${serverName}.headers.${headerKey}`);
          }
        }
      }
    }
  }

  return [...sources];
}

function parseClaudeConfig(
  fs: ClaudeDesktopProbeFs,
  configPath: string | null,
): {
  configStatus: ConfigStatus;
  mcpServers: string[];
  thirdParty: ClaudeDesktopThirdPartyInfo;
  plaintextKeySources: string[];
} {
  const emptyThirdParty: ClaudeDesktopThirdPartyInfo = {
    configured: false,
    provider: null,
    baseUrlHost: null,
  };
  if (!configPath || !fs.existsSync(configPath)) {
    return { configStatus: 'missing', mcpServers: [], thirdParty: emptyThirdParty, plaintextKeySources: [] };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch {
    return { configStatus: 'unparsable', mcpServers: [], thirdParty: emptyThirdParty, plaintextKeySources: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { configStatus: 'unparsable', mcpServers: [], thirdParty: emptyThirdParty, plaintextKeySources: [] };
  }
  const root = asRecord(parsed);
  if (!root) {
    return { configStatus: 'unparsable', mcpServers: [], thirdParty: emptyThirdParty, plaintextKeySources: [] };
  }
  const serversObj = asRecord(root.mcpServers);
  const mcpServers = serversObj ? Object.keys(serversObj) : [];
  const thirdParty = parseThirdParty(root);
  const plaintextKeySources = detectPlaintextKeySources(root);
  return { configStatus: 'ok', mcpServers, thirdParty, plaintextKeySources };
}

export interface ClaudeDesktopDoctorRow {
  id: 'claude-desktop';
  status: 'ok' | 'fixable' | 'manual' | 'unknown';
  tier?: 'required' | 'optional';
  guide?: string;
  evidence: string;
  remedy?: string;
}

const CLAUDE_DESKTOP_GUIDE = 'https://claude.ai/download';

export function formatClaudeDesktopDoctorRow(probe: ClaudeDesktopProbeResult): ClaudeDesktopDoctorRow {
  if (probe.unmeasured) {
    return {
      id: 'claude-desktop',
      status: 'unknown',
      evidence: 'msix lookup unmeasured',
    };
  }
  if (!probe.installed) {
    return {
      id: 'claude-desktop',
      status: 'manual',
      tier: 'optional',
      guide: CLAUDE_DESKTOP_GUIDE,
      evidence: 'not installed',
      ...(probe.human ? { remedy: probe.human } : {}),
    };
  }

  const parts: string[] = [
    probe.version ? `${probe.flavor} v${probe.version}` : probe.flavor,
    ...(probe.installPath ? [probe.installPath] : []),
    `sign-in ${probe.signedInEvidence}`,
  ];
  if (probe.configStatus === 'unparsable') {
    parts.push(`config unparsable (${probe.activeConfigPath ?? 'unknown'})`);
  } else {
    parts.push(
      probe.mcpServers.length > 0
        ? `mcp: ${probe.mcpServers.join(', ')}`
        : 'mcp: none',
    );
    if (probe.thirdParty.configured) {
      const tp = [probe.thirdParty.provider, probe.thirdParty.baseUrlHost].filter(Boolean).join(' @ ');
      parts.push(`3p: ${tp || 'configured'}`);
    }
    if (probe.plaintextKeyOnDisk) {
      const src = probe.plaintextKeySources.length > 0
        ? ` (${probe.plaintextKeySources.join(', ')})`
        : '';
      parts.push(`plaintext key on disk${src}`);
    }
  }
  const evidence = parts.join(' · ');

  if (probe.configStatus === 'unparsable' || probe.plaintextKeyOnDisk) {
    return {
      id: 'claude-desktop',
      status: 'fixable',
      tier: 'optional',
      evidence,
      ...(probe.human ? { remedy: probe.human } : {}),
    };
  }
  if (probe.signedInEvidence === 'not-signed-in') {
    return {
      id: 'claude-desktop',
      status: 'manual',
      tier: 'optional',
      guide: CLAUDE_DESKTOP_GUIDE,
      evidence,
      ...(probe.human ? { remedy: probe.human } : {}),
    };
  }
  if (probe.signedInEvidence === 'unknown') {
    return {
      id: 'claude-desktop',
      status: 'unknown',
      tier: 'optional',
      evidence,
    };
  }
  return {
    id: 'claude-desktop',
    status: 'ok',
    tier: 'optional',
    evidence,
  };
}

const ACCOUNT_IDENTITY_KEYS = ['accountUuid', 'organizationUuid', 'userId', 'emailAddress', 'email'] as const;

function hasNonEmptyStringField(
  record: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return keys.some((key) => {
    const val = record[key];
    return typeof val === 'string' && val.trim().length > 0;
  });
}

function readAccountEvidence(
  fs: ClaudeDesktopProbeFs,
  userDataDir: string,
  pathJoin: (...paths: string[]) => string,
): SignedInEvidence | null {
  const accountFiles = [
    pathJoin(userDataDir, 'Preferences'),
    pathJoin(userDataDir, 'config.json'),
    pathJoin(userDataDir, 'account.json'),
  ];
  for (const filePath of accountFiles) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const record = asRecord(parsed);
      if (!record) continue;
      if (record.loggedIn === false || record.signedIn === false) return 'not-signed-in';
      if (record.loggedIn === true || record.signedIn === true) return 'signed-in';
      const accountObj = asRecord(record.oauthAccount) ?? asRecord(record.account);
      if (accountObj) {
        if (accountObj.signedIn === false || accountObj.loggedIn === false) return 'not-signed-in';
        if (
          accountObj.signedIn === true
          || accountObj.loggedIn === true
          || hasNonEmptyStringField(accountObj, ACCOUNT_IDENTITY_KEYS)
        ) {
          return 'signed-in';
        }
      }
      if (hasNonEmptyStringField(record, ['accountUuid', 'organizationUuid', 'userId'])) {
        return 'signed-in';
      }
    } catch {
      // Ignore unreadable or non-JSON metadata files.
    }
  }
  return null;
}

function detectSessionEvidence(
  fs: ClaudeDesktopProbeFs,
  userDataDir: string | null,
  pathJoin: (...paths: string[]) => string,
): SignedInEvidence {
  if (!userDataDir || !safeIsDir(fs, userDataDir)) {
    return 'not-signed-in';
  }
  const entries = safeReadDir(fs, userDataDir);
  if (entries.length === 0) {
    return 'not-signed-in';
  }
  const accountEvidence = readAccountEvidence(fs, userDataDir, pathJoin);
  if (accountEvidence !== null) {
    return accountEvidence;
  }
  return 'unknown';
}

type MsixPackageLookup =
  | { kind: 'found'; version: string }
  | { kind: 'empty' }
  | { kind: 'unmeasured' };

function detectMsixPackageVersion(
  exec: NonNullable<ClaudeDesktopProbeDeps['exec']>,
): MsixPackageLookup {
  try {
    const res = spawnWindowsPowerShell(exec, [
      '-NoProfile',
      '-Command',
      '(Get-AppxPackage -Name "*Claude*").Version | Select-Object -First 1',
    ]);
    if (res.error || res.status !== 0) {
      return { kind: 'unmeasured' };
    }
    const ver = res.stdout?.trim();
    return ver ? { kind: 'found', version: ver } : { kind: 'empty' };
  } catch {
    return { kind: 'unmeasured' };
  }
}

function detectWindowsVersion(
  exec: NonNullable<ClaudeDesktopProbeDeps['exec']>,
  flavor: 'exe' | 'msix',
  installPath: string | null,
  msixVersion: string | null,
): string | null {
  if (flavor === 'msix') {
    return msixVersion;
  }
  if (installPath) {
    const res = spawnWindowsPowerShell(exec, [
      '-NoProfile',
      '-Command',
      `(Get-Item ${psQuote(installPath)}).VersionInfo.ProductVersion`,
    ]);
    const ver = res.status === 0 ? res.stdout?.trim() : undefined;
    if (ver) return ver;
  }
  return null;
}

function detectMacVersion(
  fs: ClaudeDesktopProbeFs,
  exec: NonNullable<ClaudeDesktopProbeDeps['exec']>,
  appPath: string,
): string | null {
  const plistPath = join(appPath, 'Contents', 'Info.plist');
  if (fs.existsSync(plistPath)) {
    try {
      const plist = fs.readFileSync(plistPath, 'utf8');
      const match = plist.match(
        /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/,
      );
      if (match?.[1]?.trim()) return match[1].trim();
    } catch {
      // Fall back to defaults read below.
    }
  }
  const res = exec('defaults', ['read', join(appPath, 'Contents', 'Info'), 'CFBundleShortVersionString']);
  const ver = res.status === 0 ? res.stdout?.trim() : undefined;
  return ver || null;
}

export function probeClaudeDesktop(deps: ClaudeDesktopProbeDeps = {}): ClaudeDesktopProbeResult {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const home = deps.home ?? env.USERPROFILE ?? env.HOME ?? homedir();
  const fs = deps.fs ?? DEFAULT_FS;
  const exec = deps.exec ?? defaultExec;

  if (platform === 'darwin') {
    const macAppCandidates = ['/Applications/Claude.app', join(home, 'Applications', 'Claude.app')];
    const installPath = macAppCandidates.find((p) => fs.existsSync(p)) ?? null;
    const installed = installPath !== null;
    const userDataDir = join(home, 'Library', 'Application Support', 'Claude');
    const macConfigPath = join(userDataDir, 'claude_desktop_config.json');
    const configPaths = [macConfigPath];
    const activeConfigPath = installed ? macConfigPath : null;
    const parsedConfigPath = fs.existsSync(macConfigPath) ? macConfigPath : null;
    const { configStatus, mcpServers, thirdParty, plaintextKeySources } = parseClaudeConfig(fs, parsedConfigPath);
    const plaintextKeyOnDisk = plaintextKeySources.length > 0;
    const version = installed && installPath ? detectMacVersion(fs, exec, installPath) : null;
    const signedInEvidence: SignedInEvidence = installed
      ? detectSessionEvidence(fs, userDataDir, join)
      : 'not-signed-in';

    let human: string | undefined;
    let fixable: boolean | undefined;
    if (!installed) {
      human = 'Install Claude Desktop: brew install --cask claude (or https://claude.ai/download)';
    } else if (configStatus === 'unparsable') {
      fixable = true;
      human = `claude_desktop_config.json is unparsable; back up ${activeConfigPath} and repair JSON`;
    } else if (plaintextKeyOnDisk) {
      fixable = true;
      human = `Plaintext key found on disk in ${activeConfigPath} (${plaintextKeySources.join(', ')}); back up and remove plaintext keys, then deliver instructor grant via relay MCP or 3P gateway`;
    } else if (signedInEvidence === 'not-signed-in') {
      human = 'Launch Claude Desktop and sign in to your account';
    }

    return {
      installed,
      flavor: installed ? 'mac' : 'none',
      installPath,
      version,
      configPaths,
      activeConfigPath,
      configStatus,
      ...(fixable ? { fixable: true } : {}),
      mcpServers,
      thirdParty,
      plaintextKeyOnDisk,
      plaintextKeySources,
      signedInEvidence,
      ...(human ? { human } : {}),
    };
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? win32.join(home, 'AppData', 'Local');
    const appData = env.APPDATA ?? win32.join(home, 'AppData', 'Roaming');

    const exeUserDataDir = win32.join(appData, 'Claude');
    const exeConfigPath = win32.join(exeUserDataDir, 'claude_desktop_config.json');

    const packagesDir = win32.join(localAppData, 'Packages');
    const msixPackageName = safeIsDir(fs, packagesDir)
      ? safeReadDir(fs, packagesDir).find((entry) => /^Claude_/i.test(entry)) ?? null
      : null;

    const msixUserDataDir = msixPackageName
      ? win32.join(packagesDir, msixPackageName, 'LocalCache', 'Roaming', 'Claude')
      : null;
    const msixConfigPath = msixUserDataDir
      ? win32.join(msixUserDataDir, 'claude_desktop_config.json')
      : null;

    const configPaths = msixConfigPath ? [msixConfigPath, exeConfigPath] : [exeConfigPath];

    const exeCandidates = [
      win32.join(localAppData, 'AnthropicClaude', 'claude.exe'),
      win32.join(localAppData, 'Programs', 'claude-desktop', 'Claude.exe'),
      win32.join(env.ProgramFiles ?? 'C:\\Program Files', 'Claude', 'Claude.exe'),
    ];
    const exeInstallPath = exeCandidates.find((p) => fs.existsSync(p)) ?? null;

    const msixLookup: MsixPackageLookup | null = msixPackageName ? detectMsixPackageVersion(exec) : null;
    const msixVersion = msixLookup?.kind === 'found' ? msixLookup.version : null;

    let flavor: ClaudeDesktopFlavor = 'none';
    let installPath: string | null = null;
    let activeUserDataDir: string | null = null;
    let activeConfigPath: string | null = null;

    if (msixPackageName && msixVersion !== null && msixUserDataDir && msixConfigPath) {
      // MSIX wins only when the Store package is actually installed, not for leftover data dirs.
      flavor = 'msix';
      installPath = win32.join(packagesDir, msixPackageName);
      activeUserDataDir = msixUserDataDir;
      activeConfigPath = msixConfigPath;
    } else if (exeInstallPath) {
      flavor = 'exe';
      installPath = exeInstallPath;
      activeUserDataDir = exeUserDataDir;
      activeConfigPath = exeConfigPath;
    }

    const msixUnmeasured = flavor === 'none' && msixLookup?.kind === 'unmeasured';
    const installed = flavor !== 'none';
    const parsedConfigPath = activeConfigPath && fs.existsSync(activeConfigPath) ? activeConfigPath : null;
    const { configStatus, mcpServers, thirdParty, plaintextKeySources } = parseClaudeConfig(fs, parsedConfigPath);
    const plaintextKeyOnDisk = plaintextKeySources.length > 0;
    const version =
      flavor === 'msix' || flavor === 'exe' ? detectWindowsVersion(exec, flavor, installPath, msixVersion) : null;
    const signedInEvidence: SignedInEvidence = installed
      ? detectSessionEvidence(fs, activeUserDataDir, win32.join)
      : msixUnmeasured
        ? 'unknown'
        : 'not-signed-in';

    let human: string | undefined;
    let fixable: boolean | undefined;
    if (msixUnmeasured) {
      human = undefined;
    } else if (!installed) {
      human = 'Install Claude Desktop: winget install Anthropic.Claude (or https://claude.ai/download)';
    } else if (configStatus === 'unparsable') {
      fixable = true;
      human = `claude_desktop_config.json is unparsable; back up ${activeConfigPath} and repair JSON`;
    } else if (plaintextKeyOnDisk) {
      fixable = true;
      human = `Plaintext key found on disk in ${activeConfigPath} (${plaintextKeySources.join(', ')}); back up and remove plaintext keys, then deliver instructor grant via relay MCP or 3P gateway`;
    } else if (signedInEvidence === 'not-signed-in') {
      human = 'Launch Claude Desktop and sign in to your account';
    }

    return {
      installed,
      flavor,
      installPath,
      version,
      configPaths,
      activeConfigPath: installed ? activeConfigPath : null,
      configStatus,
      ...(fixable ? { fixable: true } : {}),
      mcpServers,
      thirdParty,
      plaintextKeyOnDisk,
      plaintextKeySources,
      signedInEvidence,
      ...(msixUnmeasured ? { unmeasured: true } : {}),
      ...(human ? { human } : {}),
    };
  }

  return {
    installed: false,
    flavor: 'none',
    installPath: null,
    version: null,
    configPaths: [],
    activeConfigPath: null,
    configStatus: 'missing',
    mcpServers: [],
    thirdParty: { configured: false, provider: null, baseUrlHost: null },
    plaintextKeyOnDisk: false,
    plaintextKeySources: [],
    signedInEvidence: 'not-signed-in',
    human: 'Claude Desktop is supported on Windows and macOS (https://claude.ai/download)',
  };
}
