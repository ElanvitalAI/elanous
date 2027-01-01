import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { LIMITED_MODE_ENV, limitedModeOf } from '../ui/windows-limited-mode.js';

const policyDir = fileURLToPath(new URL('../../graphs/policies/', import.meta.url));
const capsFile = 'desktop-win-native-caps.yaml';
const limitsFile = 'desktop-win-native-caps-limits.yaml';
const fallbackFile = 'desktop-win-native-fallback.yaml';
const readText = (path: string) => readFileSync(path, 'utf8');

export interface WinNativeCap {
  id: string;
  status: 'ok' | 'limited' | 'needs-wsl';
  evidence: string;
  scene: string;
  unlock: string;
  routes?: string[];
  menu?: string[];
}

type PolicySource = { repositoryRoot?: string; readFile?: (path: string) => string };

function policyPath(file: string, source: PolicySource): string {
  const dir = source.repositoryRoot ? join(source.repositoryRoot, 'graphs', 'policies') : policyDir;
  return join(dir, file);
}

function readPolicy(file: string, source: PolicySource): unknown {
  return parse((source.readFile ?? readText)(policyPath(file, source)));
}

const byteLimitKey = 'max_file_bytes';
const byteLimitPrefix = `${byteLimitKey}: `;
// The header can contain one safe integer and a CRLF. No YAML parser is needed to read it.
const byteLimitHeaderLength = byteLimitPrefix.length + String(Number.MAX_SAFE_INTEGER).length + '\r\n'.length;

function positiveLimit(key: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`invalid ${key}`);
  }
  return value;
}

function fileByteLimit(header: string): number {
  const match = /^max_file_bytes: ([1-9][0-9]*)\r?\n/.exec(header);
  return positiveLimit(byteLimitKey, Number(match?.[1]));
}

function readPrefix(fd: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < buffer.length) {
    const bytes = readSync(fd, buffer, offset, buffer.length - offset, offset);
    if (bytes === 0) break;
    offset += bytes;
  }
  return buffer.subarray(0, offset);
}

function readCapsText(source: PolicySource, byteCeiling: number): string {
  const path = policyPath(capsFile, source);
  if (source.readFile) return source.readFile(path);

  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('expected a regular file');
    const limit = Math.min(byteCeiling, fileByteLimit(readPrefix(fd, byteLimitHeaderLength).toString('utf8')));
    if (stat.size > limit) throw new Error(`${byteLimitKey} exceeded`);
    const body = readPrefix(fd, stat.size + 1);
    if (body.length !== stat.size) {
      if (body.length > limit) throw new Error(`${byteLimitKey} exceeded`);
      throw new Error('file size changed during read');
    }
    return body.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function winNativeCaps(source: PolicySource = {}): WinNativeCap[] {
  try {
    // Resolve the shipped limits independently of the replaceable ledger source.
    const ceilings = record(readPolicy(limitsFile, {}));
    const ceiling = (key: string) => positiveLimit(`${limitsFile}: ${key}`, ceilings?.[key]);
    const byteCeiling = ceiling(byteLimitKey);
    const text = readCapsText(source, byteCeiling);
    const declaredBytes = fileByteLimit(text.slice(0, byteLimitHeaderLength));
    const maxBytes = Math.min(byteCeiling, declaredBytes);
    if (Buffer.byteLength(text) > maxBytes) throw new Error(`${byteLimitKey} exceeded`);
    const ledger = record(parse(text));
    if (ledger?.[byteLimitKey] !== declaredBytes) throw new Error(`invalid ${byteLimitKey}`);
    if (ledger?.version !== 1 || !Array.isArray(ledger.capabilities) || !ledger.capabilities.length) {
      throw new Error('expected version 1 and a nonempty capabilities array');
    }
    const maxRows = Math.min(ceiling('max_rows'), positiveLimit('max_rows', ledger.max_rows));
    const maxStringLength = Math.min(ceiling('max_string_length'), positiveLimit('max_string_length', ledger.max_string_length));
    const maxPathsPerRow = Math.min(ceiling('max_paths_per_row'), positiveLimit('max_paths_per_row', ledger.max_paths_per_row));
    if (ledger.capabilities.length > maxRows) throw new Error('max_rows exceeded');

    const ids = new Set<string>();
    return ledger.capabilities.map((value: unknown) => {
      const row = record(value);
      const name = typeof row?.id === 'string' && row.id.length <= maxStringLength
        ? row.id.trim() : '(missing or oversized id)';
      const field = (key: string): string => {
        const entry = row?.[key];
        if (typeof entry === 'string' && entry.length > maxStringLength) {
          throw new Error(`${name}: ${key} exceeds max_string_length`);
        }
        if (typeof entry !== 'string' || !entry.trim()) throw new Error(`${name}: invalid ${key}`);
        return entry.trim();
      };
      const list = (key: string, pattern: RegExp): string[] | undefined => {
        const entry = row?.[key];
        if (entry === undefined) return undefined;
        if (!Array.isArray(entry)) throw new Error(`${name}: invalid ${key}`);
        if (entry.length > maxPathsPerRow) throw new Error(`${name}: ${key} exceeds max_paths_per_row`);
        if (entry.some((item: unknown) => typeof item === 'string' && item.length > maxStringLength)) {
          throw new Error(`${name}: ${key} entry exceeds max_string_length`);
        }
        if (entry.some((item: unknown) => typeof item !== 'string' || !pattern.test(item))) {
          throw new Error(`${name}: invalid ${key}`);
        }
        return [...new Set(entry as string[])];
      };
      const id = field('id');
      if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`${name}: invalid id`);
      if (ids.has(id)) throw new Error(`${id}: duplicate id`);
      ids.add(id);

      const status = field('status');
      if (status !== 'ok' && status !== 'limited' && status !== 'needs-wsl') {
        throw new Error(`${id}: unknown status ${status}`);
      }
      const routes = list('routes', /^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/);
      const menu = list('menu', /^[\w.:-]+$/);
      return {
        id, status, evidence: field('evidence'), scene: field('scene'), unlock: field('unlock'),
        ...(routes ? { routes } : {}),
        ...(menu ? { menu } : {}),
      };
    });
  } catch (error) {
    throw new Error(`${capsFile}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export type WinNativeCapRow = Pick<WinNativeCap, 'id' | 'status' | 'evidence' | 'unlock'>;

export function capsRows(caps: readonly WinNativeCap[]): WinNativeCapRow[] {
  return caps.map(({ id, status, evidence, unlock }) => ({ id, status, evidence, unlock }));
}

/** A limited native capability is still a successful native result when WSL is not required. */
export function nativeSuccessRows(caps: readonly WinNativeCap[]): WinNativeCapRow[] {
  return caps.map(({ id, status, evidence, unlock }) => ({
    id, status: status === 'limited' ? 'ok' : status, evidence, unlock,
  }));
}

export function needsWslRoutes(caps: readonly WinNativeCap[]): string[] {
  return [...new Set(caps.flatMap(({ status, routes }) => status === 'needs-wsl' ? routes ?? [] : []))];
}

/** Match the desktop's active marker, or its explicit daemon environment. */
export function detectWinNativeMode(options: PolicySource & { platform?: string; env?: NodeJS.ProcessEnv } = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform !== 'win32') return null;
  if (env[LIMITED_MODE_ENV] !== undefined) return limitedModeOf(platform, env);
  if (!env.LOCALAPPDATA) return null;
  try {
    const native = record(record(readPolicy(fallbackFile, options))?.desktop_win_native_fallback);
    const stateDir = native?.state_dir;
    const markerFile = native?.marker_file;
    if (native?.version !== 1 || typeof stateDir !== 'string' || !stateDir || typeof markerFile !== 'string' || !markerFile) return null;
    const path = join(env.LOCALAPPDATA, ...stateDir.split('\\'), markerFile);
    const marker = record(JSON.parse((options.readFile ?? readText)(path)));
    if (marker?.mode !== 'native' || marker.handover === 'wsl-restart') return null;
    const reasons = Array.isArray(marker.codes) ? marker.codes.filter((code): code is string => typeof code === 'string') : [];
    return limitedModeOf(platform, { [LIMITED_MODE_ENV]: reasons.join(',') });
  } catch {
    return null;
  }
}

/** One decision per capability for the lifetime of the menu, including rebuilds and concurrent clicks. */
export function createWslOffer(confirm: () => Promise<boolean>) {
  const offered = new Set<string>();
  return async (cap: WinNativeCap, openSetup: () => void) => {
    if (cap.status !== 'needs-wsl' || offered.has(cap.id)) return;
    offered.add(cap.id);
    try {
      if (await confirm()) openSetup();
    } catch (error) {
      offered.delete(cap.id);
      throw error;
    }
  };
}
