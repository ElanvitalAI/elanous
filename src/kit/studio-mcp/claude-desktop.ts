// kit/studio-mcp — register/remove the shared elanous-studio MCP server in Claude Desktop's claude_desktop_config.json.
//
// Server specification comes exclusively from studioServerSpec() (shared with Codex, zero copy): command, args, env only
// (no API keys, tokens, or credit text). Every other top-level key and every other MCP server entry stays byte-for-byte
// intact across connect and disconnect, including CRLF line endings, indentation, and UTF-8 BOM.
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, win32 } from 'node:path';
import studioPolicy from '../../../graphs/policies/studio-mcp.yaml';
import {
  studioMcpPolicy,
  studioServerKey,
  studioServerSpec,
  type StudioLocale,
  type StudioOwner,
  type StudioText,
} from './connect.js';

export type ClaudeConnectRefusal = 'not-installed' | 'server-key-taken' | 'server-edited' | 'config-error';
export type ClaudeDesktopFlavor = 'darwin' | 'win32' | 'msix' | 'none';
export type ClaudeWin32ResolutionStep = 'msix-config-file' | 'standard-config-file' | 'msix-config-dir' | 'standard-config-dir';
export type ClaudeResolutionStep =
  | ClaudeWin32ResolutionStep
  | 'standard-install'
  | 'msix-install'
  | 'darwin-install'
  | 'darwin-config-dir'
  | 'none';

export interface ClaudeDesktopPolicy {
  config_filename: string;
  state_file_prefix: string;
  download_url: string;
  write_retry_attempts: number;
  write_retry_delay_ms: number;
  concurrent_write_retries: number;
  win32_resolution_order: ClaudeWin32ResolutionStep[];
  config_dirs: Record<'darwin' | 'win32', string[]>;
  msix_packages_dir: string;
  msix_package_prefix: string;
  msix_config_subpath: string;
  msix_install_paths: string[];
  install_paths: Record<'darwin' | 'win32', string[]>;
  refusals: Record<ClaudeConnectRefusal, StudioText>;
}

export const claudeDesktopPolicy = (studioPolicy as { claude_desktop: ClaudeDesktopPolicy }).claude_desktop;

export interface ClaudeDesktopFs {
  existsSync(path: string): boolean;
  statSync(path: string): { isDirectory(): boolean };
  lstatSync(path: string): { isSymbolicLink(): boolean };
  isDirectory(path: string): boolean;
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
  writeFileSync(path: string, data: string, options?: { mode?: number }): void;
  renameSync(oldPath: string, newPath: string): void;
  mkdirSync(path: string, options?: { recursive?: boolean }): void;
  rmSync(path: string, options?: { force?: boolean }): void;
  accessSync(path: string, mode?: number): void;
}

export interface ClaudeDesktopDeps {
  home?: string;
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional root prefix for absolute policy install paths (e.g. '/Applications/Claude.app') in isolated tests. */
  systemRoot?: string;
  fs?: Partial<ClaudeDesktopFs>;
  /** Injectable wait hook for atomic-rename retry backoff in tests. */
  wait?: (ms: number) => void;
}

export interface ClaudeDesktopResolution {
  installed: boolean;
  flavor: ClaudeDesktopFlavor;
  step: ClaudeResolutionStep;
  configDir: string | null;
  configPath: string | null;
  statePath: string | null;
  installPath: string | null;
}

export interface ClaudeMcpServerEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export type ClaudeMcpStatus =
  | { status: 'not-installed' | 'disconnected' | 'manual-config' | 'config-error' }
  | { status: 'connected'; activeOwner: StudioOwner | 'unknown'; owners: readonly StudioOwner[] };

export interface ClaudeStatusDeps {
  kitDeps?: ClaudeDesktopDeps;
}

export interface ClaudeConnectDeps {
  kitDeps?: ClaudeDesktopDeps;
  command: string;
  entry: string;
  seatsPath?: string;
  locale?: StudioLocale;
}

export interface ClaudeDisconnectDeps {
  kitDeps?: ClaudeDesktopDeps;
  locale?: StudioLocale;
}

export type ClaudeConnectResult =
  | { ok: true; changed: boolean; owners: StudioOwner[] }
  | { ok: false; code: ClaudeConnectRefusal; message: string; owners: StudioOwner[] };

export type ClaudeDisconnectResult =
  | { ok: true; restored: boolean; owners: StudioOwner[] }
  | { ok: false; code: ClaudeConnectRefusal; message: string; owners: StudioOwner[] };

interface ClaudeMcpState {
  v: 1;
  key: string;
  owners: StudioOwner[];
  original: 'absent' | 'present';
  entrySha: string;
  createdMcpServers?: boolean;
  emptyRootInterior?: string;
  emptyMcpServersInterior?: string;
  activeOwner?: StudioOwner;
  commands: Partial<Record<StudioOwner, string>>;
  requested?: Partial<Record<StudioOwner, string>>;
  seatsPaths?: Partial<Record<StudioOwner, string>>;
}

interface JsonObjectProp {
  key: string;
  keyStart: number;
  keyEnd: number;
  valueStart: number;
  valueEnd: number;
}

interface JsonObjectSpan {
  openBrace: number;
  closeBrace: number;
  properties: JsonObjectProp[];
}

const BOM = '\uFEFF';
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

const DEFAULT_FS: ClaudeDesktopFs = {
  existsSync: (p) => existsSync(p),
  statSync: (p) => statSync(p),
  lstatSync: (p) => lstatSync(p),
  isDirectory: (p) => {
    try { return statSync(p).isDirectory(); } catch { return false; }
  },
  readdirSync: (p) => readdirSync(p),
  readFileSync: (p, enc) => readFileSync(p, enc),
  writeFileSync: (p, data, opts) => writeFileSync(p, data, opts),
  renameSync: (from, to) => renameSync(from, to),
  mkdirSync: (p, opts) => mkdirSync(p, opts),
  rmSync: (p, opts) => rmSync(p, opts),
  accessSync: (p, mode) => accessSync(p, mode),
};

function defaultWait(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function missingFsEntry(path: string): never {
  const err = new Error(`ENOENT: no such file or directory, lstat '${path}'`) as NodeJS.ErrnoException;
  err.code = 'ENOENT';
  throw err;
}

function getFs(deps?: ClaudeDesktopDeps): ClaudeDesktopFs {
  if (!deps?.fs) return DEFAULT_FS;
  const injected = deps.fs;
  const statFn = injected.statSync ?? (injected.existsSync ? missingFsEntry : DEFAULT_FS.statSync);
  const lstatFn = injected.lstatSync ?? (injected.existsSync ? missingFsEntry : DEFAULT_FS.lstatSync);
  const isDirFn = injected.isDirectory ?? ((p: string) => {
    try { return statFn(p).isDirectory(); } catch { return false; }
  });
  return {
    ...DEFAULT_FS,
    ...injected,
    statSync: statFn,
    lstatSync: lstatFn,
    isDirectory: isDirFn,
  };
}

/** A Windows App Execution Alias (WindowsApps\*.exe) is a reparse point: existsSync/statSync fail with EACCES while
 *  lstatSync reports a link (elangram 12-16 실측). Only that exact shape counts — a broken symlink (stat ENOENT) does not. */
export function isWindowsAppExecutionAlias(fs: Pick<ClaudeDesktopFs, 'statSync' | 'lstatSync'>, path: string): boolean {
  try {
    fs.statSync(path);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EACCES') return false;
  }
  try {
    return fs.lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** An installed executable exists on disk; only MSIX alias candidates may also match as an App Execution Alias. */
export function hasClaudeInstallPath(
  fs: Pick<ClaudeDesktopFs, 'existsSync' | 'statSync' | 'lstatSync'>,
  path: string,
  options: { appExecutionAlias?: boolean } = {},
): boolean {
  if (fs.existsSync(path)) return true;
  return options.appExecutionAlias === true && isWindowsAppExecutionAlias(fs, path);
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((k) => record[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(',')}}`;
}

function hashEntry(value: unknown): string {
  return sha(canonicalJson(value));
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function assertOwner(owner: StudioOwner): void {
  if (!studioMcpPolicy.owners.includes(owner)) throw new Error('Unknown Studio MCP owner');
}

function isKnownOwner(value: unknown): value is StudioOwner {
  return typeof value === 'string' && studioMcpPolicy.owners.includes(value as StudioOwner);
}

function knownOwners(raw: readonly string[]): StudioOwner[] {
  return raw.filter((owner): owner is StudioOwner => studioMcpPolicy.owners.includes(owner as StudioOwner));
}

export function claudeRefusalMessage(code: ClaudeConnectRefusal, locale: StudioLocale = 'en'): string {
  return claudeDesktopPolicy.refusals[code][locale];
}

function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]|^\\\\/.test(value);
}

function pathOpsFor(base: string) {
  return isWindowsPath(base)
    ? { join: win32.join, dirname: win32.dirname, isAbsolute: win32.isAbsolute }
    : { join, dirname, isAbsolute };
}

function expandPolicyPath(
  template: string,
  vars: Readonly<Record<string, string | undefined>>,
  ops: ReturnType<typeof pathOpsFor>,
  systemRoot?: string,
): string | null {
  if (template.startsWith('/')) {
    const segs = template.slice(1).split('/').filter(Boolean);
    return systemRoot ? ops.join(systemRoot, ...segs) : `/${segs.join('/')}`;
  }
  const match = /^\{([A-Za-z0-9_]+)\}(?:\/(.*))?$/.exec(template);
  if (!match) return template;
  const base = vars[match[1]!];
  if (!base) return null;
  const rest = match[2] ? match[2].split('/').filter(Boolean) : [];
  return rest.length > 0 ? ops.join(base, ...rest) : base;
}

function safeIsDir(fs: ClaudeDesktopFs, path: string): boolean {
  if (!fs.existsSync(path)) return false;
  return fs.isDirectory(path);
}

function safeIsFile(fs: ClaudeDesktopFs, path: string): boolean {
  return fs.existsSync(path) && !fs.isDirectory(path);
}

function safeReadDir(fs: ClaudeDesktopFs, path: string): string[] {
  try {
    return fs.readdirSync(path);
  } catch {
    return [];
  }
}

/** Resolves Claude Desktop installation and active claude_desktop_config.json location from policy rules. */
export function resolveClaudeDesktop(deps: ClaudeDesktopDeps = {}): ClaudeDesktopResolution {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const home = nonEmpty(deps.home)
    ?? (platform === 'win32' ? nonEmpty(env.USERPROFILE) : undefined)
    ?? nonEmpty(env.HOME)
    ?? homedir();
  const fs = getFs(deps);
  const ops = pathOpsFor(home);

  if (platform === 'darwin') {
    const vars = { HOME: home };
    const configDir = expandPolicyPath(claudeDesktopPolicy.config_dirs.darwin[0]!, vars, ops, deps.systemRoot);
    const configPath = configDir ? ops.join(configDir, claudeDesktopPolicy.config_filename) : null;
    const statePath = configDir ? ops.join(configDir, `${claudeDesktopPolicy.state_file_prefix}${studioServerKey}.json`) : null;
    const installCandidates = claudeDesktopPolicy.install_paths.darwin
      .map((tpl) => expandPolicyPath(tpl, vars, ops, deps.systemRoot))
      .filter((p): p is string => p !== null);
    const installPath = installCandidates.find((p) => hasClaudeInstallPath(fs, p)) ?? null;
    const hasConfigDir = configDir !== null && safeIsDir(fs, configDir);
    const installed = installPath !== null || hasConfigDir;
    const step: ClaudeResolutionStep = installPath !== null ? 'darwin-install' : hasConfigDir ? 'darwin-config-dir' : 'none';
    return {
      installed,
      flavor: installed ? 'darwin' : 'none',
      step,
      configDir,
      configPath,
      statePath,
      installPath,
    };
  }

  if (platform === 'win32') {
    const localAppData = nonEmpty(env.LOCALAPPDATA) ?? ops.join(home, 'AppData', 'Local');
    const appData = nonEmpty(env.APPDATA) ?? ops.join(home, 'AppData', 'Roaming');
    const programFiles = nonEmpty(env.ProgramFiles)
      ?? nonEmpty(env.PROGRAMFILES)
      ?? (isWindowsPath(home) ? 'C:\\Program Files' : undefined);
    const vars = { HOME: home, APPDATA: appData, LOCALAPPDATA: localAppData, ProgramFiles: programFiles };

    const packagesDir = expandPolicyPath(claudeDesktopPolicy.msix_packages_dir, vars, ops, deps.systemRoot);
    const prefixLower = claudeDesktopPolicy.msix_package_prefix.toLowerCase();
    const subpathSegs = claudeDesktopPolicy.msix_config_subpath.split('/').filter(Boolean);
    const msixPackages = packagesDir && safeIsDir(fs, packagesDir)
      ? safeReadDir(fs, packagesDir)
        .filter((name) => name.toLowerCase().startsWith(prefixLower))
        .sort()
        .map((name) => ops.join(packagesDir, name))
        .filter((pkg) => safeIsDir(fs, pkg))
      : [];

    const stdConfigDir = expandPolicyPath(claudeDesktopPolicy.config_dirs.win32[0]!, vars, ops, deps.systemRoot);
    const stdConfigPath = stdConfigDir ? ops.join(stdConfigDir, claudeDesktopPolicy.config_filename) : null;
    const stdStatePath = stdConfigDir
      ? ops.join(stdConfigDir, `${claudeDesktopPolicy.state_file_prefix}${studioServerKey}.json`)
      : null;
    const msixInstallCandidates = (claudeDesktopPolicy.msix_install_paths ?? [])
      .map((tpl) => expandPolicyPath(tpl, vars, ops, deps.systemRoot))
      .filter((p): p is string => p !== null);
    const msixInstallSet = new Set(msixInstallCandidates.map((p) => p.toLowerCase()));
    const installCandidates = claudeDesktopPolicy.install_paths.win32
      .map((tpl) => expandPolicyPath(tpl, vars, ops, deps.systemRoot))
      .filter((p): p is string => p !== null);
    const stdInstallPath = installCandidates.find((p) => !msixInstallSet.has(p.toLowerCase()) && hasClaudeInstallPath(fs, p)) ?? null;
    const msixInstallPath = msixInstallCandidates.find((p) => hasClaudeInstallPath(fs, p, { appExecutionAlias: true })) ?? null;

    const stdResolution = (step: ClaudeResolutionStep, installPath: string | null = stdInstallPath ?? msixInstallPath): ClaudeDesktopResolution => ({
      installed: true,
      flavor: 'win32',
      step,
      configDir: stdConfigDir,
      configPath: stdConfigPath,
      statePath: stdStatePath,
      installPath,
    });

    const msixResolution = (pkg: string, step: ClaudeResolutionStep, installPath: string = pkg): ClaudeDesktopResolution => {
      const dir = ops.join(pkg, ...subpathSegs);
      return {
        installed: true,
        flavor: 'msix',
        step,
        configDir: dir,
        configPath: ops.join(dir, claudeDesktopPolicy.config_filename),
        statePath: ops.join(dir, `${claudeDesktopPolicy.state_file_prefix}${studioServerKey}.json`),
        installPath,
      };
    };

    for (const step of claudeDesktopPolicy.win32_resolution_order) {
      if (step === 'msix-config-file') {
        const pkg = msixPackages.find((p) => safeIsFile(fs, ops.join(p, ...subpathSegs, claudeDesktopPolicy.config_filename)));
        if (pkg) return msixResolution(pkg, 'msix-config-file');
      } else if (step === 'standard-config-file') {
        if (stdConfigPath && safeIsFile(fs, stdConfigPath)) {
          return stdResolution('standard-config-file');
        }
      } else if (step === 'msix-config-dir') {
        const pkg = msixPackages.find((p) => safeIsDir(fs, ops.join(p, ...subpathSegs)));
        // When no config file exists anywhere, a leftover MSIX LocalCache dir yields to an installed standard Claude.
        if (pkg && !(stdInstallPath !== null && msixInstallPath === null)) {
          return msixResolution(pkg, 'msix-config-dir');
        }
      } else if (step === 'standard-config-dir') {
        if (stdConfigDir && safeIsDir(fs, stdConfigDir)) {
          return stdResolution('standard-config-dir');
        }
      }
    }

    if (stdInstallPath) {
      return stdResolution('standard-install', stdInstallPath);
    }
    if (msixInstallPath) {
      const msixPkg = msixPackages[0];
      if (msixPkg) {
        return msixResolution(msixPkg, 'msix-install', msixInstallPath);
      }
      return {
        installed: true,
        flavor: 'msix',
        step: 'msix-install',
        configDir: null,
        configPath: null,
        statePath: null,
        installPath: msixInstallPath,
      };
    }
    return {
      installed: false,
      flavor: 'none',
      step: 'none',
      configDir: stdConfigDir,
      configPath: stdConfigPath,
      statePath: stdStatePath,
      installPath: null,
    };
  }

  return {
    installed: false,
    flavor: 'none',
    step: 'none',
    configDir: null,
    configPath: null,
    statePath: null,
    installPath: null,
  };
}

export function claudeDesktopConfigPath(deps: ClaudeDesktopDeps = {}): string | null {
  return resolveClaudeDesktop(deps).configPath;
}

function claudeServerEntry(
  command: string,
  entry: string,
  opts?: { seatsPath?: string; seatsPaths?: readonly string[] },
): ClaudeMcpServerEntry {
  const spec = studioServerSpec(command, entry, opts);
  const envEntries = Object.entries(spec.env ?? {});
  for (const [envKey] of envEntries) {
    if (!ENV_NAME_RE.test(envKey)) throw new Error('Invalid Studio MCP env variable name');
  }
  return {
    command: spec.command,
    args: [...spec.args],
    ...(envEntries.length > 0 ? { env: Object.fromEntries(envEntries) } : {}),
  };
}

function mergedSeatsPaths(owners: readonly StudioOwner[], seatsPaths: Partial<Record<StudioOwner, string>>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const owner of owners) {
    const p = seatsPaths[owner];
    if (p && !seen.has(p)) {
      seen.add(p);
      result.push(p);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Surgical JSON scanner & patcher (preserves every other key/server byte-for-byte)
// ---------------------------------------------------------------------------

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function skipWs(text: string, pos: number): number {
  while (pos < text.length) {
    const ch = text.charCodeAt(pos);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) pos++;
    else break;
  }
  return pos;
}

function skipJsonString(text: string, start: number): number {
  let pos = start + 1;
  while (pos < text.length) {
    const ch = text.charCodeAt(pos);
    if (ch === 92 /* \ */) {
      pos += 2;
      continue;
    }
    if (ch === 34 /* " */) return pos + 1;
    pos++;
  }
  throw new Error('Unterminated JSON string');
}

function skipJsonValue(text: string, start: number): number {
  const ch = text[start];
  if (ch === '"') return skipJsonString(text, start);
  if (ch === '{' || ch === '[') {
    let pos = start + 1;
    let depth = 1;
    while (pos < text.length && depth > 0) {
      const c = text[pos];
      if (c === '"') {
        pos = skipJsonString(text, pos);
        continue;
      }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') depth--;
      pos++;
    }
    if (depth !== 0) throw new Error('Unterminated JSON container');
    return pos;
  }
  let pos = start;
  while (pos < text.length) {
    const c = text[pos];
    if (c === ',' || c === '}' || c === ']' || c === ' ' || c === '\t' || c === '\n' || c === '\r') break;
    pos++;
  }
  return pos;
}

function scanJsonObject(text: string, openBrace: number): JsonObjectSpan {
  if (text[openBrace] !== '{') throw new Error('Expected JSON object');
  let pos = skipWs(text, openBrace + 1);
  const properties: JsonObjectProp[] = [];
  if (text[pos] === '}') return { openBrace, closeBrace: pos, properties };
  while (pos < text.length) {
    if (text[pos] !== '"') throw new Error('Expected property name');
    const keyStart = pos;
    const keyEnd = skipJsonString(text, pos);
    const key = JSON.parse(text.slice(keyStart, keyEnd)) as string;
    pos = skipWs(text, keyEnd);
    if (text[pos] !== ':') throw new Error('Expected colon');
    pos = skipWs(text, pos + 1);
    const valueStart = pos;
    const valueEnd = skipJsonValue(text, pos);
    properties.push({ key, keyStart, keyEnd, valueStart, valueEnd });
    pos = skipWs(text, valueEnd);
    if (text[pos] === ',') {
      pos = skipWs(text, pos + 1);
      continue;
    }
    if (text[pos] === '}') return { openBrace, closeBrace: pos, properties };
    throw new Error('Expected comma or closing brace');
  }
  throw new Error('Unterminated JSON object');
}

function detectEol(text: string, platform: NodeJS.Platform): string {
  if (text.includes('\r\n')) return '\r\n';
  if (text.includes('\n')) return '\n';
  return platform === 'win32' ? '\r\n' : '\n';
}

function detectIndentUnit(text: string): string {
  const match = /\r?\n([ \t]+)"/.exec(text);
  return match?.[1] ?? '  ';
}

function lineIndentAt(text: string, pos: number): string {
  const lastNl = text.lastIndexOf('\n', pos - 1);
  const lineStart = lastNl === -1 ? 0 : lastNl + 1;
  const slice = text.slice(lineStart, pos);
  const match = /^([ \t]*)/.exec(slice);
  return match?.[1] ?? '';
}

function formatJsonValue(value: unknown, singleLine: boolean, indentUnit: string, baseIndent: string, eol: string): string {
  if (singleLine) return JSON.stringify(value);
  return JSON.stringify(value, null, indentUnit).replace(/\n/g, `${eol}${baseIndent}`);
}

function patchInsertOrUpdateServer(
  raw: string | null,
  serverKey: string,
  entry: ClaudeMcpServerEntry,
  platform: NodeJS.Platform,
): { next: string; createdMcpServers: boolean; emptyRootInterior?: string; emptyMcpServersInterior?: string } {
  if (raw === null) {
    const eol = platform === 'win32' ? '\r\n' : '\n';
    const next = `${JSON.stringify({ mcpServers: { [serverKey]: entry } }, null, 2).replace(/\n/g, eol)}${eol}`;
    return { next, createdMcpServers: true };
  }

  const bom = raw.startsWith(BOM) ? BOM : '';
  const body = raw.slice(bom.length);
  const eol = detectEol(body, platform);
  const singleLine = !body.includes('\n') && !body.includes('\r');
  const indentUnit = detectIndentUnit(body);
  const rootOpen = skipWs(body, 0);
  const root = scanJsonObject(body, rootOpen);
  const mcpProp = root.properties.find((p) => p.key === 'mcpServers');

  let patchedBody: string;
  let createdMcpServers = false;
  let emptyRootInterior: string | undefined;
  let emptyMcpServersInterior: string | undefined;

  if (!mcpProp) {
    createdMcpServers = true;
    if (root.properties.length === 0) {
      emptyRootInterior = body.slice(root.openBrace + 1, root.closeBrace);
      if (singleLine) {
        patchedBody = `${body.slice(0, root.openBrace + 1)}"mcpServers":{${JSON.stringify(serverKey)}:${JSON.stringify(entry)}}${body.slice(root.closeBrace)}`;
      } else {
        const entryIndent = indentUnit + indentUnit;
        const formattedEntry = formatJsonValue(entry, false, indentUnit, entryIndent, eol);
        const closingIndent = lineIndentAt(body, root.closeBrace);
        patchedBody = `${body.slice(0, root.openBrace + 1)}${eol}${indentUnit}"mcpServers": {${eol}${entryIndent}${JSON.stringify(serverKey)}: ${formattedEntry}${eol}${indentUnit}}${eol}${closingIndent}${body.slice(root.closeBrace)}`;
      }
    } else {
      const lastProp = root.properties[root.properties.length - 1]!;
      if (singleLine) {
        const addition = `,"mcpServers":{${JSON.stringify(serverKey)}:${JSON.stringify(entry)}}`;
        patchedBody = `${body.slice(0, lastProp.valueEnd)}${addition}${body.slice(lastProp.valueEnd)}`;
      } else {
        const topIndent = lineIndentAt(body, lastProp.keyStart) || indentUnit;
        const entryIndent = topIndent + indentUnit;
        const formattedEntry = formatJsonValue(entry, false, indentUnit, entryIndent, eol);
        const addition = `,${eol}${topIndent}"mcpServers": {${eol}${entryIndent}${JSON.stringify(serverKey)}: ${formattedEntry}${eol}${topIndent}}`;
        patchedBody = `${body.slice(0, lastProp.valueEnd)}${addition}${body.slice(lastProp.valueEnd)}`;
      }
    }
  } else {
    const mcpObj = scanJsonObject(body, mcpProp.valueStart);
    const existingProp = mcpObj.properties.find((p) => p.key === serverKey);
    if (existingProp) {
      const entryIndent = lineIndentAt(body, existingProp.keyStart);
      const formattedEntry = formatJsonValue(entry, singleLine, indentUnit, entryIndent, eol);
      patchedBody = `${body.slice(0, existingProp.valueStart)}${formattedEntry}${body.slice(existingProp.valueEnd)}`;
    } else if (mcpObj.properties.length === 0) {
      emptyMcpServersInterior = body.slice(mcpObj.openBrace + 1, mcpObj.closeBrace);
      if (singleLine) {
        const inner = `${JSON.stringify(serverKey)}:${JSON.stringify(entry)}`;
        patchedBody = `${body.slice(0, mcpObj.openBrace + 1)}${inner}${body.slice(mcpObj.closeBrace)}`;
      } else {
        const mcpIndent = lineIndentAt(body, mcpProp.keyStart) || indentUnit;
        const entryIndent = mcpIndent + indentUnit;
        const formattedEntry = formatJsonValue(entry, false, indentUnit, entryIndent, eol);
        const inner = `${eol}${entryIndent}${JSON.stringify(serverKey)}: ${formattedEntry}${eol}${mcpIndent}`;
        patchedBody = `${body.slice(0, mcpObj.openBrace + 1)}${inner}${body.slice(mcpObj.closeBrace)}`;
      }
    } else {
      const lastEntry = mcpObj.properties[mcpObj.properties.length - 1]!;
      if (singleLine) {
        const addition = `,${JSON.stringify(serverKey)}:${JSON.stringify(entry)}`;
        patchedBody = `${body.slice(0, lastEntry.valueEnd)}${addition}${body.slice(lastEntry.valueEnd)}`;
      } else {
        const entryIndent = lineIndentAt(body, lastEntry.keyStart) || (indentUnit + indentUnit);
        const formattedEntry = formatJsonValue(entry, false, indentUnit, entryIndent, eol);
        const addition = `,${eol}${entryIndent}${JSON.stringify(serverKey)}: ${formattedEntry}`;
        patchedBody = `${body.slice(0, lastEntry.valueEnd)}${addition}${body.slice(lastEntry.valueEnd)}`;
      }
    }
  }

  // Safety validation: never emit invalid JSON.
  JSON.parse(patchedBody);
  return { next: `${bom}${patchedBody}`, createdMcpServers, emptyRootInterior, emptyMcpServersInterior };
}

function removeObjectProperty(body: string, obj: JsonObjectSpan, targetKey: string, emptyInterior = ''): string {
  const idx = obj.properties.findIndex((p) => p.key === targetKey);
  if (idx < 0) return body;
  if (obj.properties.length === 1) {
    return `${body.slice(0, obj.openBrace + 1)}${emptyInterior}${body.slice(obj.closeBrace)}`;
  }
  if (idx > 0) {
    const prev = obj.properties[idx - 1]!;
    const cur = obj.properties[idx]!;
    return `${body.slice(0, prev.valueEnd)}${body.slice(cur.valueEnd)}`;
  }
  const cur = obj.properties[0]!;
  const next = obj.properties[1]!;
  return `${body.slice(0, cur.keyStart)}${body.slice(next.keyStart)}`;
}

function patchRemoveServer(
  raw: string,
  serverKey: string,
  opts: { createdMcpServers?: boolean; emptyRootInterior?: string; emptyMcpServersInterior?: string; originalWasAbsent?: boolean },
): { action: 'delete' } | { action: 'write'; next: string } | { action: 'noop' } {
  const bom = raw.startsWith(BOM) ? BOM : '';
  const body = raw.slice(bom.length);
  const rootOpen = skipWs(body, 0);
  const root = scanJsonObject(body, rootOpen);
  const mcpProp = root.properties.find((p) => p.key === 'mcpServers');
  if (!mcpProp) return { action: 'noop' };
  const mcpObj = scanJsonObject(body, mcpProp.valueStart);
  const target = mcpObj.properties.find((p) => p.key === serverKey);
  if (!target) return { action: 'noop' };

  const otherServersCount = mcpObj.properties.length - 1;
  const otherRootKeysCount = root.properties.length - 1;

  if (opts.originalWasAbsent && otherServersCount === 0 && otherRootKeysCount === 0) {
    return { action: 'delete' };
  }

  let nextBody: string;
  if (opts.createdMcpServers && otherServersCount === 0) {
    nextBody = removeObjectProperty(body, root, 'mcpServers', opts.emptyRootInterior ?? '');
  } else {
    nextBody = removeObjectProperty(body, mcpObj, serverKey, opts.emptyMcpServersInterior ?? '');
  }

  // Safety validation: never emit invalid JSON.
  JSON.parse(nextBody);
  return { action: 'write', next: `${bom}${nextBody}` };
}

// ---------------------------------------------------------------------------
// File & sidecar state I/O
// ---------------------------------------------------------------------------

function readOrNull(fs: ClaudeDesktopFs, path: string): string | null {
  try {
    return fs.readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
}

function readState(fs: ClaudeDesktopFs, statePath: string): ClaudeMcpState | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<ClaudeMcpState>;
    if (parsed?.v !== 1 || parsed.key !== studioServerKey || !Array.isArray(parsed.owners)) return null;
    const owners = knownOwners((parsed.owners as unknown[]).filter((item): item is string => typeof item === 'string'));
    const commands: Partial<Record<StudioOwner, string>> = {};
    if (parsed.commands && typeof parsed.commands === 'object') {
      for (const [k, v] of Object.entries(parsed.commands)) {
        if (isKnownOwner(k) && typeof v === 'string') commands[k] = v;
      }
    }
    const requested: Partial<Record<StudioOwner, string>> = {};
    if (parsed.requested && typeof parsed.requested === 'object') {
      for (const [k, v] of Object.entries(parsed.requested)) {
        if (isKnownOwner(k) && typeof v === 'string') requested[k] = v;
      }
    }
    const seatsPaths: Partial<Record<StudioOwner, string>> = {};
    if (parsed.seatsPaths && typeof parsed.seatsPaths === 'object') {
      for (const [k, v] of Object.entries(parsed.seatsPaths)) {
        if (isKnownOwner(k) && typeof v === 'string') seatsPaths[k] = v;
      }
    }
    const activeOwner = isKnownOwner(parsed.activeOwner) && owners.includes(parsed.activeOwner)
      ? parsed.activeOwner
      : undefined;
    const original: ClaudeMcpState['original'] = parsed.original === 'absent' ? 'absent' : 'present';
    const entrySha = typeof parsed.entrySha === 'string' && parsed.entrySha.length > 0 ? parsed.entrySha : '';
    return {
      v: 1,
      key: studioServerKey,
      owners,
      original,
      entrySha,
      ...(parsed.createdMcpServers ? { createdMcpServers: true } : {}),
      ...(typeof parsed.emptyRootInterior === 'string' ? { emptyRootInterior: parsed.emptyRootInterior } : {}),
      ...(typeof parsed.emptyMcpServersInterior === 'string' ? { emptyMcpServersInterior: parsed.emptyMcpServersInterior } : {}),
      ...(activeOwner ? { activeOwner } : {}),
      commands,
      requested,
      seatsPaths,
    };
  } catch {
    return null;
  }
}

function writeAtomic(
  fs: ClaudeDesktopFs,
  path: string,
  text: string,
  wait: (ms: number) => void,
): void {
  const ops = pathOpsFor(path);
  fs.mkdirSync(ops.dirname(path), { recursive: true });
  // On POSIX, renameSync over a 0444 file inside a writable directory succeeds unless we verify W_OK first.
  if (fs.existsSync(path)) {
    fs.accessSync(path, constants.W_OK);
  }
  const tmp = `${path}.${process.pid}.eln-tmp`;
  const maxAttempts = Math.max(1, Math.min(100, Math.floor(claudeDesktopPolicy.write_retry_attempts)));
  const delayMs = Math.max(1, Math.min(1000, Math.floor(claudeDesktopPolicy.write_retry_delay_ms)));
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, path);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (attempt + 1 >= maxAttempts || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) {
          throw error;
        }
        wait(delayMs);
      }
    }
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort temp cleanup */ }
    throw error;
  }
}

function parseClaudeConfig(raw: string): { root: Record<string, unknown>; mcpServers: Record<string, unknown> | null } | null {
  try {
    const body = raw.startsWith(BOM) ? raw.slice(BOM.length) : raw;
    const parsed: unknown = JSON.parse(body);
    const root = asPlainObject(parsed);
    if (!root) return null;
    if (root.mcpServers === undefined) return { root, mcpServers: null };
    const mcpServers = asPlainObject(root.mcpServers);
    if (!mcpServers) return null;
    return { root, mcpServers };
  } catch {
    return null;
  }
}

function readRegisteredEntry(mcpServers: Record<string, unknown> | null): ClaudeMcpServerEntry | null {
  if (!mcpServers || !Object.hasOwn(mcpServers, studioServerKey)) return null;
  const raw = asPlainObject(mcpServers[studioServerKey]);
  if (!raw || typeof raw.command !== 'string') return null;
  const args = Array.isArray(raw.args) && raw.args.every((item): item is string => typeof item === 'string')
    ? raw.args
    : [];
  const envObj = asPlainObject(raw.env);
  const env: Record<string, string> | undefined = envObj
    ? Object.fromEntries(
      Object.entries(envObj).filter((pair): pair is [string, string] => typeof pair[1] === 'string'),
    )
    : undefined;
  return { command: raw.command, args, ...(env && Object.keys(env).length > 0 ? { env } : {}) };
}

function resolveActiveOwner(
  entry: ClaudeMcpServerEntry | null,
  state: ClaudeMcpState,
): StudioOwner | 'unknown' {
  if (state.owners.length === 1) return state.owners[0]!;
  if (!entry?.command) return 'unknown';
  if (state.owners.some((owner) => !state.commands[owner] && !state.requested?.[owner])) return 'unknown';
  const matched = state.owners.filter((owner) => state.commands[owner] === entry.command);
  if (matched.length === 1) return matched[0]!;
  if (matched.length > 1) {
    return state.activeOwner && matched.includes(state.activeOwner) ? state.activeOwner : 'unknown';
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Public API: claudeStatus · connectClaude · disconnectClaude
// ---------------------------------------------------------------------------

/** Reads the current Claude Desktop MCP registration status from policy paths and the ownership ledger. */
export async function claudeStatus(deps: ClaudeStatusDeps = {}): Promise<ClaudeMcpStatus> {
  const kitDeps = deps.kitDeps ?? {};
  const fs = getFs(kitDeps);
  const resolved = resolveClaudeDesktop(kitDeps);
  if (!resolved.installed || !resolved.configPath || !resolved.statePath) {
    return { status: 'not-installed' };
  }
  let raw: string | null;
  try {
    raw = readOrNull(fs, resolved.configPath);
  } catch {
    return { status: 'config-error' };
  }
  if (raw === null) return { status: 'disconnected' };
  const parsed = parseClaudeConfig(raw);
  if (!parsed) return { status: 'config-error' };
  const hasEntry = parsed.mcpServers !== null && Object.hasOwn(parsed.mcpServers, studioServerKey);
  if (!hasEntry) return { status: 'disconnected' };
  const state = readState(fs, resolved.statePath);
  if (!state || state.owners.length === 0) return { status: 'manual-config' };
  if (!state.entrySha || hashEntry(parsed.mcpServers![studioServerKey]) !== state.entrySha) {
    return { status: 'manual-config' };
  }
  const registered = readRegisteredEntry(parsed.mcpServers);
  return {
    status: 'connected',
    activeOwner: resolveActiveOwner(registered, state),
    owners: state.owners,
  };
}

/** Registers the shared Studio MCP server in Claude Desktop's claude_desktop_config.json for `owner`. */
export async function connectClaude(owner: StudioOwner, deps: ClaudeConnectDeps): Promise<ClaudeConnectResult> {
  assertOwner(owner);
  const kitDeps = deps.kitDeps ?? {};
  const locale = deps.locale ?? 'en';
  const fs = getFs(kitDeps);
  const wait = kitDeps.wait ?? defaultWait;
  const platform = kitDeps.platform ?? process.platform;
  const fail = (code: ClaudeConnectRefusal, owners: StudioOwner[] = []): ClaudeConnectResult => ({
    ok: false,
    code,
    message: claudeRefusalMessage(code, locale),
    owners,
  });

  // Validate command/entry/seatsPath via studioServerSpec upfront (throws if non-absolute).
  const initialEntry = claudeServerEntry(
    deps.command,
    deps.entry,
    deps.seatsPath !== undefined ? { seatsPath: deps.seatsPath } : undefined,
  );

  const resolved = resolveClaudeDesktop(kitDeps);
  if (!resolved.installed || !resolved.configPath || !resolved.statePath) {
    return fail('not-installed');
  }

  const maxConcurrentRetries = Math.max(0, Math.min(10, Math.floor(claudeDesktopPolicy.concurrent_write_retries)));
  for (let pass = 0; ; pass++) {
    let raw: string | null;
    try {
      raw = readOrNull(fs, resolved.configPath);
    } catch {
      return fail('config-error');
    }
    const beforeSha = raw === null ? null : sha(raw);

    const prevState = readState(fs, resolved.statePath);
    let hasEntry = false;
    let rawEntry: unknown;
    let existingRegistered: ClaudeMcpServerEntry | null = null;
    if (raw !== null) {
      const parsed = parseClaudeConfig(raw);
      if (!parsed) return fail('config-error', prevState?.owners ?? []);
      hasEntry = parsed.mcpServers !== null && Object.hasOwn(parsed.mcpServers, studioServerKey);
      if (hasEntry) rawEntry = parsed.mcpServers![studioServerKey];
      existingRegistered = readRegisteredEntry(parsed.mcpServers);
    }

    const ours = hasEntry
      && prevState !== null
      && prevState.owners.length > 0
      && Boolean(prevState.entrySha)
      && hashEntry(rawEntry) === prevState.entrySha;
    if (hasEntry && !ours) {
      return fail('server-key-taken', []);
    }

    const owners = [...new Set([...(ours ? prevState!.owners : []), owner])];
    const commands: Partial<Record<StudioOwner, string>> = {};
    const requested: Partial<Record<StudioOwner, string>> = {};
    const seatsPaths: Partial<Record<StudioOwner, string>> = {};
    for (const current of owners) {
      if (ours && prevState?.commands[current]) commands[current] = prevState.commands[current];
      if (ours && prevState?.requested?.[current]) requested[current] = prevState.requested[current];
      if (ours && prevState?.seatsPaths?.[current]) seatsPaths[current] = prevState.seatsPaths[current];
    }
    if (deps.seatsPath) seatsPaths[owner] = deps.seatsPath;
    else delete seatsPaths[owner];

    const otherExists = ours && prevState!.owners.some((o) => o !== owner);
    const keepExistingCommand = Boolean(
      otherExists && existingRegistered?.command && fs.existsSync(existingRegistered.command),
    );
    const activeCommand = keepExistingCommand ? existingRegistered!.command : initialEntry.command;
    const activeEntryPath = keepExistingCommand && existingRegistered?.args[0]
      ? existingRegistered.args[0]
      : deps.entry;
    const nextEntry = claudeServerEntry(activeCommand, activeEntryPath, {
      seatsPaths: mergedSeatsPaths(owners, seatsPaths),
    });

    if (nextEntry.command === deps.command) {
      commands[owner] = deps.command;
      delete requested[owner];
    } else {
      requested[owner] = deps.command;
    }

    let patchResult: ReturnType<typeof patchInsertOrUpdateServer>;
    try {
      patchResult = patchInsertOrUpdateServer(raw, studioServerKey, nextEntry, platform);
    } catch {
      return fail('config-error', prevState?.owners ?? []);
    }

    const changed = patchResult.next !== raw;
    const original: ClaudeMcpState['original'] = ours
      ? (prevState?.original ?? 'present')
      : raw === null
        ? 'absent'
        : 'present';
    const createdMcpServers = ours ? prevState?.createdMcpServers : patchResult.createdMcpServers;
    const emptyRootInterior = ours
      ? prevState?.emptyRootInterior
      : patchResult.emptyRootInterior;
    const emptyMcpServersInterior = ours
      ? prevState?.emptyMcpServersInterior
      : patchResult.emptyMcpServersInterior;
    const activeOwner = !keepExistingCommand
      ? owner
      : prevState?.activeOwner && owners.includes(prevState.activeOwner)
        ? prevState.activeOwner
        : undefined;

    const nextState: ClaudeMcpState = {
      v: 1,
      key: studioServerKey,
      owners,
      original,
      entrySha: hashEntry(nextEntry),
      ...(createdMcpServers ? { createdMcpServers: true } : {}),
      ...(emptyRootInterior !== undefined ? { emptyRootInterior } : {}),
      ...(emptyMcpServersInterior !== undefined ? { emptyMcpServersInterior } : {}),
      ...(activeOwner ? { activeOwner } : {}),
      commands,
      requested,
      seatsPaths,
    };

    // Re-verify config file hash right before writing so concurrent saves are not overwritten.
    let latestRaw: string | null;
    try {
      latestRaw = readOrNull(fs, resolved.configPath);
    } catch {
      return fail('config-error', prevState?.owners ?? []);
    }
    const latestSha = latestRaw === null ? null : sha(latestRaw);
    if (latestSha !== beforeSha) {
      if (pass < maxConcurrentRetries) continue;
      return fail('config-error', prevState?.owners ?? []);
    }

    let configWritten = false;
    try {
      if (changed) {
        writeAtomic(fs, resolved.configPath, patchResult.next, wait);
        configWritten = true;
      }
      writeAtomic(fs, resolved.statePath, `${JSON.stringify(nextState)}\n`, wait);
    } catch {
      // Roll back config file only if we wrote it before the ledger write failed.
      if (configWritten) {
        try {
          if (raw === null) fs.rmSync(resolved.configPath, { force: true });
          else writeAtomic(fs, resolved.configPath, raw, wait);
        } catch { /* reported as config-error */ }
      }
      return fail('config-error', prevState?.owners ?? []);
    }

    return { ok: true, changed, owners };
  }
}

/** Removes `owner` from Claude Desktop's registration; the last owner removes only our entry (restoring original bytes). */
export async function disconnectClaude(owner: StudioOwner, deps: ClaudeDisconnectDeps = {}): Promise<ClaudeDisconnectResult> {
  assertOwner(owner);
  const kitDeps = deps.kitDeps ?? {};
  const locale = deps.locale ?? 'en';
  const fs = getFs(kitDeps);
  const wait = kitDeps.wait ?? defaultWait;
  const platform = kitDeps.platform ?? process.platform;
  const fail = (code: ClaudeConnectRefusal, owners: StudioOwner[] = []): ClaudeDisconnectResult => ({
    ok: false,
    code,
    message: claudeRefusalMessage(code, locale),
    owners,
  });

  const resolved = resolveClaudeDesktop(kitDeps);
  if (!resolved.installed || !resolved.configPath || !resolved.statePath) {
    return { ok: true, restored: false, owners: [] };
  }

  const maxConcurrentRetries = Math.max(0, Math.min(10, Math.floor(claudeDesktopPolicy.concurrent_write_retries)));
  for (let pass = 0; ; pass++) {
    let raw: string | null;
    try {
      raw = readOrNull(fs, resolved.configPath);
    } catch {
      return fail('config-error');
    }
    const beforeSha = raw === null ? null : sha(raw);
    const state = readState(fs, resolved.statePath);
    if (raw === null) {
      try { fs.rmSync(resolved.statePath, { force: true }); } catch { /* ignore */ }
      return { ok: true, restored: false, owners: [] };
    }
    const parsed = parseClaudeConfig(raw);
    if (!parsed) return fail('config-error', state?.owners ?? []);
    const hasEntry = parsed.mcpServers !== null && Object.hasOwn(parsed.mcpServers, studioServerKey);
    if (!hasEntry) {
      try { fs.rmSync(resolved.statePath, { force: true }); } catch { /* ignore */ }
      return { ok: true, restored: false, owners: [] };
    }
    if (!state || state.owners.length === 0) {
      // Someone else's entry: never touch it.
      return fail('server-key-taken', []);
    }
    if (!state.owners.includes(owner)) {
      return { ok: true, restored: false, owners: state.owners };
    }
    if (!state.entrySha || hashEntry(parsed.mcpServers![studioServerKey]) !== state.entrySha) {
      // User manually edited our entry after connect: never overwrite or delete it.
      return fail('server-edited', state.owners);
    }

    const remainingOwners = state.owners.filter((o) => o !== owner);
    if (remainingOwners.length > 0) {
      const commands: Partial<Record<StudioOwner, string>> = {};
      const requested: Partial<Record<StudioOwner, string>> = {};
      const seatsPaths: Partial<Record<StudioOwner, string>> = {};
      for (const current of remainingOwners) {
        if (state.commands[current]) commands[current] = state.commands[current];
        if (state.requested?.[current]) requested[current] = state.requested[current];
        if (state.seatsPaths?.[current]) seatsPaths[current] = state.seatsPaths[current];
      }
      const existingRegistered = readRegisteredEntry(parsed.mcpServers);
      let nextConfig = raw;
      let nextEntrySha = state.entrySha;
      if (existingRegistered?.command && existingRegistered.args[0]) {
        const updatedEntry = claudeServerEntry(existingRegistered.command, existingRegistered.args[0], {
          seatsPaths: mergedSeatsPaths(remainingOwners, seatsPaths),
        });
        nextConfig = patchInsertOrUpdateServer(raw, studioServerKey, updatedEntry, platform).next;
        nextEntrySha = hashEntry(updatedEntry);
      }
      const activeOwner = state.activeOwner && remainingOwners.includes(state.activeOwner)
        ? state.activeOwner
        : undefined;
      const nextState: ClaudeMcpState = {
        ...state,
        owners: remainingOwners,
        entrySha: nextEntrySha,
        ...(activeOwner ? { activeOwner } : { activeOwner: undefined }),
        commands,
        requested,
        seatsPaths,
      };
      if (!activeOwner) delete nextState.activeOwner;

      let latestRaw: string | null;
      try {
        latestRaw = readOrNull(fs, resolved.configPath);
      } catch {
        return fail('config-error', state.owners);
      }
      const latestSha = latestRaw === null ? null : sha(latestRaw);
      if (latestSha !== beforeSha) {
        if (pass < maxConcurrentRetries) continue;
        return fail('config-error', state.owners);
      }

      let configWritten = false;
      try {
        if (nextConfig !== raw) {
          writeAtomic(fs, resolved.configPath, nextConfig, wait);
          configWritten = true;
        }
        writeAtomic(fs, resolved.statePath, `${JSON.stringify(nextState)}\n`, wait);
      } catch {
        if (configWritten) {
          try { writeAtomic(fs, resolved.configPath, raw, wait); } catch { /* reported as config-error */ }
        }
        return fail('config-error', state.owners);
      }
      return { ok: true, restored: false, owners: remainingOwners };
    }

    // Last owner leaving: remove only our entry (or delete the file if we created it and nothing else remains).
    let removal: ReturnType<typeof patchRemoveServer>;
    try {
      removal = patchRemoveServer(raw, studioServerKey, {
        createdMcpServers: state.createdMcpServers,
        emptyRootInterior: state.emptyRootInterior,
        emptyMcpServersInterior: state.emptyMcpServersInterior,
        originalWasAbsent: state.original === 'absent',
      });
    } catch {
      return fail('config-error', state.owners);
    }

    let latestRaw: string | null;
    try {
      latestRaw = readOrNull(fs, resolved.configPath);
    } catch {
      return fail('config-error', state.owners);
    }
    const latestSha = latestRaw === null ? null : sha(latestRaw);
    if (latestSha !== beforeSha) {
      if (pass < maxConcurrentRetries) continue;
      return fail('config-error', state.owners);
    }

    try {
      if (removal.action === 'delete') {
        // Check write permission before unlinking read-only file on POSIX.
        if (fs.existsSync(resolved.configPath)) {
          fs.accessSync(resolved.configPath, constants.W_OK);
        }
        fs.rmSync(resolved.configPath, { force: true });
      } else if (removal.action === 'write') {
        writeAtomic(fs, resolved.configPath, removal.next, wait);
      }
      fs.rmSync(resolved.statePath, { force: true });
    } catch {
      return fail('config-error', state.owners);
    }

    return { ok: true, restored: true, owners: [] };
  }
}
